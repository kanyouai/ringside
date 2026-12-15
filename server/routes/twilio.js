// Twilio webhooks. Every route validates X-Twilio-Signature.
import express from 'express';
import { one, insert, update, now } from '../db.js';
import { config } from '../config.js';
import { getSetting, callerId } from '../settings.js';
import { validateTwilio, VoiceResponse, twiml, publicUrl, identityFor } from '../twilio.js';
import { connectToAgent, agentHealth } from '../agentLink.js';
import { agentSnapshot, snapshotFor } from '../agentProfile.js';
import { inWindow } from '../lib/time.js';
import { enqueue } from '../jobs.js';
import {
  claimPreparedCall, applyTwilioStatus, getCall, emitCall, onlineUsers, applyOutcome, fillTemplate, addDnc, ENDED,
} from '../calls.js';

const router = express.Router();
router.use(express.urlencoded({ extended: false }), validateTwilio);

const say = (r, text) => r.say({ voice: 'Polly.Amy', language: 'en-GB' }, text);

function recordingAttrs() {
  return {
    record: 'record-from-answer-dual',
    recordingStatusCallback: publicUrl('/twilio/recording'),
    recordingStatusCallbackEvent: 'completed',
  };
}

// Browser calls (TwiML App Voice URL) — and inbound calls if the number points here too.
router.post('/voice', (req, res) => {
  const p = req.body;
  if (!String(p.From || '').startsWith('client:')) return handleInbound(req, res);

  const r = new VoiceResponse();
  const call = claimPreparedCall(Number(p.callId), p.From.slice('client:'.length), p.CallSid);
  if (!call) {
    say(r, 'This call was not prepared by the dialer, so it has been blocked.');
    r.hangup();
    return twiml(res, r);
  }
  const notice = getSetting('recording_notice');
  const dial = r.dial({
    callerId: callerId(), answerOnBridge: true, timeout: 25, timeLimit: 2 * 3600,
    action: publicUrl(`/twilio/dial-done?callId=${call.id}`), method: 'POST',
    ...recordingAttrs(),
  });
  dial.number({
    statusCallback: publicUrl(`/twilio/status?callId=${call.id}`),
    statusCallbackEvent: 'initiated ringing answered completed',
    statusCallbackMethod: 'POST',
    ...(notice === 'play' ? { url: publicUrl('/twilio/notice'), method: 'POST' } : {}),
  }, call.to_number);
  twiml(res, r);
});

// Played to the called person when they answer, before the call is bridged.
router.post('/notice', (req, res) => {
  const r = new VoiceResponse();
  say(r, getSetting('recording_notice_text'));
  twiml(res, r);
});

// <Dial action>: final result of the outbound leg of a browser call.
router.post('/dial-done', (req, res) => {
  const callId = Number(req.query.callId);
  const status = req.body.DialCallStatus;
  if (getCall(callId)) {
    applyTwilioStatus(callId, {
      CallStatus: !status || status === 'answered' ? 'completed' : status,
      CallDuration: req.body.DialCallDuration,
    });
  }
  const r = new VoiceResponse();
  r.hangup();
  twiml(res, r);
});

// Status callbacks for both human (child leg) and AI calls.
router.post('/status', (req, res) => {
  const callId = Number(req.query.callId);
  if (callId) applyTwilioStatus(callId, req.body);
  res.sendStatus(204);
});

router.post('/recording', (req, res) => {
  const p = req.body;
  if (p.RecordingStatus && p.RecordingStatus !== 'completed') return res.sendStatus(204);
  const call = Number(req.query.callId)
    ? getCall(Number(req.query.callId))
    : one('SELECT * FROM calls WHERE twilio_call_sid = ? OR child_call_sid = ? ORDER BY id DESC LIMIT 1', p.CallSid, p.CallSid);
  if (call) {
    enqueue('recording', { callId: call.id, recordingSid: p.RecordingSid, recordingUrl: p.RecordingUrl, duration: p.RecordingDuration });
  } else {
    console.warn(`[twilio] recording for unknown call ${p.CallSid}`);
  }
  res.sendStatus(204);
});

// AI calls: Twilio fetches this once the lead answers (after answering-machine detection).
router.post('/ai-voice', (req, res) => {
  const r = new VoiceResponse();
  const call = getCall(Number(req.query.callId));
  if (!call) { r.hangup(); return twiml(res, r); }
  const answeredBy = req.body.AnsweredBy || '';
  update('calls', call.id, {
    answered_by: answeredBy || null, answered_at: call.answered_at || now(),
    ...(ENDED.includes(call.status) ? {} : { status: 'in-progress' }),
    ...(!call.twilio_call_sid && req.body.CallSid ? { twilio_call_sid: req.body.CallSid } : {}),
  });
  emitCall(call.id);

  const isMachine = answeredBy.startsWith('machine') || answeredBy === 'fax';
  if (isMachine && getSetting('voicemail_action') !== 'leave_message') {
    applyOutcome(call.id, 'voicemail', { system: true });
    r.hangup();
    return twiml(res, r);
  }
  const lead = call.lead_id ? one('SELECT * FROM leads WHERE id = ?', call.lead_id) : testLead(call);
  try {
    connectToAgent(r, { call, lead, answeredBy, firstMessage: fillTemplate(snapshotFor(call).firstMessage, lead) });
  } catch (e) {
    console.error(`[ai-voice] ${e.message}`);
    say(r, 'Sorry, we are having technical trouble. We will call you back. Goodbye.');
    r.hangup();
  }
  twiml(res, r);
});

