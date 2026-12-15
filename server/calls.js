// Call lifecycle: placing human and AI calls, Twilio status updates,
// outcomes, recordings, transfers and presence.
import fs from 'node:fs';
import path from 'node:path';
import { one, all, run, insert, update, now, tx } from './db.js';
import { config, twilioConfigured } from './config.js';
import { getSetting, callerId } from './settings.js';
import { checkCall, isDnc } from './compliance.js';
import { agentSnapshot } from './agentProfile.js';
import { audit } from './audit.js';
import { broadcast } from './events.js';
import { tw, publicUrl, identityFor } from './twilio.js';
import { agentHealth } from './agentLink.js';
import { registerJob, enqueue, PermanentError } from './jobs.js';
import { decorate } from './leads.js';
import { zonedParts, zonedToUtc } from './lib/time.js';
import { transcribeRecording } from './transcribe.js';

export const OUTCOMES = {
  no_answer: { label: 'No answer', leadStatus: 'called' },
  voicemail: { label: 'Voicemail', leadStatus: 'called' },
  busy: { label: 'Busy', leadStatus: 'called' },
  wrong_number: { label: 'Wrong number', leadStatus: 'wrong_number' },
  not_interested: { label: 'Not interested', leadStatus: 'not_interested' },
  callback: { label: 'Call back later', leadStatus: 'callback' },
  interested: { label: 'Interested – send preview', leadStatus: 'interested' },
  meeting_booked: { label: 'Meeting booked', leadStatus: 'meeting' },
  meeting_requested: { label: 'Meeting requested (to confirm)', leadStatus: 'interested' },
  dnc: { label: 'Do not call', leadStatus: 'dnc' },
  missed: { label: 'Missed inbound', leadStatus: null },
  failed: { label: 'Failed', leadStatus: 'called' },
};

export const ACTIVE_STATUSES = ['queued', 'initiated', 'ringing', 'in-progress'];
export const ENDED = ['completed', 'busy', 'no-answer', 'failed', 'canceled'];
/** Call creation timed out or the server restarted mid-request: a person must check before it is retried. */
export const REVIEW = 'needs_review';

// Telephony status only moves forward. Late or duplicate Twilio callbacks can't move it back.
const RANK = { prepared: 0, queued: 1, [REVIEW]: 1, initiated: 2, ringing: 3, 'in-progress': 4 };
for (const s of ENDED) RANK[s] = 5;

export const getCall = (id) => one('SELECT * FROM calls WHERE id = ?', id);

export function emitCall(callId) {
  const call = getCall(callId);
  if (call) broadcast('call_update', publicCall(call));
}

export function publicCall(c) {
  const { ai_analysis_json, agent_snapshot_json, recording_path, ...rest } = c;
  let agentVersion = null;
  try { agentVersion = agent_snapshot_json ? JSON.parse(agent_snapshot_json).version : null; } catch { /* old row */ }
  return {
    ...rest, has_recording: Boolean(recording_path), agent_config_version: agentVersion,
    analysis: ai_analysis_json ? JSON.parse(ai_analysis_json) : null,
  };
}

// ── Presence: which logged-in users have a registered browser phone ────
const presence = new Map(); // userId -> last heartbeat ms
export function heartbeat(userId) { presence.set(userId, Date.now()); }
export function goOffline(userId) { presence.delete(userId); }
export function onlineUsers() {
  const cutoff = Date.now() - 75_000;
  return [...presence].filter(([, t]) => t > cutoff).map(([id]) => id);
}

// ── DNC ────────────────────────────────────────────────────────────────
export function addDnc(phone, reason, addedBy) {
  if (!phone) return;
  run(`INSERT INTO dnc (phone_e164, reason, added_at, added_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(phone_e164) DO NOTHING`, phone, reason || null, now(), addedBy || null);
  run("UPDATE leads SET status = 'dnc', call_mode = 'human' WHERE phone_e164 = ?", phone);
}

