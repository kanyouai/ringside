#!/usr/bin/env node
// Creates .env with strong random secrets, so nobody has to hand-edit them.
//
//   npm run setup                         asks for your domain (or press Enter for local use)
//   npm run setup -- --domain dialer.example.com --agent-domain agent.example.com --email you@example.com
//   npm run setup -- --local              http://localhost:3000, no questions
//
// An existing .env is never overwritten: only placeholder secrets in it are replaced.
// Secret values are never printed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const envFile = path.join(root, '.env');
const exampleFile = path.join(root, '.env.example');
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name) => args.includes(`--${name}`);
const random = () => crypto.randomBytes(32).toString('hex');
const PLACEHOLDER = /^(|generate-with.*|change-me.*)$/;
const SECRETS = ['SESSION_SECRET', 'AI_AGENT_SHARED_SECRET'];

/** Set KEY=value in .env text, replacing an existing line (and its inline comment) or appending. */
function setValue(text, key, value) {
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(text) ? text.replace(re, `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;
}
const getValue = (text, key) => (new RegExp(`^${key}=([^#\\n]*)`, 'm').exec(text)?.[1] || '').trim();

if (fs.existsSync(envFile)) {
  let text = fs.readFileSync(envFile, 'utf8');
  const filled = SECRETS.filter((k) => PLACEHOLDER.test(getValue(text, k)));
  for (const k of filled) text = setValue(text, k, random());
  if (filled.length) {
    fs.writeFileSync(envFile, text);
    console.log(`.env already exists. Generated new values for: ${filled.join(', ')}.`);
  } else {
    console.log('.env already exists and its secrets are set. Nothing changed.');
  }
  process.exit(0);
}

let domain = arg('domain');
let agentDomain = arg('agent-domain');
let email = arg('email');
if (!flag('local') && !domain && process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('Ringside setup. Press Enter to accept the value in [brackets].\n');
  domain = (await rl.question('Public domain for the app, e.g. dialer.example.com (leave empty to run on this computer only): ')).trim();
  if (domain) {
    agentDomain = (await rl.question(`Domain for the AI agent [agent.${domain.split('.').length > 2 ? domain.split('.').slice(1).join('.') : domain}]: `)).trim();
    email = (await rl.question('Email for HTTPS certificate notices: ')).trim();
  }
  rl.close();
}
if (domain && !agentDomain) agentDomain = `agent.${domain.split('.').length > 2 ? domain.split('.').slice(1).join('.') : domain}`;

if (domain) {
  const host = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
  if (!host.test(domain) || !host.test(agentDomain) || domain.toLowerCase() === agentDomain.toLowerCase()) {
    console.error('Enter two different domains without https:// or paths, e.g. dialer.example.com and agent.example.com.');
    process.exit(1);
  }
  if (email && !/^[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) {
    console.error('Enter a valid certificate contact email.');
    process.exit(1);
  }
}
let text = fs.readFileSync(exampleFile, 'utf8');
for (const k of SECRETS) text = setValue(text, k, random());
if (domain) {
  text = setValue(text, 'APP_URL', `https://${domain}`);
  text = setValue(text, 'APP_DOMAIN', domain);
  text = setValue(text, 'AGENT_DOMAIN', agentDomain);
  text = setValue(text, 'AI_AGENT_WS_URL', `wss://${agentDomain}/twilio-stream`);
  if (email) text = setValue(text, 'ACME_EMAIL', email);
} else {
  text = setValue(text, 'APP_URL', 'http://localhost:3000');
  text = setValue(text, 'DATA_DIR', './data');
  text = setValue(text, 'AI_AGENT_HEALTH_URL', 'http://localhost:8080/health');
  text = setValue(text, 'AI_AGENT_WS_URL', '');
}
fs.writeFileSync(envFile, text, { mode: 0o600 });

console.log(`\nCreated .env with fresh random SESSION_SECRET and AI_AGENT_SHARED_SECRET.`);
if (domain) {
  console.log(`App:   https://${domain}\nAgent: https://${agentDomain}\n`);
  console.log('Next: point both domains at this server (DNS A records), then run:');
  console.log('  docker compose up -d --build');
  console.log('  docker compose logs app     # shows the one-time setup code for the first account');
} else {
  console.log('App: http://localhost:3000 (this computer only; real calls need a public HTTPS address)\n');
  console.log('Next:  npm start        then open http://localhost:3000 and enter the setup code from the terminal');
  console.log('Or try it with fake data first:  npm run demo');
}
