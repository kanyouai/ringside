#!/usr/bin/env node
// By default this is a fresh, loopback-only demo. --saved restores the original
// account-based flow for users with existing data/demo workspaces.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const saved = process.argv.includes('--saved');
const port = Number(process.env.PORT || 3000);
const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../data/demo');
const secretFile = path.join(dataDir, '.session-secret');
const secret = () => crypto.randomBytes(32).toString('hex');
if (saved) {
  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, secret(), { mode: 0o600 });
}
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: os.devNull,
  DEMO_MODE: 'true', KANYOU_LOCAL_DEMO: saved ? '0' : '1',
  NODE_ENV: 'development', DATA_DIR: dataDir, PORT: String(port),
  APP_URL: saved ? process.env.DEMO_APP_URL || 'http://localhost:' + port : 'http://127.0.0.1:' + port,
  SESSION_SECRET: saved ? fs.readFileSync(secretFile, 'utf8').trim() : secret(),
  AI_AGENT_SHARED_SECRET: secret(), TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '',
  ADMIN_EMAIL: saved ? '' : 'demo@ringside.local', ADMIN_PASSWORD: saved ? '' : secret(),
});
console.log('[demo] Simulated calls only. ' + (saved ? 'Using data/demo/.' : 'Changes reset on restart.'));
await import('../server/index.js');
