import { createHash } from 'node:crypto';
import { lookup } from 'node:dns';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent } from 'undici';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { config } from './config.js';
import { all, one, run } from './db.js';
import { decrypt } from './secrets.js';
import { audit } from './audit.js';

export function problem(message, status = 400) {
  throw Object.assign(new Error(message), { status, publicMessage: message });
}

const trusted = (url) => (process.env.MCP_PRIVATE_URLS || '').split(',').map(x => x.trim()).includes(url);
const isPublic = address => ipaddr.process(address).range() === 'unicast';

// Validate DNS answers at connect time, including subsequent connections.
const dispatcher = new Agent({ connect: {
  lookup(host, options, callback) {
    lookup(host, { ...options, all: true }, (error, answers) => {
      if (error) return callback(error);
      if (!answers.length || !answers.every(a => isPublic(a.address))) return callback(new Error('Blocked network address'));
      if (options.all) return callback(null, answers);
      callback(null, answers[0].address, answers[0].family);
    });
  },
} });

export function endpoint(value) {
  if (config.demoMode) problem('External connections are disabled in demo mode.', 403);
  let url;
  try { url = new URL(value); } catch { problem('Enter a valid server URL.'); }
  if (url.username || url.password || url.hash || url.search || url.href.length > 1024 || !/^https?:$/.test(url.protocol)) {
    problem('Use an HTTP(S) endpoint without credentials, query parameters or a fragment.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!trusted(url.href) && (url.protocol !== 'https:' || host === 'localhost' || (isIP(host) && !isPublic(host)))) {
    problem('Use a public HTTPS endpoint. For a trusted local server, add the exact URL to MCP_PRIVATE_URLS.');
  }
  return url;
}

async function connect(value, token, work) {
  const url = endpoint(value);
  const timeout = AbortSignal.timeout(5500);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: token ? { Authorization: 'Bearer ' + token } : {} },
    fetch: async (input, init = {}) => {
      if (String(input) !== url.href) throw new Error('Unexpected endpoint');
      const response = await fetch(input, { ...init, redirect: 'error',
        dispatcher: trusted(url.href) ? undefined : dispatcher,
        signal: init.signal ? AbortSignal.any([timeout, init.signal]) : timeout });
      if (!response.body) return response;
      let size = 0;
      const stream = response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size > 512 * 1024) throw new Error('Response too large');
          controller.enqueue(chunk);
        },
      }));
      return new Response(stream, { status: response.status, headers: response.headers });
    },
  });
  const client = new Client({ name: 'ringside', version: '1.0.0' });
  const options = { signal: timeout, timeout: 5500 };
  try {
    await client.connect(transport, options);
    return await work(client, options);
  } catch (e) {
    if (e.publicMessage) throw e;
    if (e.code === 401 || e.code === 403) problem('The server rejected the token. Check its permissions.', 422);
    problem('Could not reach the MCP server. Check the URL, access token and Streamable HTTP support.', 422);
  } finally {
    if (transport.sessionId && !timeout.aborted) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}

// Only expose explicitly read-only lookups with simple, bounded arguments.
function toolSpec(t) {
  const parameters = t.inputSchema;
  const properties = parameters.properties || {};
  if (t.annotations?.readOnlyHint !== true || t.annotations.destructiveHint === true ||
      !/^[\w.-]{1,80}$/.test(t.name) || parameters.type !== 'object' ||
      JSON.stringify(parameters).length > 4096 || Object.keys(properties).length > 12 ||
      !Object.values(properties).every(p => ['string', 'number', 'integer', 'boolean'].includes(p?.type)) ||
      !Array.isArray(parameters.required || []) || !(parameters.required || []).every(key => Object.hasOwn(properties, key))) return null;
  return { name: t.name, description: (t.description || t.name).slice(0, 400), parameters };
}

export function discover(url, token) {
  return connect(url, token, async (client, options) => {
    const tools = [];
    let cursor;
    for (let i = 0; i < 5; i++) {
      const page = await client.request({ method: 'tools/list', params: { cursor } }, ListToolsResultSchema, options);
      tools.push(...page.tools.map(toolSpec).filter(Boolean));
      cursor = page.nextCursor;
      if (!cursor || tools.length >= 40) break;
    }
    if (!tools.length) problem('No compatible tools. The server must mark lookups read-only and use simple input fields.', 422);
    return tools.slice(0, 40);
  });
}

export function approvedTools() {
  if (config.demoMode) return [];
  return all("SELECT id, tools, approved FROM mcp_servers WHERE approved != '[]' ORDER BY id").flatMap(row => {
    const names = JSON.parse(row.approved);
    return JSON.parse(row.tools).filter(t => names.includes(t.name)).map(t => {
      const hash = createHash('sha256').update(JSON.stringify(t)).digest('hex').slice(0, 12);
      return { ...t, serverId: row.id, alias: 'mcp_' + row.id + '_' + t.name.replace(/\W/g, '_').slice(0, 30) + '_' + hash };
    });
  });
}

export async function invoke(call, alias, args) {
  const tool = approvedTools().find(t => t.alias === alias);
  if (!tool || !call.agent_snapshot_json || !JSON.parse(call.agent_snapshot_json).mcpTools?.some(t => t.alias === alias)) {
    problem('This tool is unavailable for this call.', 403);
  }
  const fields = tool.parameters.properties || {};
  if (!args || typeof args !== 'object' || Array.isArray(args) || JSON.stringify(args).length > 2048 ||
      tool.parameters.required?.some(k => !Object.hasOwn(args, k)) ||
      Object.entries(args).some(([key, v]) => {
        if (!Object.hasOwn(fields, key)) return true;
        const field = fields[key];
        return (field.type === 'integer' ? !Number.isInteger(v) : typeof v !== field.type) ||
          (Array.isArray(field.enum) && !field.enum.includes(v));
      })) problem('Check the lookup arguments.');
  const server = one('SELECT url, token_enc FROM mcp_servers WHERE id = ?', tool.serverId);
  const token = server.token_enc && decrypt(server.token_enc);
  if (server.token_enc && !token) problem('Reconnect this server to restore its token.', 409);
  if (!run('UPDATE calls SET mcp_count = mcp_count + 1 WHERE id = ? AND mcp_count < 6', call.id).changes) {
    problem('Lookup limit reached for this call.', 429);
  }
  const details = { callId: call.id, serverId: tool.serverId, tool: tool.name };
  try {
    const text = await connect(server.url, token, async (client, options) => {
      const result = await client.callTool({ name: tool.name, arguments: args }, undefined, options);
      if (result.isError) problem('Lookup failed.', 422);
      const output = result.content.filter(c => c.type === 'text').map(c => c.text).join('\n') || JSON.stringify(result.structuredContent);
      if (!output) problem('No text returned.', 422);
      return output.slice(0, 3000);
    });
    audit(null, 'mcp_lookup', { ...details, ok: true });
    return text;
  } catch (e) {
    audit(null, 'mcp_lookup', { ...details, ok: false });
    throw e;
  }
}
