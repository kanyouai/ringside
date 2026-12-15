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
  // Demo mode: synthetic data and a simulated phone network. It can never reach Twilio.
  demoMode: env.DEMO_MODE === 'true',
  localDemo: env.DEMO_MODE === 'true' && env.KANYOU_LOCAL_DEMO === '1' && env.NODE_ENV === 'development',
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

const PLACEHOLDER = /generate-with|change-me|^x+$|example/i;

/**
 * Check the .env values the server needs before it starts any job.
 * Returns { errors, warnings } as plain sentences. Errors stop a production start.
 */
export function validateConfig(e = env) {
  const errors = [];
  const warnings = [];
  const prod = e.NODE_ENV === 'production';
  const demo = e.DEMO_MODE === 'true';
  const appUrl = (e.APP_URL || '').replace(/\/$/, '');
  const weak = (v) => !v || v.length < 32 || PLACEHOLDER.test(v);

  if (weak(e.SESSION_SECRET)) {
    (prod ? errors : warnings).push('SESSION_SECRET must be a random value of at least 32 characters. Run `npm run setup` or `openssl rand -hex 32`.');
  }
  if (!demo && weak(e.AI_AGENT_SHARED_SECRET)) {
    (prod ? errors : warnings).push('AI_AGENT_SHARED_SECRET must be a random value of at least 32 characters, the same for the app and the agent.');
  }
  if (!appUrl && prod && !demo) errors.push('Set APP_URL to the public HTTPS address of the app.');
  else if (!appUrl) warnings.push('APP_URL is not set; using http://localhost:3000.');
  else if (!/^https?:\/\/[^/\s]+$/.test(appUrl)) errors.push(`APP_URL "${appUrl}" must look like https://dialer.example.com (no path).`);
  else if (prod && !demo && !appUrl.startsWith('https://')) errors.push('APP_URL must start with https:// in production. Twilio webhooks and the browser microphone need HTTPS.');
  if (prod && !demo && e.TWILIO_VALIDATE_SIGNATURE === 'false') {
    errors.push('TWILIO_VALIDATE_SIGNATURE=false is not allowed in production: anyone could forge Twilio webhooks.');
  }
  if (e.ADMIN_PASSWORD && (e.ADMIN_PASSWORD.length < 10 || PLACEHOLDER.test(e.ADMIN_PASSWORD))) {
    errors.push('ADMIN_PASSWORD is a placeholder or shorter than 10 characters. Remove it to create the admin in the browser instead.');
  }
  if (e.DEFAULT_TIMEZONE) {
    try { new Intl.DateTimeFormat('en', { timeZone: e.DEFAULT_TIMEZONE }); } catch { errors.push(`DEFAULT_TIMEZONE "${e.DEFAULT_TIMEZONE}" is not a valid IANA time zone.`); }
  }
  return { errors, warnings };
}

export function twilioConfigured() {
  if (config.demoMode) return true; // the simulated network in server/demo.js
  const t = config.twilio;
  return Boolean(t.accountSid && t.authToken);
}

export function voiceConfigured() {
  if (config.demoMode) return false; // browser calling needs a real Twilio account
  const t = config.twilio;
  return Boolean(twilioConfigured() && t.apiKeySid && t.apiKeySecret && t.twimlAppSid && t.callerId);
}