const testLead = (call) => ({ id: '', business: 'Test call', contact_name: 'there', phone_e164: call.to_number });

// ── Inbound calls to the UK number ─────────────────────────────────────
function withinMyHours() {
  const h = getSetting('my_hours');
  return inWindow(new Date(), config.myTimezone, { days: [0, 1, 2, 3, 4, 5, 6], start: h.start, end: h.end });
}

async function handleInbound(req, res) {
  const p = req.body;
  const from = p.From;
  const lead = one('SELECT * FROM leads WHERE phone_e164 = ? ORDER BY id DESC LIMIT 1', from);
  const mode = getSetting('inbound_mode');
  const online = onlineUsers();
  const toBrowser = (mode === 'browser' || mode === 'browser_then_ai') && online.length && withinMyHours();

  const callId = insert('calls', {
    lead_id: lead?.id ?? null, mode: toBrowser ? 'human' : 'ai', direction: 'inbound',
    twilio_call_sid: p.CallSid, from_number: from, to_number: p.To, status: 'ringing',
    started_at: now(), created_at: now(),
  });
  emitCall(callId);
  const r = new VoiceResponse();

  if (toBrowser) {
    const dial = r.dial({
      timeout: 20, answerOnBridge: true,
      action: publicUrl(`/twilio/inbound-done?callId=${callId}`), method: 'POST',
      ...recordingAttrs(),
    });
    for (const uid of online) {
      const client = dial.client();
      client.identity(identityFor(uid));
      client.parameter({ name: 'inboundCallId', value: String(callId) });
      if (lead?.business) client.parameter({ name: 'business', value: lead.business.slice(0, 100) });
    }
    return twiml(res, r);
  }
  await fallbackInbound(r, getCall(callId), lead, mode);
  twiml(res, r);
}

async function fallbackInbound(r, call, lead, mode) {
  const health = mode === 'browser' || mode === 'voicemail' ? { ok: false } : await agentHealth();
  if (health.ok) {
    update('calls', call.id, { mode: 'ai', agent_snapshot_json: JSON.stringify(agentSnapshot()) });
    connectToAgent(r, { call, lead: lead || { id: '', phone_e164: call.from_number }, direction: 'inbound' });
    return;
  }
  update('calls', call.id, { outcome: 'missed' });
  emitCall(call.id);
  say(r, getSetting('voicemail_greeting'));
  r.record({
    maxLength: 120, playBeep: true, finishOnKey: '#',
    recordingStatusCallback: publicUrl(`/twilio/recording?callId=${call.id}`),
    recordingStatusCallbackEvent: 'completed',
  });
  r.hangup();
}

router.post('/inbound-done', async (req, res) => {
  const call = getCall(Number(req.query.callId));
  const r = new VoiceResponse();
  const status = req.body.DialCallStatus;
  if (!call || status === 'completed' || status === 'answered') {
    if (call) { update('calls', call.id, { status: 'completed', ended_at: call.ended_at || now() }); emitCall(call.id); }
    r.hangup();
    return twiml(res, r);
  }
  const lead = call.lead_id ? one('SELECT * FROM leads WHERE id = ?', call.lead_id) : null;
  const mode = getSetting('inbound_mode');
  await fallbackInbound(r, call, lead, mode === 'browser_then_ai' ? 'ai' : mode);
  twiml(res, r);
});

// Inbound call final status (configure as the number's status callback URL).
router.post('/inbound-status', (req, res) => {
  const call = one("SELECT * FROM calls WHERE twilio_call_sid = ? AND direction = 'inbound'", req.body.CallSid);
  if (call) applyTwilioStatus(call.id, req.body);
  res.sendStatus(204);
});

// Incoming SMS: store replies on the lead's timeline.
router.post('/sms', (req, res) => {
  const p = req.body;
  const lead = one('SELECT id FROM leads WHERE phone_e164 = ? ORDER BY id DESC LIMIT 1', p.From);
  insert('messages', {
    lead_id: lead?.id ?? null, direction: 'inbound', to_number: p.To, from_number: p.From,
    body: p.Body, twilio_sid: p.MessageSid, status: 'received', created_at: now(),
  });
  if (/^\s*(stop|unsubscribe|stopall|cancel|end|quit)\s*$/i.test(p.Body || '')) {
    addDnc(p.From, 'Replied STOP to SMS', 'sms');
  }
  res.type('text/xml').send('<Response/>');
});

export default router;
