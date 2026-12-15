import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, agentReq } from './helpers.js';
import { insert, one, now, update } from '../server/db.js';
import { createUser } from '../server/users.js';
import { agentSnapshot } from '../server/agentProfile.js';
import { setSetting } from '../server/settings.js';
import { endpoint } from '../server/mcpClient.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const srv = await startServer();
const c = client(srv.base);
await c.login();
after(srv.close);

test('activity bins and outcomes reconcile with the dial count and exclude test calls', async () => {
  for (const [outcome, seconds, isTest] of [['interested', 61, 0], ['no_answer', 0, 0], ['callback', 20, 1]]) {
    insert('calls', { mode: 'ai', direction: 'outbound', status: 'completed', created_at: now(),
      duration_sec: seconds, is_test: isTest, answered_at: seconds ? now() : null, outcome });
  }
  const { periods } = (await c.get('/api/dashboard')).json;
  for (const { dials, connected, minutes, bins, outcomes } of [periods.today, periods.last7, periods.last30]) {
    assert.equal(dials, 2);
    assert.equal(connected, 1);
    assert.equal(minutes, 2);
    assert.equal(bins.reduce((n, b) => n + b.dials, 0), dials);
    assert.equal(Object.values(outcomes).reduce((sum, n) => sum + n, 0), dials);
  }
});

test('only admins manage skills and integrations, writes require CSRF', async () => {
  createUser('caller@example.com', 'password12345');
  const user = client(srv.base);
  await user.login('caller@example.com', 'password12345');
  const noCsrf = client(srv.base);
  await noCsrf.login();
  noCsrf.setCsrf('invalid');
  for (const path of ['/api/skills', '/api/integrations', '/api/integrations/access', '/api/integrations/servers']) {
    assert.equal((await user.post(path, {})).status, 403);
    assert.equal((await user.get(path)).status, 403);
    assert.equal((await noCsrf.post(path, {})).status, 403);
  }
  assert.equal((await c.post('/api/demo/login', {})).status, 403);
});

test('skills merge into guided and custom prompts, including preview, and freeze with the call', async () => {
  const skill = { name: 'Follow up', instructions: 'Confirm the time zone.', enabled: true };
  const { json: { id } } = await c.post('/api/skills', skill);
  assert.ok(id);
  assert.equal((await c.post('/api/skills', skill)).status, 409);
  assert.equal((await c.put('/api/skills/' + id, { ...skill, enabled: 'false' })).status, 400);
  assert.equal((await c.put('/api/skills/' + id, { ...skill, instructions: ' ' })).status, 400);
  assert.match(agentSnapshot().systemPrompt, /Confirm the time zone/);
  setSetting('agent_prompt_mode', 'custom');
  const snap = agentSnapshot();
  const preview = await c.post('/api/agent-instructions/preview', { custom: 'Custom greeting' });
  assert.match(preview.json.systemPrompt, /Custom greeting[\s\S]*Confirm the time zone/);
  const callId = insert('calls', { mode: 'ai', created_at: now(), agent_snapshot_json: JSON.stringify(snap) });
  assert.equal((await c.put('/api/skills/' + id, { ...skill, enabled: false })).status, 200);
  assert.doesNotMatch(agentSnapshot().systemPrompt, /Confirm the time zone/);
  assert.notEqual(agentSnapshot().version, snap.version);
  assert.equal((await c.req('DELETE', '/api/skills/' + id)).status, 200);
  const frozen = await agentReq(srv.base, 'GET', '/api/agent/lead/' + callId);
  assert.match(frozen.json.settings.systemPrompt, /Confirm the time zone/);
  setSetting('agent_prompt_mode', 'guided');
});

test('MCP denies unsafe addresses, credentials in URLs, missing auth and cross-origin browser requests', async () => {
  for (const url of ['http://example.com', 'https://example.com?key=1', 'https://token@example.com', 'https://127.1', 'https://[::1]', 'https://169.254.169.254']) {
    assert.throws(() => endpoint(url));
  }
  assert.equal((await c.post('/mcp', {})).status, 401);
  assert.equal((await c.post('/mcp', {}, { headers: { origin: 'https://another.test' } })).status, 403);
});

test('MCP over Streamable HTTP, discovery, opt-in, signed lookup, immediate revocation and token rotation', async () => {
  const url = srv.base + '/mcp';
  const token = (await c.post('/api/integrations/access')).json.token;
  assert.ok(token);
  const mcp = new Client({ name: 'test', version: '1.0' });
  const headers = { authorization: 'Bearer ' + token };
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  const { tools } = await mcp.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['call_statistics', 'campaign_status']);
  const output = await mcp.callTool({ name: 'call_statistics', arguments: { period: 'month' } });
  assert.equal(typeof JSON.parse(output.content[0].text).dials, 'number');
  assert.doesNotMatch(output.content[0].text, /transcript|phone|email|prompt|secret/i);
  await mcp.close();

  process.env.MCP_PRIVATE_URLS = url;
  const connection = await c.post('/api/integrations/servers', { name: 'Local', url, token });
  assert.equal(connection.status, 200, connection.text);
  const id = connection.json.id;
  const path = '/api/integrations/servers/' + id;
  assert.deepEqual(agentSnapshot().mcpTools, []);
  assert.equal((await c.put(path, { approved: ['made_up'] })).status, 400);
  assert.equal((await c.put(path, { approved: ['call_statistics'] })).status, 200);
  const snapshot = agentSnapshot();
  assert.equal(snapshot.mcpTools.length, 1);
  const callId = insert('calls', { mode: 'ai', status: 'in-progress', created_at: now(), agent_snapshot_json: JSON.stringify(snapshot) });
  const ctx = await agentReq(srv.base, 'GET', '/api/agent/lead/' + callId);
  const name = ctx.json.settings.mcpTools[0].function.name;
  for (const x of [JSON.stringify(snapshot), JSON.stringify(ctx.json), (await c.get('/api/integrations')).text,
    (await c.get('/api/settings')).text, (await c.get('/api/audit')).text, one('SELECT token_enc FROM mcp_servers').token_enc]) {
    assert.ok(!x.includes(token));
  }
  const lookup = (args, tool = name) => agentReq(srv.base, 'POST', '/api/agent/actions/mcp', { callId, name: tool, args });
  assert.equal((await lookup({}, 'made_up')).status, 403);
  assert.equal((await lookup({ extra: 'bad' })).status, 400);
  const out = await lookup({ period: 'day' });
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(typeof JSON.parse(out.json.text).connected, 'number');
  update('calls', callId, { status: 'completed' });
  assert.equal((await lookup({})).status, 409);
  update('calls', callId, { status: 'in-progress' });
  await c.put(path, { approved: [] });
  assert.equal((await lookup({})).status, 403);
  await c.req('DELETE', path);
  assert.deepEqual((await c.get('/api/integrations')).json.servers, []);
  const rotated = (await c.post('/api/integrations/access')).json.token;
  assert.equal((await c.post('/mcp', {}, { headers })).status, 401);
  await c.req('DELETE', '/api/integrations/access');
  assert.equal((await c.post('/mcp', {}, { headers: { authorization: 'Bearer ' + rotated } })).status, 401);
});