// ── Human calls ────────────────────────────────────────────────────────
/** Step 1 of a browser call: run the guardrails and create the call row. */
export function prepareHumanCall(leadId, user, { override = false } = {}) {
  const lead = one('SELECT * FROM leads WHERE id = ?', leadId);
  if (!lead) return { error: 'Lead not found', status: 404 };
  const check = checkCall(lead, 'human', { override });
  if (!check.ok) return { error: 'Call blocked', status: 409, blocks: check.blocks };
  if (check.overridden.length) {
    audit(user.id, 'compliance_override', { leadId, phone: lead.phone_e164, blocks: check.overridden.map((b) => b.code) });
  }
  const callId = insert('calls', {
    lead_id: lead.id, mode: 'human', direction: 'outbound', status: 'prepared',
    from_number: callerId(), to_number: lead.phone_e164, created_by: user.id, created_at: now(),
  });
  return { callId, to: lead.phone_e164, overridden: check.overridden };
}

/** Called from /twilio/voice when the browser's Device.connect() reaches Twilio. */
export function claimPreparedCall(callId, fromIdentity, callSid) {
  const call = getCall(callId);
  if (!call || call.status !== 'prepared' || call.mode !== 'human') return null;
  if (identityFor(call.created_by) !== fromIdentity) return null;
  if (Date.now() - new Date(call.created_at) > 5 * 60_000) return null;
  tx(() => {
    update('calls', call.id, { status: 'initiated', twilio_call_sid: callSid, started_at: now() });
    run('UPDATE leads SET attempts = attempts + 1, last_called_at = ? WHERE id = ?', now(), call.lead_id);
  })();
  emitCall(call.id);
  return getCall(call.id);
}

// ── AI calls ───────────────────────────────────────────────────────────
/**
 * Place an AI call through Twilio. Returns { callId } or { error, blocks }.
 * opts: { campaignId, window, isTest, to, user }
 */
