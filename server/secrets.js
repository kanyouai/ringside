// API keys and integration settings, editable in the app (Settings → API keys).
// Values are encrypted at rest with AES-256-GCM (key derived from SESSION_SECRET).
// Anything not saved in the app falls back to the same name in .env.
import crypto from 'node:crypto';
import { one, all, run, now } from './db.js';
import { setSecretResolver } from './config.js';

export const SECRET_FIELDS = [
  { key: 'TWILIO_ACCOUNT_SID', group: 'twilio', label: 'Account SID', hint: 'AC… — Twilio Console home page' },
  { key: 'TWILIO_AUTH_TOKEN', group: 'twilio', label: 'Auth token', secret: true },
  { key: 'TWILIO_API_KEY_SID', group: 'twilio', label: 'API key SID', hint: 'SK… — for browser calls' },
  { key: 'TWILIO_API_KEY_SECRET', group: 'twilio', label: 'API key secret', secret: true },
  { key: 'TWILIO_TWIML_APP_SID', group: 'twilio', label: 'TwiML App SID', hint: 'AP… — Voice URL must be APP_URL/twilio/voice' },
  { key: 'TWILIO_CALLER_ID', group: 'twilio', label: 'Your Twilio number (caller ID)', hint: '+44…, +1… (or choose it under Set up)' },

  { key: 'AI_AGENT_MODE', group: 'agent', label: 'Connection mode', options: ['stream', 'sip'] },
  { key: 'AI_AGENT_WS_URL', group: 'agent', label: 'Agent WebSocket URL', hint: 'wss://agent.yourdomain/twilio-stream' },
  { key: 'AI_AGENT_SIP_URI', group: 'agent', label: 'Agent SIP URI', hint: 'only for SIP mode' },
  { key: 'AI_AGENT_HEALTH_URL', group: 'agent', label: 'Agent health URL', hint: 'checked before every AI call' },

  { key: 'LLM_API_KEY', group: 'llm', label: 'OpenRouter API key', secret: true, hint: 'openrouter.ai → Keys' },
  { key: 'LLM_MODEL', group: 'llm', label: 'Main model', hint: 'openai/gpt-6-luna' },
  { key: 'LLM_FALLBACK_MODELS', group: 'llm', label: 'Fallback models', hint: 'anthropic/claude-haiku-5.5 (comma-separated)' },
  { key: 'LLM_BASE_URL', group: 'llm', label: 'API base URL', hint: 'https://openrouter.ai/api/v1' },
  { key: 'LLM_REASONING_EFFORT', group: 'llm', label: 'Reasoning', options: ['none', 'low', 'medium', 'off'] },

  { key: 'STT_PROVIDER', group: 'stt', label: 'Provider', options: ['deepgram', 'whisper'] },
  { key: 'STT_API_KEY', group: 'stt', label: 'Deepgram API key', secret: true },
  { key: 'STT_MODEL', group: 'stt', label: 'Model', hint: 'nova-3' },
  { key: 'WHISPER_URL', group: 'stt', label: 'Whisper server URL', hint: 'only for self-hosted Whisper, e.g. http://whisper:8000/v1' },

  { key: 'TTS_PROVIDER', group: 'tts', label: 'Provider', options: ['elevenlabs', 'cartesia', 'piper', 'kokoro'] },
  { key: 'TTS_API_KEY', group: 'tts', label: 'Voice API key', secret: true, hint: 'ElevenLabs or Cartesia' },
  { key: 'TTS_VOICE_ID', group: 'tts', label: 'Voice ID', hint: 'a British voice from your voice library' },
  { key: 'TTS_MODEL', group: 'tts', label: 'Voice model', hint: 'eleven_flash_v2_5 / sonic-2 (optional)' },
  { key: 'TTS_URL', group: 'tts', label: 'Self-hosted TTS URL', hint: 'Piper or Kokoro only' },

  { key: 'TRANSCRIBE_API_KEY', group: 'other', label: 'Deepgram key for transcribing your calls', secret: true, hint: 'optional' },
  { key: 'TPS_API_KEY', group: 'other', label: 'TPS screening API key', secret: true, hint: 'for a future TPS provider' },
];

const FIELD = new Map(SECRET_FIELDS.map((f) => [f.key, f]));
/** Keys the voice agent needs; served to it over the signed agent API. */
export const AGENT_KEYS = SECRET_FIELDS.filter((f) => ['llm', 'stt', 'tts'].includes(f.group)).map((f) => f.key);

const encKey = () => crypto.createHash('sha256').update(`${process.env.SESSION_SECRET || 'dev-only-insecure-secret'}:kanyou-secrets:v1`).digest();

export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

export function decrypt(blob) {
  try {
    const [iv, tag, data] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  } catch {
    return null; // SESSION_SECRET changed — the value has to be entered again
  }
}

function stored(key) {
  const row = one('SELECT value_enc FROM secrets WHERE key = ?', key);
  return row ? decrypt(row.value_enc) : null;
}

/** The value saved in the app only (not .env), or null. */
export const storedSecret = (key) => stored(key);

/** App value if saved, otherwise .env, otherwise ''. */
export function getSecret(key) {
  return stored(key) ?? process.env[key] ?? '';
}

/** Save { KEY: value }. Empty string or null removes the app value (falls back to .env). */
export function setSecrets(values, by) {
  const changed = [];
  for (const [key, value] of Object.entries(values || {})) {
    const f = FIELD.get(key);
    if (!f) throw Object.assign(new Error(`Unknown key ${key}`), { status: 400 });
    if (value === undefined) continue;
    const v = value === null ? '' : String(value).trim();
    if (f.options && v && !f.options.includes(v)) throw Object.assign(new Error(`${f.label} must be one of: ${f.options.join(', ')}`), { status: 400 });
    if (v) run('INSERT INTO secrets (key, value_enc, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_enc = excluded.value_enc, updated_at = excluded.updated_at, updated_by = excluded.updated_by', key, encrypt(v), now(), by || null);
    else run('DELETE FROM secrets WHERE key = ?', key);
    changed.push(key);
  }
  return changed;
}

const mask = (v) => (v.length <= 4 ? '••••' : `••••${v.slice(-4)}`);

/** Safe view for the browser: secrets are masked, never returned in full. */
export function secretsForUi() {
  const rows = new Map(all('SELECT key, updated_at, updated_by FROM secrets').map((r) => [r.key, r]));
  return SECRET_FIELDS.map((f) => {
    const app = stored(f.key);
    const env = process.env[f.key] || '';
    const value = app ?? env;
    return {
      ...f,
      source: app !== null ? 'app' : env ? 'env' : 'none',
      value: f.secret ? '' : value,
      masked: f.secret && value ? mask(value) : '',
      set: Boolean(value),
      updatedAt: rows.get(f.key)?.updated_at || null,
      broken: rows.has(f.key) && app === null,
    };
  });
}

/** Values the agent needs (only non-empty ones, so its own .env still applies otherwise). */
export function agentConfig() {
  const out = {};
  for (const k of AGENT_KEYS) { const v = getSecret(k); if (v) out[k] = v; }
  return out;
}

setSecretResolver(getSecret);
