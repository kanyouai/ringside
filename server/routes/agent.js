// API used by YOUR AI agent. Every request is HMAC-signed — see AGENT_API.md.
import express from 'express';
import { update } from '../db.js';
import { getSetting } from '../settings.js';
import { verifyAgent } from '../agentLink.js';
import { agentConfig } from '../secrets.js';
import { broadcast } from '../events.js';
import {
  getCall, leadForCall, applyAgentResult, sendSms, transferToHuman, hangupCall, fillTemplate,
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

router.get('/lead/:callId', (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  const lead = leadForCall(call) || (call.is_test
    ? { business: 'Test Business', contact_name: 'Ibrahem', reviews: 42, preview_url: 'https://example.com', city: 'Manchester', niche: 'plumber' }
    : { phone_e164: call.direction === 'inbound' ? call.from_number : call.to_number });
  const prompt = [getSetting('agent_system_prompt'), '', 'Rules:', getSetting('agent_rules')].join('\n');
  res.json({
    call: {
      id: call.id, direction: call.direction, answeredBy: call.answered_by, isTest: Boolean(call.is_test),
      from: call.from_number, to: call.to_number, twilioCallSid: call.twilio_call_sid,
    },
    lead: {
      id: lead.id ?? null, business: lead.business ?? null, contactName: lead.contact_name ?? null,
      phone: lead.phone_e164 ?? null, email: lead.email ?? null, website: lead.website ?? null,
      previewUrl: lead.preview_url ?? null, city: lead.city ?? null, niche: lead.niche ?? null,
      rating: lead.rating ?? null, reviews: lead.reviews ?? null, notes: lead.notes ?? null,
      attempts: lead.attempts ?? 0,
    },
    settings: {
      systemPrompt: fillAll(prompt, lead),
      firstMessage: fillAll(getSetting('agent_first_message'), lead),
      rules: getSetting('agent_rules'),
      voice: getSetting('agent_voice') || null,
      model: getSetting('agent_model') || null,
      maxCallSeconds: Number(getSetting('agent_max_seconds')) || 120,
      voicemailAction: getSetting('voicemail_action'),
      voicemailMessage: fillAll(getSetting('voicemail_message'), lead),
      timezone: process.env.DEFAULT_TIMEZONE || 'Europe/London',
    },
  });
});

// Provider keys and models saved in Settings → API keys (LLM, speech-to-text, voice).
router.get('/config', (req, res) => res.json(agentConfig()));

const EVENT_TYPES =['transcript_partial', 'transcript_final', 'tool_call', 'hangup_requested', 'status', 'latency'];

router.post('/event', (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  const { type, text, speaker, data } = req.body;
  if (!EVENT_TYPES.includes(type)) return res.status(400).json({ error: `type must be one of ${EVENT_TYPES.join(', ')}` });
  if (req.body.sessionId && !call.ai_agent_session_id) update('calls', call.id, { ai_agent_session_id: String(req.body.sessionId).slice(0, 100) });
  if (type === 'transcript_final' && text) {
    const who = speaker === 'agent' ? 'Agent' : 'Lead';
    update('calls', call.id, { transcript: [call.transcript, `${who}: ${text}`].filter(Boolean).join('\n') });
  }
  broadcast('agent_event', { callId: call.id, type, text: text ?? null, speaker: speaker ?? null, data: data ?? null, at: new Date().toISOString() });
  res.json({ ok: true });
});

router.post('/result', (req, res) => {
  const out = applyAgentResult(req.body || {});
  if (out.error) return res.status(out.status || 400).json(out);
  res.json(out);
});

router.post('/actions/send-sms', async (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  if (!call.lead_id) return res.status(409).json({ error: 'This call has no lead to text' });
  try {
    const sms = await sendSms(call.lead_id, { body: req.body.body, templateId: req.body.templateId, callId: call.id, sentBy: 'ai-agent' });
    broadcast('agent_event', { callId: call.id, type: 'tool_call', text: 'Sent preview SMS', at: new Date().toISOString() });
    res.json({ ok: true, ...sms });
  } catch (e) {
    res.status(e.permanent ? 409 : 502).json({ error: e.message });
  }
});

router.post('/actions/transfer', async (req, res) => {
  const call = callOr404(req, res);
  if (!call) return;
  try {
    const out = await transferToHuman(call.id);
    if (out.error) return res.status(out.status || 409).json(out);
    broadcast('agent_event', { callId: call.id, type: 'tool_call', text: out.transferred ? 'Transferring to you…' : `Nobody online — call-back booked`, at: new Date().toISOString() });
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