export async function startAiCall(lead, opts = {}) {
  if (getSetting('ai_calls_stopped')) return { error: 'AI calling is stopped for the whole app (Campaigns → Resume AI calling).', stopped: true };
  if (!opts.isTest) {
    const check = checkCall(lead, 'ai', { window: opts.window, tz: opts.tz });
    if (!check.ok) return { error: 'Call blocked', blocks: check.blocks };
  } else if (isDnc(opts.to)) {
    return { error: 'Call blocked', blocks: [{ code: 'dnc', message: 'This number is on your Do-not-call list.' }] };
  }
  const health = await agentHealth({ maxAgeMs: 0 });
  if (!health.ok) return { error: `AI agent is not healthy: ${typeof health.detail === 'string' ? health.detail : 'unhealthy'}`, agentDown: true };

  // The health check took time: re-read the lead and run every rule again right before dialing,
  // so an opt-out or consent change made in the meantime is honoured.
  if (getSetting('ai_calls_stopped')) return { error: 'AI calling has been stopped.', stopped: true };
  if (opts.isTest && isDnc(opts.to)) return { error: 'This number is on the Do-not-call list.' };
  if (!opts.isTest && lead.id) {
    lead = one('SELECT * FROM leads WHERE id = ?', lead.id);
    const check = lead ? checkCall(lead, 'ai', { window: opts.window, tz: opts.tz }) : { ok: false, blocks: [{ code: 'deleted', message: 'Lead deleted' }] };
    if (!check.ok) return { error: 'Call blocked', blocks: check.blocks };
  }

  const to = opts.to || lead.phone_e164;
  const snapshot = agentSnapshot();
  const callId = insert('calls', {
    lead_id: lead.id ?? null, campaign_id: opts.campaignId ?? null, mode: 'ai', direction: 'outbound',
    status: 'queued', from_number: callerId(), to_number: to, is_test: opts.isTest ? 1 : 0,
    agent_snapshot_json: JSON.stringify(snapshot),
    created_by: opts.user?.id ?? null, created_at: now(),
  });
  const leaveMessage = getSetting('voicemail_action') === 'leave_message';
  try {
    const c = await tw().calls.create({
      to, from: callerId(),
      url: publicUrl(`/twilio/ai-voice?callId=${callId}`), method: 'POST',
      statusCallback: publicUrl(`/twilio/status?callId=${callId}`), statusCallbackMethod: 'POST',
      statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      record: true, recordingChannels: 'dual',
      recordingStatusCallback: publicUrl('/twilio/recording'), recordingStatusCallbackEvent: ['completed'],
      machineDetection: leaveMessage ? 'DetectMessageEnd' : 'Enable',
      timeout: 25,
      // Hard stop at the carrier, in case the agent never hangs up.
      timeLimit: snapshot.maxCallSeconds + 30,
    });
    const fresh = getCall(callId);
    // A status callback may have arrived first and already moved the call on.
    update('calls', callId, {
      twilio_call_sid: c.sid, started_at: fresh.started_at || now(),
      ...(RANK[fresh.status] < RANK.initiated ? { status: 'initiated' } : {}),
    });
    if (lead.id) run('UPDATE leads SET attempts = attempts + 1, last_called_at = ? WHERE id = ?', now(), lead.id);
  } catch (err) {
    // A 4xx from Twilio means the request was rejected: no call exists. Anything else
    // (timeout, network error, 5xx) leaves us unsure, so never retry it automatically.
    const rejected = Number.isInteger(err.status) && err.status >= 400 && err.status < 500;
    if (rejected) {
      update('calls', callId, { status: 'failed', ended_at: now(), finalized_at: now(), outcome: 'failed', outcome_source: 'system', error: `Twilio rejected the call: ${err.message}` });
      emitCall(callId);
      return { error: `Twilio could not place the call: ${err.message}`, callId };
    }
    update('calls', callId, { status: REVIEW, error: `No reply from Twilio (${err.message}). The call may or may not have been placed; it will not be retried automatically.` });
    if (lead.id) run('UPDATE leads SET attempts = attempts + 1, last_called_at = ? WHERE id = ?', now(), lead.id);
    emitCall(callId);
    return { error: 'Twilio did not confirm the call. It is marked for review and will not be retried automatically.', callId, ambiguous: true };
  }
  emitCall(callId);
  return { callId };
}

// ── Twilio status updates ──────────────────────────────────────────────
/** Apply a Twilio status callback (parent or child leg) to our call row. */
export function applyTwilioStatus(callId, p) {
  const call = getCall(callId);
  if (!call) return;
  const status = p.CallStatus;
  if (!(status in RANK)) return;
  const patch = {};
  if (p.CallSid && p.ParentCallSid && p.CallSid !== call.twilio_call_sid) patch.child_call_sid = p.CallSid;
  // A call we marked for review: Twilio's own callback proves it exists, so adopt its SID.
  if (p.CallSid && !p.ParentCallSid && !call.twilio_call_sid) patch.twilio_call_sid = p.CallSid;
  if (p.AnsweredBy) patch.answered_by = p.AnsweredBy;
  if (status === 'in-progress' && !call.answered_at) patch.answered_at = now();
  if (RANK[status] > (RANK[call.status] ?? -1)) patch.status = status;
  if (ENDED.includes(status)) {
    patch.ended_at = call.ended_at || now();
    if (p.CallDuration && !call.duration_sec) patch.duration_sec = Number(p.CallDuration);
  }
  if (Object.keys(patch).length) update('calls', call.id, patch);
  if (ENDED.includes(status)) finalizeCall(call.id, status);
  emitCall(call.id);
}

/**
 * When a call ends: fill automatic outcomes, cost, campaign retries.
 * Runs once per call, however many "completed" callbacks Twilio sends.
 */
