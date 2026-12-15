import express from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { requireAdmin } from '../auth.js';
import { all, one, run, insert, update } from '../db.js';
import { audit } from '../audit.js';
import { config } from '../config.js';
import { encrypt } from '../secrets.js';
import { discover, endpoint, problem } from '../mcpClient.js';

const router = express.Router();
router.use(['/skills', '/integrations'], requireAdmin);

function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) problem('Check ' + result.error.issues[0].path.join('.') + ' — ' + result.error.issues[0].message);
  return result.data;
}

const name = z.string().trim().min(1).max(64).regex(/^[^\r\n]+$/);
const skill = z.object({ name, instructions: z.string().trim().min(1).max(3000), enabled: z.boolean() }).strict();
router.get('/skills', (req, res) => res.json(all('SELECT * FROM skills ORDER BY id').map(s => ({ ...s, enabled: !!s.enabled }))));

function saveSkill(req, res) {
  const data = parse(skill, req.body);
  const id = Number(req.params.id || 0);
  if (req.params.id && !one('SELECT id FROM skills WHERE id = ?', id)) problem('Skill no longer exists.', 404);
  if (one('SELECT id FROM skills WHERE name = ? AND id != ?', data.name, id)) problem('Choose a unique skill name.', 409);
  if (!id && one('SELECT COUNT(*) n FROM skills').n >= 40) problem('Up to 40 skills can be saved.');
  if (data.enabled && one('SELECT COUNT(*) n FROM skills WHERE enabled AND id != ?', id).n >= 6) problem('Turn off a skill first. Up to six can be active.');
  const record = { ...data, enabled: Number(data.enabled) };
  if (id) update('skills', id, record);
  const savedId = id || insert('skills', record);
  audit(req.user.id, 'skill_saved', { id: savedId, enabled: data.enabled });
  res.json({ id: savedId });
}
router.post('/skills', saveSkill);
router.put('/skills/:id', saveSkill);

router.get('/integrations', (req, res) => {
  const servers = all('SELECT id, name, url, tools, approved FROM mcp_servers ORDER BY id')
    .map(row => ({ ...row, tools: JSON.parse(row.tools), approved: JSON.parse(row.approved) }));
  res.json({ servers, endpoint: config.appUrl + '/mcp', active: !!one('SELECT id FROM mcp_access') });
});

router.post('/integrations/servers', async (req, res) => {
  const data = parse(z.object({ name, url: z.string(), token: z.string().trim().max(4096).regex(/^[\x21-\x7e]*$/).optional() }), req.body);
  const url = endpoint(data.url).href;
  if (data.token && !config.sessionSecret) problem('Run npm run setup and restart to enable token encryption.');
  const tools = await discover(url, data.token);
  if (one('SELECT id FROM mcp_servers WHERE url = ?', url)) problem('This server is already connected.', 409);
  if (one('SELECT COUNT(*) n FROM mcp_servers').n >= 8) problem('Up to eight servers can be connected.');
  const id = insert('mcp_servers', { name: data.name, url, token_enc: data.token ? encrypt(data.token) : null, tools: JSON.stringify(tools) });
  audit(req.user.id, 'mcp_connected', { id });
  res.json({ id });
});

router.put('/integrations/servers/:id', (req, res) => {
  const row = one('SELECT id, tools FROM mcp_servers WHERE id = ?', Number(req.params.id));
  if (!row) problem('Server no longer connected.', 404);
  const available = JSON.parse(row.tools);
  const approved = [...new Set(parse(z.array(z.string()).max(12), req.body?.approved))];
  if (approved.some(n => !available.some(t => t.name === n))) problem('Choose a tool from this server.');
  const other = one('SELECT SUM(json_array_length(approved)) n FROM mcp_servers WHERE id != ?', row.id).n;
  if (other + approved.length > 12) problem('Enable up to 12 tools across all servers.');
  update('mcp_servers', row.id, { approved: JSON.stringify(approved) });
  audit(req.user.id, 'mcp_permissions', { id: row.id, approved });
  res.json({ ok: true });
});

for (const [path, table] of [['/skills', 'skills'], ['/integrations/servers', 'mcp_servers']]) {
  router.delete(path + '/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!run('DELETE FROM ' + table + ' WHERE id = ?', id).changes) problem('Item no longer exists.', 404);
    audit(req.user.id, table + '_removed', { id });
    res.json({ ok: true });
  });
}

router.post('/integrations/access', (req, res) => {
  const token = crypto.randomBytes(32).toString('base64url');
  run('INSERT OR REPLACE INTO mcp_access (id, digest) VALUES (1, ?)', crypto.createHash('sha256').update(token).digest('hex'));
  audit(req.user.id, 'mcp_access_created');
  res.set('Cache-Control', 'no-store').json({ token });
});
router.delete('/integrations/access', (req, res) => {
  run('DELETE FROM mcp_access');
  audit(req.user.id, 'mcp_access_revoked');
  res.json({ ok: true });
});

export default router;
