import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import Papa from 'papaparse';
import { one, all, update } from '../db.js';
import { config, voiceConfigured } from '../config.js';
import { getSetting } from '../settings.js';
import { audit } from '../audit.js';
import { accessToken, identityFor } from '../twilio.js';
import { agentHealth } from '../agentLink.js';
import { zonedToUtc } from '../lib/time.js';
import { normalisePhone } from '../lib/phone.js';
import {
  OUTCOMES, ACTIVE_STATUSES, prepareHumanCall, startAiCall, applyOutcome, getCall, publicCall, emitCall,
  sendSms, transferToHuman, hangupCall, heartbeat, goOffline, onlineUsers,
} from '../calls.js';

const router = express.Router();

router.get('/token', (req, res) => {
  if (!voiceConfigured()) {
    return res.status(503).json({ error: 'Twilio voice is not configured yet. Fill in the TWILIO_* values in .env and restart.' });
  }
  const ttl = 3600;
  res.json({ token: accessToken(req.user.id, ttl), identity: identityFor(req.user.id), ttl });
});

router.post('/presence', (req, res) => {
  if (req.body?.online === false) goOffline(req.user.id); else heartbeat(req.user.id);
  res.json({ online: onlineUsers().includes(req.user.id) });
});

router.get('/outcomes', (req, res) => res.json(OUTCOMES));

// ── Human call ─────────────────────────────────────────────────────────
router.post('/calls/human', (req, res) => {
  const out = prepareHumanCall(Number(req.body.leadId), req.user, { override: Boolean(req.body.override) });
  if (out.error) return res.status(out.status).json(out);
  res.json(out);
});

router.post('/calls/:id/outcome', (req, res) => {
  const call = getCall(req.params.id);
  if (!call) return res.status(404).json({ error: 'Call not found' });
  const { outcome, notes, email, callbackLocal, callbackAt } = req.body || {};
  if (!OUTCOMES[outcome]) return res.status(400).json({ error: 'Unknown outcome' });
  let cb = callbackAt ? new Date(callbackAt) : callbackLocal ? zonedToUtc(callbackLocal, config.defaultTimezone) : null;
  if (cb && Number.isNaN(cb.getTime())) cb = null;
  if (outcome === 'callback' && cb && cb < new Date()) return res.status(400).json({ error: 'Call-back time is in the past.' });
  applyOutcome(call.id, outcome, { notes, email: email || undefined, callbackAt: cb?.toISOString(), user: req.user, source: 'human' });
  res.json(publicCall(getCall(call.id)));
});

router.patch('/calls/:id', (req, res) => {
  const call = getCall(req.params.id);
  if (!call) return res.status(404).json({ error: 'Call not found' });
  if (typeof req.body.notes === 'string') update('calls', call.id, { notes: req.body.notes.slice(0, 10000) });
  emitCall(call.id);
  res.json(publicCall(getCall(call.id)));
});

router.post('/calls/:id/hangup', async (req, res) => {
  const out = await hangupCall(Number(req.params.id));
  res.status(out.error ? out.status : 200).json(out);
});

router.post('/calls/:id/takeover', async (req, res) => {
  if (!onlineUsers().includes(req.user.id)) {
    return res.status(409).json({ error: 'Your browser phone is not connected. Open the Dialer page so it can register, then try again.' });
  }
  const out = await transferToHuman(Number(req.params.id), { userId: req.user.id });
  if (out.error) return res.status(out.status).json(out);
  audit(req.user.id, 'ai_call_takeover', { callId: Number(req.params.id) });
  res.json(out);
});

router.post('/leads/:id/sms', async (req, res) => {
  try {
    const out = await sendSms(Number(req.params.id), {
      body: req.body.body, templateId: req.body.templateId, callId: req.body.callId, sentBy: req.user.email,
    });
    res.json(out);
  } catch (e) {
    res.status(e.permanent ? 409 : 502).json({ error: e.message });
  }
});

// ── AI calls ───────────────────────────────────────────────────────────
router.post('/calls/ai', async (req, res) => {
  const lead = one('SELECT * FROM leads WHERE id = ?', Number(req.body.leadId));
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const out = await startAiCall(lead, { user: req.user });
  if (out.error) return res.status(409).json(out);
  res.json(out);
});

// Test call to a number the user typed and confirmed (their own phone). Never a contact list.
router.post('/calls/test-ai', async (req, res) => {
  const raw = req.body.to || getSetting('test_number');
  if (!raw) return res.status(400).json({ error: 'Enter the phone number to call for the test.' });
  if (req.body.confirm !== true) return res.status(400).json({ error: 'Confirm that this is your own number and that you agree to receive the test call.' });
  const { e164, valid } = normalisePhone(raw, getSetting('default_country'));
  if (!valid) return res.status(400).json({ error: 'That phone number is not valid. Include the country code, e.g. +44 20 7946 0123.' });
  const to = e164;
  audit(req.user.id, 'ai_test_call', { to });
  const out = await startAiCall({ id: null, phone_e164: to }, { isTest: true, to, user: req.user });
  if (out.error) return res.status(409).json(out);
  res.json(out);
});