export function finalizeCall(callId, twStatus) {
  if (run('UPDATE calls SET finalized_at = ? WHERE id = ? AND finalized_at IS NULL', now(), callId).changes !== 1) return;
  const call = getCall(callId);
  if (!call) return;
  const patch = {};
  if (!call.duration_sec && call.answered_at) {
    patch.duration_sec = Math.max(0, Math.round((Date.now() - new Date(call.answered_at)) / 1000));
  }
  const minutes = Math.ceil((patch.duration_sec ?? call.duration_sec ?? 0) / 60);
  const twilioCost = minutes * Number(getSetting('twilio_rate_per_min') || 0);
  const agentCost = call.ai_analysis_json ? Number(JSON.parse(call.ai_analysis_json).cost_estimate || 0) : 0;
  patch.cost_estimate = Math.round((twilioCost + agentCost) * 10000) / 10000;

  // Outcomes we can infer without a human (AI calls only; humans pick their own).
  if (!call.outcome && call.mode === 'ai' && call.direction === 'outbound') {
    let auto = null;
    if (twStatus === 'no-answer' || twStatus === 'canceled') auto = 'no_answer';
    else if (twStatus === 'busy') auto = 'busy';
    else if (twStatus === 'failed') auto = 'failed';
    else if (String(call.answered_by || '').startsWith('machine') || call.answered_by === 'fax') auto = 'voicemail';
    if (auto) { update('calls', callId, patch); applyOutcome(callId, auto, { system: true }); }
  }
  update('calls', callId, patch);
  if (call.campaign_id && !call.is_test) onCampaignCallEnded?.(getCall(callId));
}

let onCampaignCallEnded = null;
export function setCampaignHook(fn) { onCampaignCallEnded = fn; }

// ── Outcomes ───────────────────────────────────────────────────────────
/** Next business day 10:00 UK time, as a fallback call-back slot. */
export function nextBusinessMorning(from = new Date()) {
  const d = new Date(from.getTime() + 86400_000);
  for (let i = 0; i < 7; i++) {
    const p = zonedParts(d, config.defaultTimezone);
    if (p.weekday >= 1 && p.weekday <= 5) {
      const pad = (n) => String(n).padStart(2, '0');
      return zonedToUtc(`${p.year}-${pad(p.month)}-${pad(p.day)}T10:00`, config.defaultTimezone);
    }
    d.setTime(d.getTime() + 86400_000);
  }
  return d;
}

/**
 * Save an outcome on a call and update the lead.
 * opts: { notes, callbackAt (ISO), email, meetingAt, user, system }
 */
export function applyOutcome(callId, outcome, opts = {}) {
  if (!OUTCOMES[outcome]) throw new Error(`Unknown outcome ${outcome}`);
  const call = getCall(callId);
  if (!call) throw new Error('Call not found');
  tx(() => {
    const patch = { outcome, outcome_source: opts.source || (opts.system ? 'system' : 'human') };
    if (opts.notes !== undefined) patch.notes = opts.notes;
    update('calls', callId, patch);
    if (!call.lead_id) return;
    const leadPatch = {};
    const status = OUTCOMES[outcome].leadStatus;
    if (status) leadPatch.status = status;
    if (outcome === 'callback') leadPatch.next_callback_at = opts.callbackAt || nextBusinessMorning().toISOString();
    else if (status) leadPatch.next_callback_at = null;
    if (opts.email) leadPatch.email = opts.email;
    if (outcome === 'interested' || outcome === 'meeting_booked') leadPatch.priority = 10;
    update('leads', call.lead_id, leadPatch);
    if (outcome === 'dnc') {
      const lead = one('SELECT phone_e164 FROM leads WHERE id = ?', call.lead_id);
      addDnc(lead?.phone_e164 || call.to_number, opts.system ? 'Requested during AI call' : 'Requested during call', opts.user?.email || 'system');
      audit(opts.user?.id ?? null, 'dnc_added', { phone: lead?.phone_e164, callId });
    }
  })();
  emitCall(callId);
}

