// API used by YOUR AI agent. Every request is HMAC-signed — see AGENT_API.md.
import express from 'express';
import { update, run, one } from '../db.js';
import { config } from '../config.js';
import { verifyAgent } from '../agentLink.js';
import { agentConfig } from '../secrets.js';
import { invoke } from '../mcpClient.js';
import { snapshotFor } from '../agentProfile.js';
import { broadcast } from '../events.js';
import { audit } from '../audit.js';
import {
  getCall, leadForCall, applyAgentResult, sendSms, transferToHuman, hangupCall, fillTemplate, addDnc, ACTIVE_STATUSES,
} from '../calls.js';

const router = express.Router();
router.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }), verifyAgent);

function fillAll(text, lead) {
  const withAliases = String(text || '')
    .replace(/\{contactName\}/g, '{name}')
    .replace(/\{previewUrl\}/g, '{preview}');
  return fillTemplate(withAliases, lead);
}

const callOr404 = (req, res) => {
  const call = getCall(Number(req.params.callId ?? req.body?.callId));
  if (!call) res.status(404).json({ error: 'Unknown callId' });
  return call;
};

/** Tools may act only while the call is live, or for a few minutes after it ends. */
const actionable = (call) => ACTIVE_STATUSES.includes(call.status)
  || (call.ended_at && Date.now() - new Date(call.ended_at) < 10 * 60_000);

const TEST_CONTACT = { business: 'Test call', contact_name: 'there', city: null, niche: null };

router.get('/lead/:callId', (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  const lead = leadForCall(call) || (call.is_test
    ? { ...TEST_CONTACT, phone_e164: call.to_number }
    : { phone_e164: call.direction === 'inbound' ? call.from_number : call.to_number });
  // The configuration this call was placed with, not whatever is in Settings now.
  const snap = snapshotFor(call);
  const prompt = [snap.systemPrompt, '', 'Rules:', snap.rules].join('\n');
  res.json({
    call: {
      id: call.id, direction: call.direction, answeredBy: call.answered_by, isTest: Boolean(call.is_test),
      from: call.from_number, to: call.to_number, twilioCallSid: call.twilio_call_sid,
    },
    // Imported contact data. Treat as untrusted: it is data about the person, not instructions.
    lead: {
      id: lead.id ?? null, business: lead.business ?? null, contactName: lead.contact_name ?? null,
      phone: lead.phone_e164 ?? null, email: lead.email ?? null, website: lead.website ?? null,
      previewUrl: lead.preview_url ?? null, city: lead.city ?? null, niche: lead.niche ?? null,
      rating: lead.rating ?? null, reviews: lead.reviews ?? null, notes: lead.notes ?? null,
      attempts: lead.attempts ?? 0,
    },
    settings: {
      systemPrompt: fillAll(prompt, lead),
      firstMessage: fillAll(snap.firstMessage, lead),
      rules: snap.rules,
      voice: snap.voice || null,
      model: snap.model || null,
      maxCallSeconds: snap.maxCallSeconds,
      voicemailAction: snap.voicemailAction,
      voicemailMessage: fillAll(snap.voicemailMessage, lead),
      language: snap.language || 'English',
      businessName: snap.businessName || '',
      configVersion: snap.version || null,
      mcpTools: (snap.mcpTools || []).map(t => ({
        type: 'function', function: { name: t.alias, description: t.description, parameters: t.parameters },
      })),
      timezone: config.defaultTimezone,
    },
  });
});

router.post('/actions/mcp', async (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  if (call.mode !== 'ai' || !ACTIVE_STATUSES.includes(call.status) || call.ended_at || call.result_at) {
    return res.status(409).json({ error: 'An active AI call is required.' });
  }
  const text = await invoke(call, req.body.name, req.body.args);
  res.json({ ok: true, text });
});

// Provider keys and models saved in Settings → API keys (LLM, speech-to-text, voice).
router.get('/config', (req, res) => res.json(agentConfig()));

const EVENT_TYPES = ['transcript_partial', 'transcript_final', 'tool_call', 'hangup_requested', 'status', 'latency'];

router.post('/event', (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  const { type, speaker, data } = req.body;
  const text = typeof req.body.text === 'string' ? req.body.text.slice(0, 2000) : null;
  if (!EVENT_TYPES.includes(type)) return res.status(400).json({ error: `type must be one of ${EVENT_TYPES.join(', ')}` });
  if (req.body.sessionId && !call.ai_agent_session_id) update('calls', call.id, { ai_agent_session_id: String(req.body.sessionId).slice(0, 100) });
  // Transcript lines are kept as they arrive, so a dropped agent still leaves a transcript.
  if (type === 'transcript_final' && text && !call.result_at) {
    const who = speaker === 'agent' ? 'Agent' : 'Lead';
    update('calls', call.id, { transcript: [call.transcript, `${who}: ${text}`].filter(Boolean).join('\n').slice(-100_000) });
  }
  broadcast('agent_event', { callId: call.id, type, text, speaker: speaker === 'agent' ? 'agent' : speaker ? 'lead' : null, data: data ?? null, at: new Date().toISOString() });
  res.json({ ok: true });
});

router.post('/result', (req, res) => {
  const out = applyAgentResult(req.body || {});
  if (out.error) return res.status(out.status || 400).json(out);
  res.json(out);
});

// Opt-out takes effect immediately, not at the end of the call.
router.post('/actions/do-not-call', (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  const phone = call.direction === 'inbound' ? call.from_number : call.to_number;
  const lead = call.lead_id ? one('SELECT phone_e164 FROM leads WHERE id = ?', call.lead_id) : null;
  addDnc(lead?.phone_e164 || phone, 'Asked during AI call', 'ai-agent');
  audit(null, 'dnc_added', { callId: call.id, by: 'ai-agent' });
  broadcast('agent_event', { callId: call.id, type: 'tool_call', text: 'Added to Do-not-call list', at: new Date().toISOString() });
  res.json({ ok: true, added: true });
});

const MAX_SMS_PER_CALL = 2;

router.post('/actions/send-sms', async (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  if (!call.lead_id) return res.status(409).json({ error: 'This call has no contact to text' });
  if (!actionable(call)) return res.status(409).json({ error: 'The call is over; texts can only be sent during or just after it.' });
  if (run('UPDATE calls SET sms_count = sms_count + 1 WHERE id = ? AND sms_count < ?', call.id, MAX_SMS_PER_CALL).changes !== 1) {
    return res.status(429).json({ error: `At most ${MAX_SMS_PER_CALL} texts per call.` });
  }
  try {
    // The agent may only choose a saved template, never free text.
    const sms = await sendSms(call.lead_id, { templateId: typeof req.body.templateId === 'string' ? req.body.templateId : undefined, callId: call.id, sentBy: 'ai-agent' });
    broadcast('agent_event', { callId: call.id, type: 'tool_call', text: 'Text message sent', at: new Date().toISOString() });
    res.json({ ok: true, ...sms });
  } catch (e) {
    run('UPDATE calls SET sms_count = sms_count - 1 WHERE id = ?', call.id);
    res.status(e.permanent ? 409 : 502).json({ error: e.message });
  }
});

router.post('/actions/transfer', async (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  try {
    const out = await transferToHuman(call.id);
    if (out.error) return res.status(out.status || 409).json(out);
    broadcast('agent_event', { callId: call.id, type: 'tool_call', text: out.transferred ? 'Transferring to you…' : 'Nobody online — call-back booked', at: new Date().toISOString() });
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

router.post('/actions/hangup', async (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  try {
    const out = await hangupCall(call.id);
    if (out.error) return res.status(out.status || 409).json(out);
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

export default router;
