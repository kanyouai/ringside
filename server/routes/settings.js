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
import { createUser, ROLES, verifyLogin, setPassword } from '../users.js';
import { tpsProvider } from '../tps/index.js';
import { secretsForUi, setSecrets, getSecret } from '../secrets.js';
import { tw } from '../twilio.js';
import { agentHealth } from '../agentLink.js';
import { buildInstructions, currentInstructions, withSkills } from '../agentProfile.js';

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

/** Bound and shape-check a setting. Returns the cleaned value, or throws a 400. */
function cleanSetting(key, value) {
  const bad = (msg) => { throw Object.assign(new Error(msg), { status: 400 }); };
  const int = (v, lo, hi, label) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) bad(`${label} must be a whole number from ${lo} to ${hi}.`);
    return n;
  };
  switch (key) {
    case 'agent_profile': {
      if (!value || typeof value !== 'object') bad('Agent profile must be an object.');
      const out = {};
      for (const k of Object.keys(DEFAULTS.agent_profile)) {
        if (k === 'faqs') {
          out.faqs = (Array.isArray(value.faqs) ? value.faqs : []).slice(0, 30)
            .map((f) => ({ q: String(f?.q || '').slice(0, 500).trim(), a: String(f?.a || '').slice(0, 1000).trim() }))
            .filter((f) => f.q && f.a);
        } else out[k] = String(value[k] ?? '').slice(0, 4000);
      }
      return out;
    }
    case 'agent_prompt_mode': return ['guided', 'custom'].includes(value) ? value : bad('agent_prompt_mode must be guided or custom.');
    case 'currency': return /^[A-Z]{3}$/.test(String(value)) ? String(value) : bad('Use a three-letter currency code.');
    case 'agent_max_seconds': return int(value, 30, 1800, 'Maximum call length (seconds)');
    case 'max_concurrent_ai_calls': return int(value, 1, 20, 'Calls at once');
    case 'retention_days':
    case 'transcript_retention_days': return int(value, 0, 3650, 'Retention days');
    case 'ai_calls_stopped': return Boolean(value);
    default: return value;
  }
}

router.put('/settings', requireAdmin, (req, res) => {
  const changed = [];
  const clean = {};
  for (const [key, value] of Object.entries(req.body || {})) {
    if (!Object.hasOwn(DEFAULTS, key)) return res.status(400).json({ error: `Unknown setting ${key}` });
    clean[key] = cleanSetting(key, value);
  }
  for (const [key, value] of Object.entries(clean)) {
    setSetting(key, value);
    changed.push(key);
  }
  audit(req.user.id, 'settings_changed', { keys: changed });
  res.json({ settings: getAllSettings() });
});

// ── Agent instructions preview (no AI call; built from the fields) ─────
// Not under /agent/: that prefix belongs to the HMAC-signed agent API.
router.post('/agent-instructions/preview', (req, res) => {
  const profile = { ...DEFAULTS.agent_profile, ...(req.body?.profile || {}) };
  const draft = typeof req.body?.custom === 'string'
    ? { systemPrompt: req.body.custom, firstMessage: String(req.body.firstMessage || ''), rules: String(req.body.rules || '') }
    : buildInstructions(profile);
  res.json({ ...withSkills(draft), current: currentInstructions() });
});

// ── API keys (encrypted in the database; secrets are never sent back in full) ──
router.get('/secrets', requireAdmin, (req, res) => res.json(secretsForUi()));

router.put('/secrets', requireAdmin, (req, res) => {
  if (config.demoMode) return res.status(403).json({ error: 'Provider keys are disabled in demo mode.' });
  const changed = setSecrets(req.body || {}, req.user.email);
  audit(req.user.id, 'api_keys_changed', { keys: changed }); // key names only, never values
  res.json(secretsForUi());
});

async function check(fn) {
  try { return { ok: true, detail: await fn() }; } catch (e) { return { ok: false, detail: e.message }; }
}
const getJson = async (url, headers) => {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'Key rejected (unauthorised)' : `HTTP ${r.status}`);
  return r.json();
};