// ── Agent results (POST /api/agent/result) ─────────────────────────────
// Agent outcomes are AI-inferred. A "meeting" from the agent is only a request: nothing
// is booked until a person confirms it, so it maps to meeting_requested.
const AGENT_OUTCOME_MAP = {
  interested: 'interested', send_preview: 'interested', preview_sent: 'interested',
  meeting: 'meeting_requested', meeting_booked: 'meeting_requested', booked: 'meeting_requested', meeting_requested: 'meeting_requested',
  callback: 'callback', call_back: 'callback', call_back_later: 'callback',
  not_interested: 'not_interested', no: 'not_interested',
  voicemail: 'voicemail', no_answer: 'no_answer', busy: 'busy',
  wrong_number: 'wrong_number', dnc: 'dnc', do_not_call: 'dnc',
};

/** Map an agent result to one of our outcomes, or null if it isn't one we recognise. */
export function mapAgentOutcome(r) {
  if (r.do_not_call === true) return 'dnc';
  const key = String(r.outcome || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (AGENT_OUTCOME_MAP[key]) return AGENT_OUTCOME_MAP[key];
  if (validTime(r.meeting_time)) return 'meeting_requested';
  if (validTime(r.callback_time)) return 'callback';
  if (r.interested === true) return 'interested';
  return null; // unknown: leave it for a person to set
}

const validTime = (v) => typeof v === 'string' && !Number.isNaN(new Date(v).getTime());
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$/;

export function applyAgentResult(r) {
  const call = getCall(Number(r.callId));
  if (!call) return { error: 'Unknown callId', status: 404 };
  if (call.mode !== 'ai') return { error: 'Not an AI call', status: 409 };
  // One result per call. A retried or replayed POST changes nothing.
  if (run('UPDATE calls SET result_at = ? WHERE id = ? AND result_at IS NULL', now(), call.id).changes !== 1) {
    return { ok: true, duplicate: true, outcome: call.outcome };
  }
  const email = typeof r.email === 'string' && EMAIL.test(r.email.trim()) ? r.email.trim() : null;
  const analysis = {
    outcome_raw: str(r.outcome, 50), interested: typeof r.interested === 'boolean' ? r.interested : null, email,
    callback_time: validTime(r.callback_time) ? r.callback_time : null, do_not_call: r.do_not_call === true,
    meeting_time: validTime(r.meeting_time) ? r.meeting_time : null,
    cost_estimate: Math.max(0, Number(r.cost_estimate) || 0),
    latency_ms: Array.isArray(r.latency_ms) ? r.latency_ms.filter(Number.isFinite).slice(0, 200) : undefined,
  };
  const transcript = Array.isArray(r.transcript)
    ? r.transcript.slice(0, 500).map((t) => `${t.role === 'user' || t.speaker === 'caller' ? 'Lead' : 'Agent'}: ${String(t.text ?? '').slice(0, 2000)}`).join('\n')
    : str(r.transcript, 100_000) ?? call.transcript;
  update('calls', call.id, {
    transcript: transcript || null, summary: str(r.summary, 2000),
    ai_analysis_json: JSON.stringify(analysis),
  });
  const outcome = mapAgentOutcome(r);
  const callbackAt = analysis.callback_time ? new Date(analysis.callback_time).toISOString() : null;
  // A person's outcome always wins over the AI's guess.
  const fresh = getCall(call.id);
  if (outcome && (outcome === 'dnc' || fresh.outcome_source !== 'human')) {
    applyOutcome(call.id, outcome, { callbackAt, email: email || undefined, source: 'ai', system: true, notes: str(r.summary, 2000) || undefined });
  }
  if (call.ended_at) {
    // Result arrived after the status callback: refresh the cost with the agent's share.
    const fresh = getCall(call.id);
    const minutes = Math.ceil((fresh.duration_sec || 0) / 60);
    update('calls', call.id, { cost_estimate: Math.round((minutes * Number(getSetting('twilio_rate_per_min') || 0) + analysis.cost_estimate) * 10000) / 10000 });
  }
  emitCall(call.id);
  return { ok: true, outcome };
}

// ── SMS ────────────────────────────────────────────────────────────────
/**
 * Imported contact values go into prompts and texts, so treat them as untrusted:
 * one line, no braces or angle brackets, and short.
 */
export function safeValue(v, max = 120) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[{}<>`]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function fillTemplate(body, lead) {
  const map = {
    business: safeValue(lead?.business) || 'your business', name: safeValue(lead?.contact_name, 60) || 'there',
    reviews: safeValue(lead?.reviews, 10), preview: safeValue(lead?.preview_url, 300), city: safeValue(lead?.city, 60),
    website: safeValue(lead?.website, 300), niche: safeValue(lead?.niche, 60),
  };
  return String(body || '').replace(/\{(\w+)\}/g, (m, k) => (k in map ? map[k] : m));
}

export async function sendSms(leadId, { body, templateId, callId, sentBy }) {
  const lead = one('SELECT * FROM leads WHERE id = ?', leadId);
  if (!lead?.phone_e164) throw new PermanentError('Lead has no valid phone number');
  if (lead.status === 'dnc' || one('SELECT 1 FROM dnc WHERE phone_e164 = ?', lead.phone_e164)) {
    throw new PermanentError('Number is on the Do-not-call list');
  }
  if (!body) {
    const templates = getSetting('sms_templates');
    const t = templates.find((x) => x.id === (templateId || getSetting('default_sms_template'))) || templates[0];
    body = fillTemplate(t?.body, lead);
  }
  if (!String(body || '').trim()) throw new PermanentError('The text message is empty');
  const msg = await tw().messages.create({ to: lead.phone_e164, from: callerId(), body: String(body).slice(0, 1000) });
  const id = insert('messages', {
    lead_id: lead.id, call_id: callId ?? null, direction: 'outbound', to_number: lead.phone_e164,
    from_number: callerId(), body, twilio_sid: msg.sid, status: msg.status, sent_by: sentBy || null, created_at: now(),
  });
  broadcast('sms_sent', { leadId: lead.id, id });
  return { id, sid: msg.sid, body };
}

// ── Transfer / take over ───────────────────────────────────────────────
/** Move a live call to a browser. Returns { transferred } or { callbackAt }. */
export async function transferToHuman(callId, { userId } = {}) {
  const call = getCall(callId);
  if (!call?.twilio_call_sid || !ACTIVE_STATUSES.includes(call.status)) return { error: 'Call is not live', status: 409 };
  const online = onlineUsers();
  const target = userId && online.includes(userId) ? userId : online[0];
  if (!target) {
    const callbackAt = nextBusinessMorning().toISOString();
    if (call.lead_id) run("UPDATE leads SET status = 'callback', next_callback_at = ? WHERE id = ?", callbackAt, call.lead_id);
    return { transferred: false, callbackAt };
  }
  const twimlStr = `<Response><Dial answerOnBridge="true"><Client><Identity>${identityFor(target)}</Identity><Parameter name="takeover" value="${call.id}"/></Client></Dial></Response>`;
  await tw().calls(call.twilio_call_sid).update({ twiml: twimlStr });
  update('calls', call.id, { mode: 'ai', notes: [call.notes, 'Taken over by human'].filter(Boolean).join('\n') });
  broadcast('takeover', { callId: call.id, userId: target });
  return { transferred: true, userId: target };
}

export async function hangupCall(callId) {
  const call = getCall(callId);
  if (!call?.twilio_call_sid) return { error: 'Call has no Twilio SID', status: 409 };
  if (!ACTIVE_STATUSES.includes(call.status)) return { ok: true, already: true };
  await tw().calls(call.twilio_call_sid).update({ status: 'completed' });
  return { ok: true };
}

// ── Recordings ─────────────────────────────────────────────────────────
export function recordingFile(callId) {
  return path.join(config.recordingsDir, `${callId}.mp3`);
}

/** Only Twilio's own API host gets our credentials. */
export const isTwilioRecordingUrl = (u) => /^https:\/\/api\.twilio\.com\/[\w/.-]+$/.test(String(u || '')) && !String(u).includes('..');

async function downloadRecording({ callId, recordingSid, recordingUrl, duration }) {
  const call = getCall(callId);
  if (!call) throw new PermanentError('call gone');
  if (!isTwilioRecordingUrl(recordingUrl)) throw new PermanentError('Recording URL is not on api.twilio.com; refusing to send credentials');
  const res = await fetch(`${recordingUrl}.mp3`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${config.twilio.accountSid}:${config.twilio.authToken}`).toString('base64') },
  });
  if (res.status === 404) throw new Error('Recording not ready yet');
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const file = recordingFile(callId);
  // A call can have more than one recording (e.g. voicemail after a missed inbound): keep the first, suffix the rest.
  const target = call.recording_path && call.recording_sid !== recordingSid ? file.replace(/\.mp3$/, `-${recordingSid}.mp3`) : file;
  fs.writeFileSync(target, Buffer.from(await res.arrayBuffer()));
  update('calls', callId, {
    recording_sid: call.recording_sid || recordingSid,
    recording_path: call.recording_path || target,
    recording_url_remote: getSetting('delete_from_twilio') ? null : recordingUrl,
    recording_duration_sec: duration ? Number(duration) : call.recording_duration_sec,
  });
  if (getSetting('delete_from_twilio')) {
    try { await tw().recordings(recordingSid).remove(); } catch (e) { console.warn(`[rec] could not delete ${recordingSid} from Twilio: ${e.message}`); }
  }
  if (call.mode === 'human' && getSetting('transcribe_human') !== 'off') enqueue('transcribe', { callId });
  emitCall(callId);
}

