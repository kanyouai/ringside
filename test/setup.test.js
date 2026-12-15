// Fresh install, first admin, login/logout, readiness checks, Twilio connect with
// preview, and settings that never expose saved secrets.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, fakeTwilio, twilioLog } from './helpers.js';
import { run, one } from '../server/db.js';
import { setupCode } from '../server/users.js';

const srv = await startServer();
after(() => srv.close());

// The helpers create an admin from .env; start this file from a truly fresh install.
run('DELETE FROM users');

const SECRET_VALUES = ['test-auth-token', 'test-key-secret', 'test-agent-secret', 'test-session-secret'];
// One signed-in client: the login rate limit allows 10 attempts per 15 minutes.
let ownerClient = null;
async function owner() {
  if (!ownerClient) { ownerClient = client(srv.base); await ownerClient.login('owner@example.com', 'a-long-enough-password'); }
  return ownerClient;
}
const noSecrets = (text, label) => { for (const s of SECRET_VALUES) assert.ok(!text.includes(s), `${label} leaked ${s}`); };

test('fresh install: the first admin needs the one-time setup code from the server log', async () => {
  const c = client(srv.base);
  const s = await c.get('/api/session');
  assert.equal(s.json.needsSetup, true);
  assert.equal(s.json.user, null);
  c.setCsrf(s.json.csrf);

  const code = setupCode();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const wrong = await c.post('/api/setup/admin', { setupCode: 'AAAA-AAAA', email: 'owner@example.com', password: 'a-long-enough-password' });
  assert.equal(wrong.status, 403);
  const weak = await c.post('/api/setup/admin', { setupCode: code, email: 'owner@example.com', password: 'short' });
  assert.equal(weak.status, 400);

  const ok = await c.post('/api/setup/admin', { setupCode: code.toLowerCase(), email: 'owner@example.com', password: 'a-long-enough-password' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.user.role, 'admin');
  c.setCsrf(ok.json.csrf);
  assert.equal((await c.get('/api/session')).json.user.email, 'owner@example.com');

  // The code is single-use: nobody can create a second "first admin".
  const again = client(srv.base);
  again.setCsrf((await again.get('/api/session')).json.csrf);
  assert.equal((await again.post('/api/setup/admin', { setupCode: code, email: 'x@example.com', password: 'another-long-password' })).status, 409);
  assert.equal(setupCode(), null);
  assert.equal(one('SELECT COUNT(*) AS n FROM users').n, 1);
});

test('login, logout and unauthorised API access', async () => {
  const anon = client(srv.base);
  for (const path of ['/api/leads', '/api/calls', '/api/settings', '/api/secrets', '/api/setup/readiness', '/api/calls/1/recording', '/api/calls/export.csv']) {
    assert.equal((await anon.get(path)).status, 401, path);
  }
  const c = client(srv.base);
  assert.equal((await c.login('owner@example.com', 'wrong-password')).status, 401);
  assert.equal((await c.login('owner@example.com', 'a-long-enough-password')).status, 200);
  assert.equal((await c.get('/api/leads')).status, 200);
  await c.post('/api/logout', {});
  assert.equal((await c.get('/api/leads')).status, 401);
});

test('saved credentials are never returned by settings, secrets, readiness or session', async () => {
  const c = await owner();
  for (const path of ['/api/settings', '/api/secrets', '/api/setup/readiness', '/api/setup/status', '/api/session']) {
    const r = await c.get(path);
    assert.equal(r.status, 200, path);
    noSecrets(r.text, path);
  }
  const secrets = (await c.get('/api/secrets')).json;
  const token = secrets.find((s) => s.key === 'TWILIO_AUTH_TOKEN');
  assert.equal(token.value, '');
  assert.match(token.masked, /^••••/);
});

test('readiness separates missing config, credentials, local agent health, public endpoints and live checks', async () => {
  const c = await owner();
  fakeTwilio.api = { v2010: { accounts: () => ({ fetch: async () => ({ friendlyName: 'Test account', status: 'active' }) }) } };
  fakeTwilio.incomingPhoneNumbers = Object.assign(
    (sid) => ({ fetch: async () => NUMBER, update: async (opts) => { twilioLog.push({ op: 'numbers.update', sid, opts }); return NUMBER; } }),
    { list: async () => [NUMBER] },
  );
  const r = await c.get('/api/setup/readiness');
  assert.equal(r.status, 200);
  const groups = new Set(r.json.checks.map((x) => x.group));
  for (const g of ['Configuration', 'Credentials', 'Public endpoints', 'Agent', 'Live call']) assert.ok(groups.has(g), g);
  const reach = r.json.checks.find((x) => x.id === 'reachability');
  assert.equal(reach.status, 'not_checked', 'public reachability is never claimed from a local request');
  assert.equal(r.json.checks.find((x) => x.id === 'test_call').status, 'not_checked');
  assert.equal(r.json.checks.find((x) => x.id === 'twilio').status, 'ok');
});

const NUMBER = { sid: 'PN00000000000000000000000000000001', phoneNumber: '+441134960001', friendlyName: 'Main', voiceUrl: 'https://old.example/voice', smsUrl: '', statusCallback: '', capabilities: { voice: true, sms: true } };

test('connecting Twilio previews every change before applying it, and keeps existing settings until confirmed', async () => {
  const c = await owner();
  fakeTwilio.applications = Object.assign(
    (sid) => ({ fetch: async () => ({ sid, friendlyName: 'Old app', voiceUrl: 'https://old.example/voice' }), update: async (opts) => { twilioLog.push({ op: 'apps.update', sid, opts }); return {}; } }),
    { create: async (opts) => { twilioLog.push({ op: 'apps.create', opts }); return { sid: 'APnew' }; } },
  );
  fakeTwilio.newKeys = { create: async () => { twilioLog.push({ op: 'keys.create' }); return { sid: 'SKnew', secret: 'brand-new-key-secret' }; } };

  const nums = await c.get('/api/setup/twilio/numbers');
  assert.equal(nums.json[0].voiceUrl, 'https://old.example/voice', 'current webhook is shown');

  const before = twilioLog.length;
  const plan = await c.post('/api/setup/twilio/plan', { numberSid: NUMBER.sid });
  assert.equal(plan.status, 200, plan.text);
  assert.equal(twilioLog.length, before, 'preview changes nothing');
  const voice = plan.json.changes.find((x) => x.field === 'Incoming call webhook');
  assert.equal(voice.from, 'https://old.example/voice');
  assert.equal(voice.to, 'https://dialer.test/twilio/voice');

  assert.equal((await c.post('/api/setup/twilio/apply', { numberSid: NUMBER.sid })).status, 400, 'confirmation required');
  const applied = await c.post('/api/setup/twilio/apply', { numberSid: NUMBER.sid, confirm: true });
  assert.equal(applied.status, 200, applied.text);
  const upd = twilioLog.find((x) => x.op === 'numbers.update');
  assert.equal(upd.opts.voiceUrl, 'https://dialer.test/twilio/voice');
  assert.equal(upd.opts.smsUrl, 'https://dialer.test/twilio/sms');
  assert.ok(twilioLog.some((x) => x.op === 'apps.update'));
  noSecrets(applied.text, 'apply response');
  assert.equal((await c.get('/api/setup/status')).status, 200);
});

test('Twilio credentials that fail verification are not kept', async () => {
  const c = await owner();
  fakeTwilio.api = { v2010: { accounts: () => ({ fetch: async () => { throw Object.assign(new Error('Authenticate'), { status: 401 }); } }) } };
  const r = await c.post('/api/setup/twilio/credentials', { accountSid: `AC${'1'.repeat(32)}`, authToken: 'x'.repeat(32) });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /rejected these credentials/);
  assert.equal(one("SELECT 1 AS x FROM secrets WHERE key = 'TWILIO_ACCOUNT_SID'"), undefined, 'bad credentials were rolled back');
});

test('agent instructions are built from the structured fields, without any AI call', async () => {
  const c = await owner();
  const r = await c.post('/api/agent-instructions/preview', { profile: {
    businessName: 'Example Plumbing', objective: 'Offer a free boiler check', offer: '', faqs: [{ q: 'Are you insured?', a: 'Yes, fully insured.' }],
    mustNot: 'Give gas safety advice', escalation: 'They report a gas leak',
  } });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.firstMessage, /AI assistant calling for Example Plumbing/);
  assert.match(r.json.systemPrompt, /Goal of this call: Offer a free boiler check/);
  assert.match(r.json.systemPrompt, /Never invent prices[\s\S]*None\. If asked about price/);
  assert.match(r.json.systemPrompt, /Q: Are you insured\?\nA: Yes, fully insured\./);
  assert.match(r.json.systemPrompt, /- Give gas safety advice/);
  assert.match(r.json.systemPrompt, /- They report a gas leak/);
  assert.match(r.json.systemPrompt, /Claim or imply you are a human/);
});
