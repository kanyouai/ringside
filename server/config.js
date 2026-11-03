import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';

const env = process.env;

const dataDir = path.resolve(env.DATA_DIR || './data');
fs.mkdirSync(path.join(dataDir, 'recordings'), { recursive: true });

// Integration keys can be edited in the app (server/secrets.js registers itself here).
// Until then — and for anything not saved in the app — values come from .env.
let resolve = (key) => env[key] || '';
export function setSecretResolver(fn) { resolve = fn; }
const secret = (key, fallback = '') => resolve(key) || fallback;

export const config = {
  port: Number(env.PORT || 3000),
  appUrl: (env.APP_URL || 'http://localhost:3000').replace(/\/$/, ''),
  isProd: env.NODE_ENV === 'production',
  dataDir,
  dbPath: path.join(dataDir, 'dialer.db'),
  recordingsDir: path.join(dataDir, 'recordings'),

  adminEmail: env.ADMIN_EMAIL || '',
  adminPassword: env.ADMIN_PASSWORD || '',
  sessionSecret: env.SESSION_SECRET || '',

  twilio: {
    get accountSid() { return secret('TWILIO_ACCOUNT_SID'); },
    get authToken() { return secret('TWILIO_AUTH_TOKEN'); },
    get apiKeySid() { return secret('TWILIO_API_KEY_SID'); },
    get apiKeySecret() { return secret('TWILIO_API_KEY_SECRET'); },
    get twimlAppSid() { return secret('TWILIO_TWIML_APP_SID'); },
    get callerId() { return secret('TWILIO_CALLER_ID'); },
    validateSignature: env.TWILIO_VALIDATE_SIGNATURE !== 'false',
  },

  agent: {
    get mode() { return secret('AI_AGENT_MODE', 'stream'); },
    get wsUrl() { return secret('AI_AGENT_WS_URL'); },
    get sipUri() { return secret('AI_AGENT_SIP_URI'); },
    get healthUrl() { return secret('AI_AGENT_HEALTH_URL'); },
    sharedSecret: env.AI_AGENT_SHARED_SECRET || '',
  },

  tps: {
    provider: env.TPS_PROVIDER || 'stub',
    get apiKey() { return secret('TPS_API_KEY'); },
  },

  get transcribeApiKey() { return secret('TRANSCRIBE_API_KEY'); },
  defaultTimezone: env.DEFAULT_TIMEZONE || 'Europe/London',
  myTimezone: env.MY_TIMEZONE || 'Asia/Kuala_Lumpur',
};

export function twilioConfigured() {
  const t = config.twilio;
  return Boolean(t.accountSid && t.authToken);
}

export function voiceConfigured() {
  const t = config.twilio;
  return Boolean(twilioConfigured() && t.apiKeySid && t.apiKeySecret && t.twimlAppSid && t.callerId);
}
