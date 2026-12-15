// Demo mode (DEMO_MODE=true): synthetic data and a simulated phone network, so the app
// can be explored with no provider accounts. Nothing here talks to Twilio or any AI
// provider, and server/twilio.js never builds a real client while demo mode is on.
import { all, one, insert, now, tx } from './db.js';
import { getSetting, setSetting } from './settings.js';
import { normalisePhone } from './lib/phone.js';

const DEMO_NUMBER = { sid: 'PNdemo0000000000000000000000000001', phoneNumber: '+441134960000', friendlyName: 'Demo number (simulated)', voiceUrl: '', smsUrl: '', statusCallback: '', capabilities: { voice: true, sms: true } };

// Numbers from UK ranges Ofcom reserves for drama/fiction (0113/0117/0161 496 0xxx, 020 7946 0xxx).
const CONTACTS = [
  ['Brightside Plumbing', 'Alex Morgan', '0113 496 0101', 'Leeds', 'plumber', { consent: true }],
  ['Northfield Dental', 'Sam Patel', '0113 496 0102', 'York', 'dentist', { consent: true }],
  ['Copperleaf Bakery', 'Jo Rivera', '0117 496 0103', 'Bath', 'bakery', { consent: true }],
  ['Harbour View Lettings', 'Chris Lee', '0117 496 0104', 'Bristol', 'letting agent', { consent: true }],
  ['Oakline Joinery', 'Pat Kim', '0161 496 0105', 'Derby', 'joiner', {}],
  ['Meadow Lane Vets', 'Robin Shah', '0161 496 0106', 'Exeter', 'vet', { dnc: true }],
  ['Silverbirch Gardens', 'Taylor Green', '020 7946 0107', 'Norwich', 'gardener', { tps: 'registered', consent: true }],
  ['Riverside Physio', 'Jordan Ellis', '0161 496 0108', 'Manchester', 'physio', { consent: true }],
  ['Quayside Electrical', 'Casey Ward', '020 7946 0109', 'Hull', 'electrician', {}],
  ['Larkfield Cafe', 'Morgan Blake', 'not a number', 'Leicester', 'cafe', {}],
];

/** Fill an empty database with demo data. Safe to call on every start. */
export function seedDemo() {
  if (!getSetting('caller_id')) setSetting('caller_id', DEMO_NUMBER.phoneNumber);
  if (one('SELECT 1 FROM lists LIMIT 1')) return 'demo data already present';
  const ts = now();
  tx(() => {
    const listId = insert('lists', { name: 'Demo contacts (synthetic)', default_country: 'GB', paid_checks: 0, created_at: ts, archived: 0 });
    for (const [business, contact, phone, city, niche, o] of CONTACTS) {
      const p = normalisePhone(phone, 'GB');
      const leadId = insert('leads', {
        list_id: listId, business, contact_name: contact, phone_raw: phone, phone_e164: p.valid ? p.e164 : null,
        city, niche, number_status: p.valid ? 'valid' : 'invalid', line_type: p.lineType,
        tps_status: o.tps || 'clear', tps_checked_at: ts,
        call_mode: o.consent ? 'ai' : 'human', consent_ai_call: o.consent ? 1 : 0,
        consent_note: o.consent ? 'Demo data: synthetic consent record' : null, consent_at: o.consent ? ts : null,
        status: o.dnc ? 'dnc' : 'new', created_at: ts,
      });
      if (o.dnc) insert('dnc', { phone_e164: p.e164, reason: 'Demo: asked not to be called', added_at: ts, added_by: 'demo' });
      if (business === 'Brightside Plumbing') {
        const at = new Date(Date.now() - 26 * 3600_000).toISOString();
        insert('calls', {
          lead_id: leadId, mode: 'ai', direction: 'outbound', twilio_call_sid: 'CAdemo0000000000000000000000000001',
          from_number: '+441134960000', to_number: p.e164, status: 'completed', answered_by: 'human',
          started_at: at, answered_at: at, ended_at: at, finalized_at: at, result_at: at, duration_sec: 74,
          outcome: 'callback', outcome_source: 'ai', is_test: 0, created_at: at,
          transcript: 'Agent: Hi, is that Alex? I\'m an AI assistant calling for Demo Web Studio. Have you got a minute?\nLead: Not really, I\'m on a job. Can you try tomorrow afternoon?\nAgent: Of course. Is 2pm tomorrow okay?\nLead: Yeah, that works.\nAgent: Great, I\'ve noted 2pm tomorrow. Thanks, bye!',
          summary: 'Contact was busy and asked for a call-back tomorrow at 2pm.',
          ai_analysis_json: JSON.stringify({ outcome_raw: 'callback', interested: null, callback_time: null, do_not_call: false, cost_estimate: 0 }),
        });
      }
    }
  })();
  if (!getSetting('agent_profile')?.businessName) {
    setSetting('agent_profile', {
      ...getSetting('agent_profile'),
      businessName: 'Demo Web Studio',
      humanName: 'the studio owner',
      description: 'A small (fictional) studio that builds websites for local businesses.',
      objective: 'Find out if they would like a free website review, and offer to text a link.',
      offer: 'A free 15-minute website review. No prices are discussed on the call.',
      opener: 'We help local businesses with their websites. Have you got a minute?',
      questions: 'Do you have a website at the moment?\nWho looks after it?',
      faqs: [{ q: 'How did you get my number?', a: 'It was listed publicly for your business. I can remove it now if you prefer.' }],
      mustNot: 'Quote prices or discounts.\nCriticise their current website.',
      escalation: 'They ask about contracts or pricing.',
    });
  }
  tx(() => {
    const leads = all("SELECT * FROM leads WHERE phone_e164 IS NOT NULL AND consent_ai_call = 1 AND tps_status = 'clear'");
    const outcomes = ['interested', 'callback', 'no_answer', 'voicemail', 'not_interested', 'interested', 'meeting_requested', 'no_answer'];
    let i = 0;
    for (const [day, count] of [8, 14, 10, 18, 12, 21, 15].entries()) {
      for (let j = 0; j < count; j++) {
        const lead = leads[i++ % leads.length];
        const outcome = outcomes[i % outcomes.length];
        const at = new Date(Date.now() - ((6 - day) * 24 * 60 + (count - j) * 15) * 60000);
        const seconds = outcome === 'no_answer' ? 0 : outcome === 'voicemail' ? 9 : 35 + i * 71 % 140;
        const end = new Date(+at + seconds * 1000).toISOString();
        insert('calls', {
          lead_id: lead.id, mode: 'ai', direction: 'outbound', from_number: DEMO_NUMBER.phoneNumber,
          to_number: lead.phone_e164, status: seconds ? 'completed' : 'no-answer',
          answered_by: !seconds ? null : outcome === 'voicemail' ? 'machine_start' : 'human',
          created_at: at.toISOString(), started_at: at.toISOString(), answered_at: seconds ? at.toISOString() : null,
          ended_at: end, finalized_at: end, result_at: end, duration_sec: seconds,
          outcome, outcome_source: !seconds || outcome === 'voicemail' ? 'system' : 'ai',
          summary: 'Simulated call history for the demo. No real contact was called.',
        });
      }
    }
  })();
  return 'demo data created (synthetic contacts and sample call history)';
}

