// Key/value settings stored as JSON in the `settings` table, with defaults.
import { all, one, run } from './db.js';
import { config } from './config.js';

export const DEFAULT_SYSTEM_PROMPT = `You are "Kanyou AI follow-up caller", a friendly, concise AI assistant phoning on behalf of Ibrahem from Kanyou AI.

Who you are calling: {contactName} at {business} ({niche} in {city}). They have {reviews} Google reviews.
Why: Ibrahem built a free preview website for {business}: {previewUrl}

How to behave:
- In your very first sentence, say you are an AI assistant calling for Ibrahem from Kanyou AI.
- Sound natural and warm. Short sentences. One question at a time. Never talk over the person.
- Goal: offer to text them the preview link, and offer to book a short call with Ibrahem.
- Keep the whole call under 2 minutes.
- Never quote prices, discounts or packages. If asked, say Ibrahem will go through that on the call.
- If they are busy, offer to call back and ask for a good time.
- If they ask not to be called again, apologise, confirm they will not be called again, use the mark_do_not_call tool and end the call immediately.
- If they want to speak to a person now, use the transfer_to_human tool.
- When the conversation is finished, say a short goodbye and use the end_call tool.`;

export const DEFAULT_FIRST_MESSAGE = `Hi, is that {contactName}? I'm an AI assistant calling for Ibrahem from Kanyou AI. He made a free preview website for {business} and asked me to check if you'd like the link. Have you got thirty seconds?`;

export const DEFAULT_RULES = `- Always disclose you are an AI assistant at the start.
- Under 2 minutes per call.
- Never quote prices.
- Offer to text the preview link (send_preview_sms tool).
- Offer to book a call with Ibrahem (book_meeting tool).
- "Don't call me" = apologise, mark_do_not_call, end_call immediately.`;

export const DEFAULTS = {
  caller_id: '',
  default_country: 'GB',
  calling_window: { days: [1, 2, 3, 4, 5, 6], start: '09:00', end: '20:00' },
  tps_block: true,
  tps_max_age_days: 28,
  power_dialer_delay: 3,

  recording_notice: 'reminder', // off | play | reminder
  recording_notice_text: 'This call may be recorded for training and quality purposes.',
  delete_from_twilio: false,
  retention_days: 0, // 0 = keep forever
  transcribe_human: 'off', // off | deepgram

  sms_templates: [
    { id: 'preview', name: 'Preview link', body: 'Hi {name}, it\'s Ibrahem from Kanyou AI. Here\'s the free preview site I made for {business}: {preview}. Happy to walk you through it.' },
    { id: 'missed', name: 'Missed you', body: 'Hi {name}, Ibrahem from Kanyou AI here. Tried to call about a free website preview for {business}. When suits you for a quick chat?' },
  ],
  default_sms_template: 'preview',
  script_templates: [
    {
      id: 'default', name: 'Preview website opener',
      body: `Hi, is that {name}? It's Ibrahem from Kanyou AI.\n\nI was looking at {business} on Google — {reviews} reviews, that's brilliant. I noticed you don't have a proper website, so I actually built you a free preview.\n\nCan I text you the link so you can have a look?\n\n→ If yes: confirm mobile / email, send preview.\n→ If busy: "When's a better time for two minutes?"\n→ If not interested: "No problem at all, thanks for your time."`,
    },
  ],
  default_script: 'default',

  agent_mode: '', // '' = use AI_AGENT_MODE from .env
  agent_system_prompt: DEFAULT_SYSTEM_PROMPT,
  agent_first_message: DEFAULT_FIRST_MESSAGE,
  agent_rules: DEFAULT_RULES,
  agent_voice: '',
  agent_model: '',
  agent_max_seconds: 120,
  voicemail_action: 'hangup', // hangup | leave_message
  voicemail_message: 'Hi, this is an AI assistant calling for Ibrahem from Kanyou AI about a free website preview for {business}. We\'ll text you the link. Thanks!',
  test_number: '',

  inbound_mode: 'browser_then_ai', // browser_then_ai | browser | ai | voicemail
  my_hours: { start: '09:00', end: '23:30' }, // in MY_TIMEZONE, for inbound routing to the browser
  voicemail_greeting: 'Sorry we missed your call. Please leave a message after the tone.',

  twilio_rate_per_min: 0.05,
  lookup_lti_cost: 0.008,
  lookup_line_status_cost: 0.006,
  currency: 'USD',
};

export function getSetting(key) {
  const row = one('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return structuredClone(DEFAULTS[key]);
  try { return JSON.parse(row.value); } catch { return row.value; }
}

export function getAllSettings() {
  const out = structuredClone(DEFAULTS);
  for (const r of all('SELECT key, value FROM settings')) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
  }
  return out;
}

export function setSetting(key, value) {
  if (!(key in DEFAULTS)) throw new Error(`Unknown setting: ${key}`);
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}

export function callerId() {
  return getSetting('caller_id') || config.twilio.callerId;
}

export function agentMode() {
  return getSetting('agent_mode') || config.agent.mode;
}