async function transcribeJob({ callId }) {
  const call = getCall(callId);
  if (!call?.recording_path || call.transcript) return;
  const text = await transcribeRecording(call.recording_path, getSetting('transcribe_human'));
  if (text) { update('calls', callId, { transcript: text }); emitCall(callId); }
}

/** Delete local recordings older than the retention setting. */
async function retentionJob() {
  const days = Number(getSetting('retention_days') || 0);
  if (days > 0) {
    const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
    for (const c of all('SELECT id, recording_path FROM calls WHERE recording_path IS NOT NULL AND created_at < ?', cutoff)) {
      try { fs.rmSync(c.recording_path, { force: true }); } catch { /* already gone */ }
      update('calls', c.id, { recording_path: null });
    }
  }
  const tDays = Number(getSetting('transcript_retention_days') || 0);
  if (tDays > 0) {
    run(`UPDATE calls SET transcript = NULL, summary = NULL, ai_analysis_json = NULL
         WHERE created_at < ? AND (transcript IS NOT NULL OR summary IS NOT NULL)`, new Date(Date.now() - tDays * 86400_000).toISOString());
  }
  // Browser calls prepared but never connected.
  run(`UPDATE calls SET status = 'canceled', ended_at = COALESCE(ended_at, ?), finalized_at = COALESCE(finalized_at, ?)
       WHERE status = 'prepared' AND created_at < ?`, now(), now(), new Date(Date.now() - 3600_000).toISOString());
  enqueue('retention', {}, new Date(Date.now() + 6 * 3600_000));
}