const TESTS = {
  async twilio() {
    const acc = await tw().api.v2010.accounts(config.twilio.accountSid).fetch();
    const voice = voiceConfigured() ? 'browser calling keys set' : 'browser calling keys still missing';
    return `Connected to "${acc.friendlyName}" (${acc.status}) · ${voice}`;
  },
  async llm() {
    const base = getSecret('LLM_BASE_URL') || 'https://openrouter.ai/api/v1';
    const key = getSecret('LLM_API_KEY');
    if (!key) throw new Error('No API key saved');
    if (base.includes('openrouter.ai')) {
      const { data } = await getJson(`${base}/key`, { Authorization: `Bearer ${key}` });
      return `OpenRouter key OK${data?.limit_remaining != null ? ` · $${Number(data.limit_remaining).toFixed(2)} credit left` : ''}${data?.usage != null ? ` · used $${Number(data.usage).toFixed(2)}` : ''}`;
    }
    await getJson(`${base}/models`, { Authorization: `Bearer ${key}` });
    return 'Endpoint reachable, key accepted';
  },
  async stt() {
    if (getSecret('STT_PROVIDER') === 'whisper') {
      await getJson(`${getSecret('WHISPER_URL')}/models`);
      return 'Whisper server reachable';
    }
    const key = getSecret('STT_API_KEY');
    if (!key) throw new Error('No Deepgram key saved');
    const { projects } = await getJson('https://api.deepgram.com/v1/projects', { Authorization: `Token ${key}` });
    return `Deepgram key OK (${projects?.length ?? 0} project${projects?.length === 1 ? '' : 's'})`;
  },
  async tts() {
    const provider = getSecret('TTS_PROVIDER') || 'elevenlabs';
    const key = getSecret('TTS_API_KEY');
    if (provider === 'elevenlabs') {
      if (!key) throw new Error('No ElevenLabs key saved');
      const u = await getJson('https://api.elevenlabs.io/v1/user/subscription', { 'xi-api-key': key });
      return `ElevenLabs key OK · ${u.tier} plan · ${Math.max(0, (u.character_limit || 0) - (u.character_count || 0)).toLocaleString('en-GB')} characters left`;
    }
    if (provider === 'cartesia') {
      if (!key) throw new Error('No Cartesia key saved');
      await getJson('https://api.cartesia.ai/voices', { 'X-API-Key': key, 'Cartesia-Version': '2025-04-16' });
      return 'Cartesia key OK';
    }
    const url = getSecret('TTS_URL');
    if (!url) throw new Error('No TTS URL saved');
    await fetch(url, { signal: AbortSignal.timeout(5000) });
    return `${provider} server reachable`;
  },
  async agent() {
    const h = await agentHealth({ maxAgeMs: 0 });
    if (!h.ok) throw new Error(typeof h.detail === 'string' ? h.detail : (h.detail?.problems || []).join(', ') || 'unhealthy');
    const p = h.detail?.providers;
    return p ? `Agent online · ${p.stt} / ${p.llm} / ${p.tts}` : 'Agent online';
  },
};

router.post('/secrets/test', requireAdmin, async (req, res) => {
  if (config.demoMode) return res.json({ ok: false, detail: 'Live provider checks are disabled in demo mode.' });
  const fn = Object.hasOwn(TESTS, req.body?.service) && TESTS[req.body.service];
  if (!fn) return res.status(400).json({ error: 'Unknown service' });
  res.json(await check(fn));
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

// ── My password ────────────────────────────────────────────────────────
router.post('/me/password', (req, res) => {
  const { current, next } = req.body || {};
  if (String(next || '').length < 10) return res.status(400).json({ error: 'New password must be at least 10 characters.' });
  if (!verifyLogin(req.user.email, current)) return res.status(400).json({ error: 'Current password is wrong.' });
  setPassword(req.user.id, next);
  audit(req.user.id, 'password_changed', {});
  res.json({ ok: true });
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
