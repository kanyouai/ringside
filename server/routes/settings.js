import express from 'express';
import multer from 'multer';
import { one, all, run } from '../db.js';
import { config, twilioConfigured, voiceConfigured } from '../config.js';
import { DEFAULTS, getAllSettings, setSetting } from '../settings.js';
import { audit } from '../audit.js';
import { requireAdmin } from '../auth.js';
import { normalisePhone } from '../lib/phone.js';
import { parseFile } from '../lib/importer.js';
import { addDnc } from '../calls.js';
import { createUser, ROLES } from '../users.js';
import { tpsProvider } from '../tps/index.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.get('/settings', (req, res) => {
  res.json({
    settings: getAllSettings(),
    env: {
      appUrl: config.appUrl,
      callerIdEnv: config.twilio.callerId,
      twilio: twilioConfigured(),
      voice: voiceConfigured(),
      agentMode: config.agent.mode,
      agentWsUrl: config.agent.wsUrl,
      agentSipUri: config.agent.sipUri,
      agentHealthUrl: config.agent.healthUrl,
      agentSecret: Boolean(config.agent.sharedSecret),
      tpsProvider: tpsProvider().name,
      transcribeKey: Boolean(config.transcribeApiKey),
      timezone: config.defaultTimezone,
      myTimezone: config.myTimezone,
    },
  });
});

router.put('/settings', requireAdmin, (req, res) => {
  const changed = [];
  for (const [key, value] of Object.entries(req.body || {})) {
    if (!(key in DEFAULTS)) return res.status(400).json({ error: `Unknown setting ${key}` });
    setSetting(key, value);
    changed.push(key);
  }
  audit(req.user.id, 'settings_changed', { keys: changed });
  res.json({ settings: getAllSettings() });
});

// ── DNC list ───────────────────────────────────────────────────────────
router.get('/dnc', (req, res) => {
  const q = req.query.q ? `%${String(req.query.q).slice(0, 50)}%` : '%';
  res.json(all('SELECT * FROM dnc WHERE phone_e164 LIKE ? ORDER BY added_at DESC LIMIT 1000', q));
});

router.post('/dnc', (req, res) => {
  const { e164, valid } = normalisePhone(req.body.phone, req.body.country || 'GB');
  if (!e164 || !valid) return res.status(400).json({ error: 'That is not a valid phone number.' });
  addDnc(e164, req.body.reason || 'Added manually', req.user.email);
  audit(req.user.id, 'dnc_added', { phone: e164 });
  res.json({ phone_e164: e164 });
});

router.delete('/dnc/:phone', requireAdmin, (req, res) => {
  const phone = req.params.phone;
  run('DELETE FROM dnc WHERE phone_e164 = ?', phone);
  run("UPDATE leads SET status = 'new' WHERE phone_e164 = ? AND status = 'dnc'", phone);
  audit(req.user.id, 'dnc_removed', { phone });
  res.json({ ok: true });
});

router.post('/dnc/import', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file.' });
  let parsed;
  try { parsed = parseFile(req.file.buffer, req.file.originalname); } catch (e) { return res.status(400).json({ error: e.message }); }
  const lower = parsed.headers.map((h) => h.toLowerCase());
  let col = lower.findIndex((h) => /phone|number|tel|mobile/.test(h));
  const rows = [...parsed.rows];
  if (col < 0) { col = 0; rows.unshift(parsed.headers); } // headerless file
  let added = 0, invalid = 0;
  for (const r of rows) {
    const { e164, valid } = normalisePhone(r[col], 'GB');
    if (!e164 || !valid) { invalid++; continue; }
    const before = one('SELECT 1 FROM dnc WHERE phone_e164 = ?', e164);
    addDnc(e164, 'Imported', req.user.email);
    if (!before) added++;
  }
  audit(req.user.id, 'dnc_import', { added, invalid });
  res.json({ added, invalid });
});

// ── Team members ───────────────────────────────────────────────────────
router.get('/users', requireAdmin, (req, res) => {
  res.json(all('SELECT id, email, role, created_at FROM users ORDER BY id'));
});

router.post('/users', requireAdmin, (req, res) => {
  const { email, password, role = 'caller' } = req.body || {};
  if (!/^[^@\s]+@[^@\s]+$/.test(email || '') || String(password || '').length < 10 || !ROLES.includes(role)) {
    return res.status(400).json({ error: 'Valid email, a password of 10+ characters, and a role are required.' });
  }
  if (one('SELECT 1 FROM users WHERE email = ?', email.toLowerCase())) return res.status(409).json({ error: 'That email already has an account.' });
  const id = createUser(email, password, role);
  audit(req.user.id, 'user_created', { userId: id, email, role });
  res.json({ id });
});

router.get('/audit', requireAdmin, (req, res) => {
  res.json(all(`SELECT a.*, u.email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200`)
    .map((a) => ({ ...a, details: a.details_json ? JSON.parse(a.details_json) : null, details_json: undefined })));
});

export default router;