router.get('/agent-status', async (req, res) => {
  const h = await agentHealth({ maxAgeMs: 0 });
  res.json({ ...h, mode: getSetting('agent_mode') || config.agent.mode });
});

router.get('/calls/live', (req, res) => {
  const marks = ACTIVE_STATUSES.map(() => '?').join(',');
  res.json(all(`SELECT c.*, l.business, l.contact_name FROM calls c LEFT JOIN leads l ON l.id = c.lead_id
    WHERE c.status IN (${marks}) ORDER BY c.id DESC`, ...ACTIVE_STATUSES).map(publicCall));
});

// ── Call history ───────────────────────────────────────────────────────
function callQuery(q) {
  const where = [];
  const params = [];
  if (q.listId) { where.push('l.list_id = ?'); params.push(q.listId); }
  if (q.leadId) { where.push('c.lead_id = ?'); params.push(q.leadId); }
  if (q.mode) { where.push('c.mode = ?'); params.push(q.mode); }
  if (q.direction) { where.push('c.direction = ?'); params.push(q.direction); }
  if (q.outcome) { where.push('c.outcome = ?'); params.push(q.outcome); }
  if (q.status) { where.push('c.status = ?'); params.push(q.status); }
  if (q.source) { where.push('c.outcome_source = ?'); params.push(q.source); }
  if (q.from) { where.push('c.created_at >= ?'); params.push(zonedToUtc(`${q.from}T00:00`, config.defaultTimezone).toISOString()); }
  if (q.to) { where.push('c.created_at < ?'); params.push(new Date(zonedToUtc(`${q.to}T00:00`, config.defaultTimezone).getTime() + 86400_000).toISOString()); }
  if (q.minDuration) { where.push('COALESCE(c.duration_sec, 0) >= ?'); params.push(Number(q.minDuration)); }
  if (q.q) {
    where.push('(l.business LIKE ? OR l.contact_name LIKE ? OR c.to_number LIKE ? OR c.from_number LIKE ? OR c.notes LIKE ? OR c.transcript LIKE ?)');
    const like = `%${String(q.q).slice(0, 100)}%`;
    params.push(like, like, like, like, like, like);
  }
  where.push("c.status != 'prepared'");
  return { sql: `SELECT c.*, l.business, l.contact_name, l.list_id, li.name AS list_name FROM calls c
    LEFT JOIN leads l ON l.id = c.lead_id LEFT JOIN lists li ON li.id = l.list_id
    WHERE ${where.join(' AND ')} ORDER BY c.id DESC`, params };
}

router.get('/calls', (req, res) => {
  const { sql, params } = callQuery(req.query);
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  res.json(all(`${sql} LIMIT ? OFFSET ?`, ...params, limit, offset).map(publicCall));
});

router.get('/calls/export.csv', (req, res) => {
  const { sql, params } = callQuery(req.query);
  const rows = all(sql, ...params);
  const base = config.appUrl;
  res.attachment(`calls-${new Date().toISOString().slice(0, 10)}.csv`).type('text/csv').send(Papa.unparse(rows.map((c) => ({
    id: c.id, date_utc: c.started_at || c.created_at, list: c.list_name, business: c.business, contact: c.contact_name,
    direction: c.direction, mode: c.mode, to: c.to_number, from: c.from_number, call_status: c.status,
    duration_sec: c.duration_sec, outcome: c.outcome, outcome_source: c.outcome_source || '', notes: c.notes, summary: c.summary,
    estimated_cost: c.cost_estimate, recording_link: c.recording_path ? `${base}/api/calls/${c.id}/recording` : '',
  }))));
});

router.get('/calls/:id', (req, res) => {
  const c = one(`SELECT c.*, l.business, l.contact_name, l.list_id FROM calls c LEFT JOIN leads l ON l.id = c.lead_id WHERE c.id = ?`, req.params.id);
  if (!c) return res.status(404).json({ error: 'Call not found' });
  // Confirmed actions: texts Twilio accepted for this call (not what the AI said it did).
  const messages = all('SELECT id, direction, body, status, sent_by, twilio_sid, created_at FROM messages WHERE call_id = ? ORDER BY id', c.id);
  const dnc = c.to_number ? one('SELECT reason, added_at, added_by FROM dnc WHERE phone_e164 = ?', c.direction === 'inbound' ? c.from_number : c.to_number) : null;
  res.json({ ...publicCall(c), messages, dnc: dnc || null, rate_per_min: Number(getSetting('twilio_rate_per_min')) || 0, currency: getSetting('currency') });
});

// Streams the recording from this server (supports HTTP range requests for seeking).
router.get('/calls/:id/recording', (req, res) => {
  const call = getCall(req.params.id);
  if (!call?.recording_path || !fs.existsSync(call.recording_path)) return res.status(404).json({ error: 'No recording' });
  // Only files inside our recordings folder are ever served.
  if (!path.resolve(call.recording_path).startsWith(path.resolve(config.recordingsDir) + path.sep)) return res.status(404).json({ error: 'No recording' });
  const opts = { headers: { 'Cache-Control': 'private, max-age=3600' } };
  if (req.query.download) return res.download(call.recording_path, `call-${call.id}.mp3`, opts);
  res.type('audio/mpeg').sendFile(call.recording_path, opts);
});

export default router;