// ── Simulated phone network ────────────────────────────────────────────
// Implements the parts of the Twilio client the app uses. Calls play out on timers
// and are fed through the same status/result handlers as real webhooks.
let seq = 0;
const sid = (p) => `${p}demo${Date.now().toString(16)}${(++seq).toString(16).padStart(4, '0')}`.padEnd(34, '0').slice(0, 34);
const later = (ms, fn) => setTimeout(() => fn().catch((e) => console.warn(`[demo] ${e.message}`)), ms).unref();

function simulateCall(callId, callSid) {
  const status = async (CallStatus, extra = {}) => {
    const { applyTwilioStatus } = await import('./calls.js');
    applyTwilioStatus(callId, { CallSid: callSid, CallStatus, ...extra });
  };
  later(800, () => status('ringing'));
  later(2000, async () => {
    const { update, getCallRow } = await helpers();
    update('calls', callId, { answered_by: 'human' });
    await status('in-progress');
    const { broadcast } = await import('./events.js');
    const lines = [
      ['agent', 'Hi, I\'m an AI assistant calling for a demo. This is a simulated call.'],
      ['lead', 'Oh, okay. What is it about?'],
      ['agent', 'Just showing how a call appears in the app. Would a follow-up text be useful?'],
      ['lead', 'Sure, send me something.'],
    ];
    lines.forEach(([speaker, text], i) => later(700 * (i + 1), async () => {
      const call = getCallRow(callId);
      update('calls', callId, { transcript: [call.transcript, `${speaker === 'agent' ? 'Agent' : 'Lead'}: ${text}`].filter(Boolean).join('\n') });
      broadcast('agent_event', { callId, type: 'transcript_final', speaker, text, at: new Date().toISOString() });
    }));
  });
  later(6000, async () => {
    await status('completed', { CallDuration: '4' });
    const { applyAgentResult } = await import('./calls.js');
    applyAgentResult({
      callId, outcome: 'interested', interested: true, summary: 'Simulated demo call: the contact asked for a follow-up text.',
      transcript: [
        { role: 'assistant', text: 'Hi, I\'m an AI assistant calling for a demo. This is a simulated call.' },
        { role: 'user', text: 'Oh, okay. What is it about?' },
        { role: 'assistant', text: 'Just showing how a call appears in the app. Would a follow-up text be useful?' },
        { role: 'user', text: 'Sure, send me something.' },
      ],
      cost_estimate: 0,
    });
  });
}

async function helpers() {
  const db = await import('./db.js');
  return { update: db.update, getCallRow: (id) => db.one('SELECT * FROM calls WHERE id = ?', id) };
}

const callUrlId = (url) => Number(new URL(url).searchParams.get('callId'));

export const demoTwilio = {
  calls: Object.assign(
    (callSid) => ({
      update: async () => ({ sid: callSid, status: 'completed' }),
      fetch: async () => ({ sid: callSid, status: 'completed', duration: '4' }),
    }),
    {
      create: async (opts) => {
        const callSid = sid('CA');
        simulateCall(callUrlId(opts.url), callSid);
        return { sid: callSid, status: 'queued' };
      },
      list: async () => [],
    },
  ),
  messages: { create: async () => ({ sid: sid('SM'), status: 'simulated' }) },
  lookups: { v2: { phoneNumbers: (n) => ({ fetch: async () => ({ valid: normalisePhone(n).valid, nationalFormat: n, countryCode: 'GB', validationErrors: [] }) }) } },
  recordings: () => ({ remove: async () => {} }),
  api: { v2010: { accounts: () => ({ fetch: async () => ({ friendlyName: 'Demo account (simulated)', status: 'active' }) }) } },
  incomingPhoneNumbers: Object.assign(
    () => ({ fetch: async () => DEMO_NUMBER, update: async () => DEMO_NUMBER }),
    { list: async () => [DEMO_NUMBER] },
  ),
};