/**
 * After a restart: an AI call still 'queued' with no Twilio SID was mid-request when the
 * process stopped. Twilio may have placed it, so it goes to review instead of being retried.
 */
export function recoverCallsOnStartup() {
  const r = run(`UPDATE calls SET status = ?, error = 'The server stopped while this call was being placed. It may or may not have been placed.'
                 WHERE mode = 'ai' AND status = 'queued' AND twilio_call_sid IS NULL`, REVIEW);
  return r.changes;
}

/**
 * Reconcile calls against Twilio: adopt the SID of calls marked for review when exactly one
 * matching call exists, and close live calls whose final callback never arrived.
 */
export async function reconcileCalls() {
  if (!twilioConfigured()) return;
  for (const c of all('SELECT * FROM calls WHERE status = ? AND twilio_call_sid IS NULL AND created_at < ?', REVIEW, new Date(Date.now() - 60_000).toISOString())) {
    let found;
    try {
      found = await tw().calls.list({ to: c.to_number, from: c.from_number, startTimeAfter: new Date(new Date(c.created_at) - 120_000), limit: 5 });
    } catch (e) { console.warn(`[reconcile] call ${c.id}: ${e.message}`); continue; }
    const unknown = found.filter((x) => !one('SELECT 1 FROM calls WHERE twilio_call_sid = ?', x.sid));
    if (unknown.length === 1) {
      const x = unknown[0];
      update('calls', c.id, { twilio_call_sid: x.sid, error: `${c.error || ''} Reconciled: Twilio has this call (${x.sid}).`.trim(), started_at: c.started_at || now() });
      update('calls', c.id, { status: 'initiated' });
      applyTwilioStatus(c.id, { CallSid: x.sid, CallStatus: x.status, CallDuration: x.duration });
    } else if (unknown.length > 1) {
      update('calls', c.id, { error: 'Several matching calls found at Twilio. Check the Twilio console.' });
    } else if (Date.now() - new Date(c.created_at) > 15 * 60_000 && !String(c.error || '').includes('No matching call')) {
      update('calls', c.id, { error: `${c.error || ''} No matching call found at Twilio after 15 minutes. Check the Twilio console before calling this contact again.`.trim() });
      emitCall(c.id);
    }
  }
  const marks = ACTIVE_STATUSES.map(() => '?').join(',');
  for (const c of all(`SELECT * FROM calls WHERE status IN (${marks}) AND twilio_call_sid IS NOT NULL AND created_at < ?`, ...ACTIVE_STATUSES, new Date(Date.now() - 10 * 60_000).toISOString())) {
    try {
      const x = await tw().calls(c.twilio_call_sid).fetch();
      if (ENDED.includes(x.status)) applyTwilioStatus(c.id, { CallSid: c.twilio_call_sid, CallStatus: x.status, CallDuration: x.duration });
    } catch (e) { console.warn(`[reconcile] call ${c.id}: ${e.message}`); }
  }
}

