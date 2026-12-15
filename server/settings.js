// Key/value settings stored as JSON in the `settings` table, with defaults.
import { all, one, run } from './db.js';
import { config } from './config.js';

// Raw prompt used only when Agent → Advanced → "Write my own instructions" is on.
// Placeholders such as {name} and {business} are filled from the contact.
export const DEFAULT_SYSTEM_PROMPT = `You are a friendly, concise AI assistant phoning {name} at {business} on behalf of our company.

- In your very first sentence, say you are an AI assistant.
- Short sentences. One question at a time. Stop talking if they talk.
- Never quote prices or promise anything that is not written here.
- If they ask not to be called again: apologise, use mark_do_not_call and end the call.
- If they want a person: use transfer_to_human.
- When the conversation is finished, say goodbye and use end_call.`;

export const DEFAULT_FIRST_MESSAGE = `Hi, is that {name}? I'm an AI assistant calling on behalf of our company. Have you got a minute?`;

export const DEFAULT_RULES = `- Always disclose you are an AI assistant at the start.
- Never quote prices.
- "Don't call me" = apologise, mark_do_not_call, end_call immediately.`;

/** Structured agent profile edited on the Agent page. Instructions are built from it. */
export const DEFAULT_AGENT_PROFILE = {
  businessName: '',
  humanName: '',
  description: '',
  objective: '',
  offer: '',
  opener: '',
  questions: '',
  faqs: [],
  mustNot: '',
  escalation: '',
  language: 'English',
};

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
  retention_days: 0, // 0 = keep recordings forever
  transcript_retention_days: 0, // 0 = keep transcripts and summaries forever
  transcribe_human: 'off', // off | deepgram

  sms_templates: [
    { id: 'preview', name: 'Follow-up link', body: 'Hi {name}, thanks for speaking with us. Here is the link we mentioned: {preview}' },
    { id: 'missed', name: 'Missed you', body: 'Hi {name}, we tried to call {business} earlier. When would suit you for a quick chat?' },
  ],
  default_sms_template: 'preview',
  script_templates: [
    {
      id: 'default', name: 'Simple opener',
      body: `Hi, is that {name}? It's [your name] from [your company].\n\nI'm calling because …\n\n→ If interested: confirm their email, send the follow-up.\n→ If busy: "When's a better time for two minutes?"\n→ If not interested: "No problem at all, thanks for your time."`,
    },
  ],
  default_script: 'default',

  agent_mode: '', // '' = use AI_AGENT_MODE from .env
  agent_profile: DEFAULT_AGENT_PROFILE,
  agent_prompt_mode: 'guided', // guided (built from agent_profile) | custom (raw prompt below)
  agent_system_prompt: DEFAULT_SYSTEM_PROMPT,
  agent_first_message: DEFAULT_FIRST_MESSAGE,
  agent_rules: DEFAULT_RULES,
  agent_voice: '',
  agent_model: '',
  agent_max_seconds: 120,
  voicemail_action: 'hangup', // hangup | leave_message
  voicemail_message: 'Hi, this is an AI assistant calling about {business}. We will try again another time. Thanks!',
  test_number: '',

  // App-wide AI calling controls
  ai_calls_stopped: false, // emergency stop: no new AI calls anywhere, including tests
  max_concurrent_ai_calls: 2, // across all campaigns together

  inbound_mode: 'browser_then_ai', // browser_then_ai | browser | ai | voicemail
  my_hours: { start: '09:00', end: '18:00' }, // in MY_TIMEZONE, for inbound routing to the browser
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
