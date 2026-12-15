// Guided setup: progress, readiness checks, and connecting Twilio with a preview
// of every change before it is applied. Saved secrets are never sent back.
import express from 'express';
import { one } from '../db.js';
import { config, validateConfig, twilioConfigured, voiceConfigured } from '../config.js';
import { getSetting, setSetting } from '../settings.js';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import { getSecret, setSecrets, storedSecret, agentConfig } from '../secrets.js';
import { tw } from '../twilio.js';
import { agentHealth } from '../agentLink.js';

const router = express.Router();

const isPublicHttps = (u) => /^https:\/\//.test(u) && !/localhost|127\.0\.0\.1|\.local(?:\/|$)/.test(u);
const voiceUrl = () => `${config.appUrl}/twilio/voice`;
const smsUrl = () => `${config.appUrl}/twilio/sms`;
const inboundStatusUrl = () => `${config.appUrl}/twilio/inbound-status`;

/** Turn a Twilio error into a plain sentence and a category. */
function twilioProblem(e) {
  if (e.status === 401 || e.status === 403 || e.code === 20003) return { status: 'invalid', message: 'Twilio rejected these credentials. Check the Account SID and Auth Token.' };
  if (e.status === 404) return { status: 'invalid', message: 'Twilio could not find that item in this account.' };
  if (!e.status) return { status: 'unreachable', message: 'Could not reach Twilio from this server. Check its internet connection.' };
  return { status: 'invalid', message: `Twilio returned an error (HTTP ${e.status}).` };
}

// ── Setup progress (shown on Overview until complete) ───────────────────
router.get('/setup/status', async (req, res) => {
  const profile = getSetting('agent_profile') || {};
  const keys = agentConfig();
  const testCall = one("SELECT status, outcome, ended_at FROM calls WHERE is_test = 1 AND mode = 'ai' ORDER BY id DESC LIMIT 1");
  const steps = [
    { id: 'admin', title: 'Create the administrator account', done: true },
    { id: 'app_url', title: 'Set the public app address', done: config.demoMode || isPublicHttps(config.appUrl), detail: config.appUrl },
    { id: 'twilio', title: 'Connect Twilio and choose a number', done: config.demoMode || (twilioConfigured() && Boolean(getSecret('TWILIO_CALLER_ID') || getSetting('caller_id'))) },
    { id: 'ai', title: 'Add the AI provider keys', done: config.demoMode || Boolean(keys.LLM_API_KEY && (keys.STT_PROVIDER === 'whisper' ? keys.WHISPER_URL : keys.STT_API_KEY)
      && (['piper', 'kokoro'].includes(keys.TTS_PROVIDER) ? keys.TTS_URL : keys.TTS_API_KEY && keys.TTS_VOICE_ID)) },
    { id: 'agent', title: 'Describe your agent', done: Boolean(profile.businessName && profile.objective) || getSetting('agent_prompt_mode') === 'custom' },
    { id: 'test_call', title: 'Make a test call to your own phone', done: Boolean(testCall && testCall.status === 'completed'), detail: testCall ? testCall.status : null },
  ];
  res.json({ demo: config.demoMode, steps, complete: steps.every((s) => s.done) });
});