async function reconcileJob() {
  try { await reconcileCalls(); } finally { enqueue('reconcile', {}, new Date(Date.now() + 2 * 60_000)); }
}

/** Hang up every live AI call (the separate "end active calls" control). */
export async function endActiveAiCalls() {
  const marks = ACTIVE_STATUSES.map(() => '?').join(',');
  const live = all(`SELECT id FROM calls WHERE mode = 'ai' AND status IN (${marks})`, ...ACTIVE_STATUSES);
  let ended = 0;
  for (const c of live) {
    try { const r = await hangupCall(c.id); if (r.ok) ended++; } catch (e) { console.warn(`[stop] call ${c.id}: ${e.message}`); }
  }
  return { live: live.length, ended };
}

export function registerCallJobs() {
  registerJob('recording', downloadRecording, { concurrency: 2, maxAttempts: 6, backoffMs: 5000 });
  registerJob('transcribe', transcribeJob, { concurrency: 1, maxAttempts: 3, backoffMs: 30_000 });
  registerJob('retention', retentionJob, { concurrency: 1, maxAttempts: 1 });
  registerJob('reconcile', reconcileJob, { concurrency: 1, maxAttempts: 1 });
  if (!one("SELECT 1 FROM jobs WHERE type = 'retention' AND status = 'queued'")) enqueue('retention', {});
  if (!one("SELECT 1 FROM jobs WHERE type = 'reconcile' AND status = 'queued'")) enqueue('reconcile', {}, new Date(Date.now() + 60_000));
}

export function leadForCall(call) {
  return call?.lead_id ? decorate(one('SELECT * FROM leads WHERE id = ?', call.lead_id)) : null;
}
