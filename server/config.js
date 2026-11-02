import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';

const env = process.env;

const dataDir = path.resolve(env.DATA_DIR || './data');
fs.mkdirSync(path.join(dataDir, 'recordings'), { recursive: true });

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
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    apiKeySid: env.TWILIO_API_KEY_SID || '',
    apiKeySecret: env.TWILIO_API_KEY_SECRET || '',
    twimlAppSid: env.TWILIO_TWIML_APP_SID || '',
    callerId: env.TWILIO_CALLER_ID || '',
    validateSignature: env.TWILIO_VALIDATE_SIGNATURE !== 'false',
  },

  agent: {
    mode: env.AI_AGENT_MODE || 'stream',
    wsUrl: env.AI_AGENT_WS_URL || '',
    sipUri: env.AI_AGENT_SIP_URI || '',
    healthUrl: env.AI_AGENT_HEALTH_URL || '',
    sharedSecret: env.AI_AGENT_SHARED_SECRET || '',
  },

  tps: {
    provider: env.TPS_PROVIDER || 'stub',
    apiKey: env.TPS_API_KEY || '',
  },

  transcribeApiKey: env.TRANSCRIBE_API_KEY || '',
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