// ── Readiness checks ────────────────────────────────────────────────────
router.get('/setup/readiness', requireAdmin, async (req, res) => {
  const checks = [];
  const add = (group, id, label, status, message, detail) => checks.push({ group, id, label, status, message, detail: detail ?? null });

  const { errors, warnings } = validateConfig();
  if (!errors.length && !warnings.length) add('Configuration', 'env', '.env values', 'ok', 'Required values are set.');
  for (const e of errors) add('Configuration', 'env', '.env values', 'invalid', e);
  for (const w of warnings) add('Configuration', 'env', '.env values', 'warn', w);

  if (config.demoMode) {
    add('Configuration', 'demo', 'Demo mode', 'warn', 'Demo mode is on. Calls and texts are simulated; nothing reaches a real phone.');
  }

  // Credentials (checked against Twilio's API)
  let numbers = null;
  if (!twilioConfigured()) {
    add('Credentials', 'twilio', 'Twilio account', 'missing', 'Twilio is not connected yet.');
  } else {
    try {
      const acc = await tw().api.v2010.accounts(getSecret('TWILIO_ACCOUNT_SID') || 'demo').fetch();
      add('Credentials', 'twilio', 'Twilio account', 'ok', `Connected to "${acc.friendlyName}" (${acc.status}).`);
      numbers = await tw().incomingPhoneNumbers.list({ limit: 50 });
    } catch (e) {
      const p = twilioProblem(e);
      add('Credentials', 'twilio', 'Twilio account', p.status, p.message, e.message);
    }
  }
  if (!config.demoMode) {
    add('Credentials', 'browser_keys', 'Browser calling keys', voiceConfigured() ? 'ok' : 'missing',
      voiceConfigured() ? 'API key and TwiML App are set.' : 'Browser calling needs an API key and a TwiML App. "Connect Twilio" can create them.');
  }

  // Provider configuration (read from Twilio; proves configuration, not reachability)
  const callerId = getSetting('caller_id') || getSecret('TWILIO_CALLER_ID');
  if (numbers) {
    const n = numbers.find((x) => x.phoneNumber === callerId);
    if (!callerId) add('Provider configuration', 'number', 'Phone number', 'missing', 'No caller number chosen yet.');
    else if (!n) add('Provider configuration', 'number', 'Phone number', 'invalid', `${callerId} is not a number in this Twilio account.`);
    else if (!config.demoMode && n.voiceUrl !== voiceUrl()) add('Provider configuration', 'number', 'Phone number', 'warn', `Incoming calls to ${callerId} go to ${n.voiceUrl || '(nothing)'}, not this app.`, `Expected ${voiceUrl()}`);
    else add('Provider configuration', 'number', 'Phone number', 'ok', `${callerId} belongs to this account${config.demoMode ? '' : ' and points at this app'}.`);
  }

  // Public endpoints: configuration only. A request from this server cannot prove Twilio can reach it.
  add('Public endpoints', 'app_url', 'App address (APP_URL)', isPublicHttps(config.appUrl) ? 'ok' : 'warn',
    isPublicHttps(config.appUrl) ? `${config.appUrl} is a public HTTPS address.` : `${config.appUrl} is not a public HTTPS address, so Twilio cannot reach it.`);
  const ws = config.agent.wsUrl;
  if (!config.demoMode) {
    add('Public endpoints', 'agent_ws', 'Agent stream address (AI_AGENT_WS_URL)', ws && /^wss:\/\//.test(ws) && !/localhost|127\.0\.0\.1/.test(ws) ? 'ok' : 'missing',
      ws ? (/^wss:\/\//.test(ws) ? `${ws}` : `${ws} must start with wss://`) : 'AI_AGENT_WS_URL is not set.');
  }
  add('Public endpoints', 'reachability', 'Reachable from Twilio', 'not_checked',
    'Only a real call can prove Twilio reaches your webhooks and agent. Make a test call.');

  // Agent (local connectivity)
  const h = await agentHealth({ maxAgeMs: 0 });
  if (h.ok) add('Agent', 'agent', 'AI agent service', 'ok', h.detail?.providers ? `Agent ready · ${h.detail.providers.stt} / ${h.detail.providers.llm} / ${h.detail.providers.tts}` : 'Agent ready.');
  else {
    const d = typeof h.detail === 'string' ? h.detail : JSON.stringify(h.detail);
    const notReady = /not ready|problems/i.test(d);
    add('Agent', 'agent', 'AI agent service', notReady ? 'missing' : 'unreachable',
      notReady ? 'The agent is running but is missing provider keys. Add them under Settings → API keys.' : 'Agent service is unavailable. Check that the agent container is running (docker compose ps).', d);
  }
  if (!config.demoMode) {
    add('Agent', 'shared_secret', 'Agent shared secret', config.agent.sharedSecret ? 'ok' : 'missing',
      config.agent.sharedSecret ? 'Set.' : 'AI_AGENT_SHARED_SECRET is not set; the agent cannot authenticate.');
  }

  // Live call
  const t = one("SELECT status, ended_at, error FROM calls WHERE is_test = 1 AND mode = 'ai' ORDER BY id DESC LIMIT 1");
  add('Live call', 'test_call', 'Test call', t?.status === 'completed' ? 'ok' : 'not_checked',
    t ? `Last test call: ${t.status}${t.error ? ` (${t.error})` : ''}.` : 'No test call yet. This is the only check that proves the full path works.');

  const blocking = checks.filter((c) => ['missing', 'invalid', 'unreachable'].includes(c.status));
  res.json({ checks, ready: blocking.length === 0, checkedAt: new Date().toISOString() });
});

// ── Connect Twilio ──────────────────────────────────────────────────────
router.post('/setup/twilio/credentials', requireAdmin, async (req, res) => {
  if (config.demoMode) return res.status(403).json({ error: 'Demo mode uses simulated providers.' });
  const accountSid = String(req.body?.accountSid || '').trim();
  const authToken = String(req.body?.authToken || '').trim();
  if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) return res.status(400).json({ error: 'The Account SID starts with AC and is 34 characters long.' });
  if (authToken.length < 20) return res.status(400).json({ error: 'Paste the Auth Token from the Twilio console home page.' });
  const before = { sid: storedSecret('TWILIO_ACCOUNT_SID'), token: storedSecret('TWILIO_AUTH_TOKEN') };
  setSecrets({ TWILIO_ACCOUNT_SID: accountSid, TWILIO_AUTH_TOKEN: authToken }, req.user.email);
  try {
    const acc = await tw().api.v2010.accounts(accountSid).fetch();
    audit(req.user.id, 'twilio_connected', { accountSid });
    res.json({ ok: true, account: acc.friendlyName });
  } catch (e) {
    // Don't keep credentials that don't work: restore what was there.
    setSecrets({ TWILIO_ACCOUNT_SID: before.sid || null, TWILIO_AUTH_TOKEN: before.token || null }, req.user.email);
    res.status(400).json({ error: twilioProblem(e).message });
  }
});

router.get('/setup/twilio/numbers', requireAdmin, async (req, res) => {
  if (!twilioConfigured()) return res.status(409).json({ error: 'Connect Twilio first.' });
  try {
    const list = await tw().incomingPhoneNumbers.list({ limit: 50 });
    res.json(list.map((n) => ({
      sid: n.sid, phoneNumber: n.phoneNumber, friendlyName: n.friendlyName,
      voice: n.capabilities?.voice !== false, sms: n.capabilities?.sms !== false,
      voiceUrl: n.voiceUrl || '', smsUrl: n.smsUrl || '', statusCallback: n.statusCallback || '',
    })));
  } catch (e) { res.status(502).json({ error: twilioProblem(e).message }); }
});

/** What applying would change. Reads only. */
async function plan(numberSid) {
  const n = await tw().incomingPhoneNumbers(numberSid).fetch();
  const changes = [];
  const field = (thing, name, from, to) => { if ((from || '') !== to) changes.push({ thing, field: name, from: from || '(empty)', to }); };
  field(`Number ${n.phoneNumber}`, 'Incoming call webhook', n.voiceUrl, voiceUrl());
  field(`Number ${n.phoneNumber}`, 'Call status webhook', n.statusCallback, inboundStatusUrl());
  field(`Number ${n.phoneNumber}`, 'Incoming SMS webhook', n.smsUrl, smsUrl());

  const appSid = getSecret('TWILIO_TWIML_APP_SID');
  let app = null;
  if (appSid) { try { app = await tw().applications(appSid).fetch(); } catch { app = null; } }
  if (app) field(`TwiML App ${app.friendlyName}`, 'Voice URL', app.voiceUrl, voiceUrl());
  else changes.push({ thing: 'TwiML App', field: 'Create', from: '(none)', to: `New app "Ringside" with Voice URL ${voiceUrl()}` });

  if (!getSecret('TWILIO_API_KEY_SID') || !getSecret('TWILIO_API_KEY_SECRET')) {
    changes.push({ thing: 'API key', field: 'Create', from: '(none)', to: 'New Standard API key for browser calling' });
  }
  if ((getSetting('caller_id') || getSecret('TWILIO_CALLER_ID')) !== n.phoneNumber) {
    changes.push({ thing: 'This app', field: 'Caller number', from: getSetting('caller_id') || getSecret('TWILIO_CALLER_ID') || '(none)', to: n.phoneNumber });
  }
  return { number: { sid: n.sid, phoneNumber: n.phoneNumber }, app, changes };
}

router.post('/setup/twilio/plan', requireAdmin, async (req, res) => {
  if (!twilioConfigured()) return res.status(409).json({ error: 'Connect Twilio first.' });
  try {
    const p = await plan(String(req.body?.numberSid || ''));
    res.json({ number: p.number, changes: p.changes, publicUrlWarning: isPublicHttps(config.appUrl) ? null : `APP_URL is ${config.appUrl}. Twilio cannot reach that address, so webhooks will not work until APP_URL is a public https:// address.` });
  } catch (e) { res.status(400).json({ error: twilioProblem(e).message }); }
});

router.post('/setup/twilio/apply', requireAdmin, async (req, res) => {
  if (!twilioConfigured()) return res.status(409).json({ error: 'Connect Twilio first.' });
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Review the changes and confirm.' });
  const done = [];
  try {
    const p = await plan(String(req.body?.numberSid || ''));
    if (!config.demoMode) {
      await tw().incomingPhoneNumbers(p.number.sid).update({
        voiceUrl: voiceUrl(), voiceMethod: 'POST', statusCallback: inboundStatusUrl(), statusCallbackMethod: 'POST', smsUrl: smsUrl(), smsMethod: 'POST',
      });
      done.push('Pointed the number at this app');
      if (p.app) {
        if (p.app.voiceUrl !== voiceUrl()) { await tw().applications(p.app.sid).update({ voiceUrl: voiceUrl(), voiceMethod: 'POST' }); done.push('Updated the TwiML App'); }
      } else {
        const app = await tw().applications.create({ friendlyName: 'Ringside', voiceUrl: voiceUrl(), voiceMethod: 'POST' });
        setSecrets({ TWILIO_TWIML_APP_SID: app.sid }, req.user.email);
        done.push('Created a TwiML App');
      }
      if (!getSecret('TWILIO_API_KEY_SID') || !getSecret('TWILIO_API_KEY_SECRET')) {
        const key = await tw().newKeys.create({ friendlyName: 'Ringside browser calling' });
        setSecrets({ TWILIO_API_KEY_SID: key.sid, TWILIO_API_KEY_SECRET: key.secret }, req.user.email);
        done.push('Created an API key');
      }
    }
    setSecrets({ TWILIO_CALLER_ID: p.number.phoneNumber }, req.user.email);
    if (getSetting('caller_id')) setSetting('caller_id', p.number.phoneNumber);
    done.push(`Caller number set to ${p.number.phoneNumber}`);
    audit(req.user.id, 'twilio_configured', { number: p.number.phoneNumber, done });
    res.json({ ok: true, done });
  } catch (e) {
    res.status(502).json({ error: `${twilioProblem(e).message} Finished before the error: ${done.join('; ') || 'nothing'}.`, done });
  }
});

export default router;
