import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from '../config.js';
import { one, all } from '../db.js';
import { periodStart } from '../lib/time.js';
import { stats } from './dashboard.js';

const router = express.Router();
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('origin');
  if (origin && origin !== config.appUrl) return res.sendStatus(403);
  const token = /^Bearer ([\w-]{43})$/i.exec(req.get('authorization') || '')?.[1];
  const expected = one('SELECT digest FROM mcp_access WHERE id = 1')?.digest;
  if (!expected || !token || !crypto.timingSafeEqual(Buffer.from(expected, 'hex'), crypto.createHash('sha256').update(token).digest())) {
    return res.set('WWW-Authenticate', 'Bearer').sendStatus(401);
  }
  if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405);
  next();
});

const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
router.post('/', express.json({ limit: '64kb' }), async (req, res) => {
  const server = new McpServer({ name: 'ringside', version: '1.0.0' });
  server.registerTool('call_statistics', {
    description: 'Get aggregate call metrics for this day, week or month, excluding test calls.',
    annotations, inputSchema: { period: z.enum(['day', 'week', 'month']).default('day') },
  }, ({ period }) => {
    const since = periodStart(period, config.defaultTimezone);
    return result({ demo: config.demoMode, since, timezone: config.defaultTimezone, ...stats(since) });
  });
  server.registerTool('campaign_status', {
    description: 'List the 50 most recent campaign IDs, names, statuses and creation dates.',
    annotations, inputSchema: {},
  }, () => result({ demo: config.demoMode, campaigns: all('SELECT id, name, status, created_at FROM campaigns ORDER BY id DESC LIMIT 50') }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once('close', () => server.close().catch(() => {}));
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

export default router;
