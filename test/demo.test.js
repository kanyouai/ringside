// Demo mode must be unable to reach real numbers: no real Twilio client, no network
// calls to providers, simulated calls only, clearly labelled.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, {
  NODE_ENV: 'test', DEMO_MODE: 'true', BCRYPT_ROUNDS: '4', APP_URL: 'http://localhost:3999', DATA_DIR: './data/test-tmp',
  SESSION_SECRET: 'demo-test-session-secret-0123456789abcdef',
  // Even with real-looking credentials present, demo mode must not use them.
  TWILIO_ACCOUNT_SID: `AC${'f'.repeat(32)}`, TWILIO_AUTH_TOKEN: 'would-be-real-token',
  ADMIN_EMAIL: 'demo-admin@example.com', ADMIN_PASSWORD: 'demo-admin-password-1',
});

// Any request that leaves this machine fails the test.
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (url, opts) => {
  const u = new URL(String(url));
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) { outbound.push(String(url)); return Promise.reject(new Error('network blocked in demo test')); }
  return realFetch(url, opts);
};

const { config } = await import('../server/config.js');
const { tw } = await import('../server/twilio.js');
const { demoTwilio, seedDemo } = await import('../server/demo.js');
const { one, all } = await import('../server/db.js');
const { ensureAdmin } = await import('../server/users.js');
const { startAiCall, sendSms, registerCallJobs } = await import('../server/calls.js');
const { createApp } = await import('../server/app.js');

ensureAdmin();
registerCallJobs();
const server = createApp().listen(0);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); globalThis.fetch = realFetch; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('demo mode uses only the simulated network, even with credentials in .env', () => {
  assert.equal(config.demoMode, true);
  assert.equal(tw(), demoTwilio);
});

test('an external MCP server cannot be contacted in demo mode, even when explicitly allowed', async () => {
  const { discover } = await import('../server/mcpClient.js');
  process.env.MCP_PRIVATE_URLS = 'http://127.0.0.1:8081/mcp';
  await assert.rejects(discover(process.env.MCP_PRIVATE_URLS), /disabled in demo mode/);
});

test('demo data is synthetic and safe to re-seed', () => {
  assert.match(seedDemo(), /created/);
  assert.match(seedDemo(), /already present/);
  const leads = all('SELECT * FROM leads');
  assert.ok(leads.length >= 8);
  for (const l of leads.filter((x) => x.phone_e164)) {
    assert.match(l.phone_e164, /^\+44(113|117|161)4960\d{3}$|^\+44207946\d{4}$/, `${l.phone_e164} is in an Ofcom fiction range`);
  }
  assert.ok(one("SELECT 1 FROM lists WHERE name LIKE '%synthetic%'"));
});

test('a demo AI call plays out through the normal handlers without leaving the machine', async () => {
  const lead = one("SELECT * FROM leads WHERE consent_ai_call = 1 AND status = 'new' AND phone_e164 IS NOT NULL LIMIT 1");
  const out = await startAiCall(lead, { window: { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' } });
  assert.ok(out.callId, JSON.stringify(out));
  for (let i = 0; i < 100 && one('SELECT result_at FROM calls WHERE id = ?', out.callId).result_at == null; i++) await wait(100);
  const call = one('SELECT * FROM calls WHERE id = ?', out.callId);
  assert.equal(call.status, 'completed');
  assert.equal(call.outcome, 'interested');
  assert.equal(call.outcome_source, 'ai');
  assert.match(call.twilio_call_sid, /^CAdemo/);
  assert.match(call.transcript, /simulated/i);
  const sms = await sendSms(lead.id, { body: 'hello' });
  assert.match(sms.sid, /^SMdemo/);
  assert.deepEqual(outbound, [], 'no request left the machine');
});

test('the browser is told it is a demo, and browser calling stays off', async () => {
  const s = await (await realFetch(`${base}/api/session`)).json();
  assert.equal(s.demo, true);
  const { voiceConfigured } = await import('../server/config.js');
  assert.equal(voiceConfigured(), false);
});
