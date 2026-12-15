// Call reliability and safety: duplicate/out-of-order webhooks, ambiguous call creation,
// restart recovery, app-wide stop, eligibility rechecks, agent result idempotency.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, importCsv, twilioPost, agentReq, agentState, twilioLog, fakeTwilio, wait } from './helpers.js';
import { one, run, insert, now } from '../server/db.js';
import { setSetting } from '../server/settings.js';
import { signRequest } from '../server/agentLink.js';
import { campaignTick, startCampaignRunner, stopCampaignRunner } from '../server/campaigns.js';
import { recoverCallsOnStartup, reconcileCalls, isTwilioRecordingUrl, REVIEW } from '../server/calls.js';
import { validateConfig } from '../server/config.js';

const srv = await startServer();
after(() => { stopCampaignRunner(); return srv.close(); });
startCampaignRunner(60_000); // installs the call-ended hook; ticks are driven by hand

const OPEN = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
const creates = () => twilioLog.filter((x) => x.op === 'calls.create').length;
let n = 800;

async function aiLead(c, { consent = true } = {}) {
  const phone = `0161 496 0${n++}`;
  const { commit } = await importCsv(c, `Business,Contact,Phone\nRel ${phone},Ari,${phone}\n`);
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  run("UPDATE leads SET number_status = 'valid', tps_status = 'clear', tps_checked_at = ?, call_mode = 'ai' WHERE id = ?", now(), leadId);
  if (consent) await c.post(`/api/leads/${leadId}/consent`, { consent: true, note: 'Asked us to call' });
  return leadId;
}

// One signed-in client for the whole file: the login rate limit allows 10 attempts per 15 minutes.
let adminClient = null;
async function admin() {
  if (!adminClient) { adminClient = client(srv.base); await adminClient.login(); }
  return adminClient;
}

test('duplicate and out-of-order status callbacks never move a call backwards or finalize it twice', async () => {
  const c = await admin();
  const leadA = await aiLead(c);
  const leadB = await aiLead(c);
  const r = await c.post('/api/campaigns', { leadIds: [leadA, leadB], settings: { window: OPEN, gapSeconds: 0, maxAttempts: 3, retryDelayMinutes: 10 }, confirm: true });
  assert.equal(r.status, 200, r.text);
  await campaignTick();
  const call = one('SELECT * FROM calls WHERE campaign_id = ? ORDER BY id LIMIT 1', r.json.campaignId);

  await twilioPost(srv.base, `/twilio/status?callId=${call.id}`, { CallSid: call.twilio_call_sid, CallStatus: 'in-progress' });
  await twilioPost(srv.base, `/twilio/status?callId=${call.id}`, { CallSid: call.twilio_call_sid, CallStatus: 'ringing' }); // late
  assert.equal(one('SELECT status FROM calls WHERE id = ?', call.id).status, 'in-progress');

  await twilioPost(srv.base, `/twilio/status?callId=${call.id}`, { CallSid: call.twilio_call_sid, CallStatus: 'no-answer' });
  await twilioPost(srv.base, `/twilio/status?callId=${call.id}`, { CallSid: call.twilio_call_sid, CallStatus: 'no-answer' }); // duplicate
  await twilioPost(srv.base, `/twilio/status?callId=${call.id}`, { CallSid: call.twilio_call_sid, CallStatus: 'ringing' }); // very late
  const after1 = one('SELECT * FROM calls WHERE id = ?', call.id);
  assert.equal(after1.status, 'no-answer');
  assert.ok(after1.finalized_at);
  const retries = one("SELECT COUNT(*) AS n FROM jobs WHERE type = 'ai_call' AND status = 'queued' AND json_extract(payload_json, '$.leadId') = ?", call.lead_id).n;
  assert.equal(retries, 1, 'exactly one retry is queued despite duplicate callbacks');
  await c.post(`/api/campaigns/${r.json.campaignId}/stop`, {});
});

test('a Twilio timeout on call creation goes to review and is never retried automatically', async () => {
  const c = await admin();
  const leadId = await aiLead(c);
  const real = fakeTwilio.calls.create;
  fakeTwilio.calls.create = async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); };
  try {
    const r = await c.post('/api/campaigns', { leadIds: [leadId], settings: { window: OPEN, gapSeconds: 0, maxAttempts: 3 }, confirm: true });
    await campaignTick();
    const call = one('SELECT * FROM calls WHERE campaign_id = ?', r.json.campaignId);
    assert.equal(call.status, REVIEW);
    assert.match(call.error, /may or may not have been placed/);
    assert.equal(call.outcome, null, 'no outcome is invented');
    const job = one("SELECT * FROM jobs WHERE type = 'ai_call' AND json_extract(payload_json, '$.campaignId') = ?", r.json.campaignId);
    assert.equal(job.status, 'review');
    for (let i = 0; i < 3; i++) await campaignTick();
    assert.equal(one('SELECT COUNT(*) AS n FROM calls WHERE campaign_id = ?', r.json.campaignId).n, 1, 'no second attempt');

    // Twilio's own status callback later proves the call exists: the SID is adopted.
    await twilioPost(srv.base, `/twilio/status?callId=${call.id}`, { CallSid: 'CAlate000000000000000000000000001', CallStatus: 'completed', CallDuration: '12' });
    const fixed = one('SELECT * FROM calls WHERE id = ?', call.id);
    assert.equal(fixed.twilio_call_sid, 'CAlate000000000000000000000000001');
    assert.equal(fixed.status, 'completed');
  } finally {
    fakeTwilio.calls.create = real;
  }
});

test('a Twilio 4xx rejection is a definite failure, not a review case', async () => {
  const c = await admin();
  const leadId = await aiLead(c);
  const real = fakeTwilio.calls.create;
  fakeTwilio.calls.create = async () => { throw Object.assign(new Error('Invalid To number'), { status: 400, code: 21211 }); };
  try {
    const r = await c.post('/api/calls/ai', { leadId });
    assert.equal(r.status, 409);
    const call = one('SELECT * FROM calls WHERE id = ?', r.json.callId);
    assert.equal(call.status, 'failed');
    assert.equal(call.outcome, 'failed');
  } finally {
    fakeTwilio.calls.create = real;
  }
});

test('reconciliation adopts the matching Twilio call for a review row', async () => {
  const id = insert('calls', {
    mode: 'ai', direction: 'outbound', status: REVIEW, from_number: '+447700900000', to_number: '+441614960999',
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(), error: 'No reply from Twilio',
  });
  fakeTwilio.calls.list = async ({ to }) => (to === '+441614960999' ? [{ sid: 'CArecon00000000000000000000000001', status: 'completed', duration: '30' }] : []);
  await reconcileCalls();
  const row = one('SELECT * FROM calls WHERE id = ?', id);
  assert.equal(row.twilio_call_sid, 'CArecon00000000000000000000000001');
  assert.equal(row.status, 'completed');
  assert.match(row.error, /Reconciled/);
});

test('restart recovery: half-placed calls go to review and running campaign jobs are never redialed', async () => {
  const callId = insert('calls', { mode: 'ai', direction: 'outbound', status: 'queued', to_number: '+441614960998', created_at: now() });
  const jobId = insert('jobs', { type: 'ai_call', payload_json: JSON.stringify({ campaignId: 999, leadId: 1 }), status: 'running', attempts: 1, run_after: now(), created_at: now() });
  assert.ok(recoverCallsOnStartup() >= 1);
  assert.equal(one('SELECT status FROM calls WHERE id = ?', callId).status, REVIEW);
  stopCampaignRunner();
  startCampaignRunner(60_000);
  assert.equal(one('SELECT status FROM jobs WHERE id = ?', jobId).status, 'review');
});

test('app-wide stop blocks campaigns, single AI calls and test calls; only an admin can resume', async () => {
  const c = await admin();
  const leadId = await aiLead(c);
  assert.equal((await c.post('/api/ai-calling/stop', {})).json.aiCallsStopped, true);
  const before = creates();
  const r = await c.post('/api/calls/ai', { leadId });
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error, /stopped/);
  const t = await c.post('/api/calls/test-ai', { to: '+441134960555', confirm: true });
  assert.equal(t.status, 409);
  assert.equal((await c.post('/api/campaigns', { leadIds: [leadId], settings: { window: OPEN }, confirm: true })).status, 409);
  assert.equal(creates(), before, 'nothing was dialed');

  run("INSERT INTO users (email, password_hash, role, created_at) SELECT 'caller@test.local', password_hash, 'caller', ? FROM users WHERE email = 'admin@test.local'", now());
  const caller = client(srv.base);
  await caller.login('caller@test.local', 'test-password-123');
  assert.equal((await caller.post('/api/ai-calling/resume', {})).status, 403);
  assert.equal((await c.post('/api/ai-calling/resume', {})).json.aiCallsStopped, false);
});
test.afterEach?.(() => setSetting('ai_calls_stopped', false)); // one failure must not stop every later test

test('the app-wide concurrency limit holds across campaigns', async () => {
  const c = await admin();
  setSetting('max_concurrent_ai_calls', 1);
  try {
    // One call placed outside any campaign stays live in the fake network.
    assert.equal((await c.post('/api/calls/ai', { leadId: await aiLead(c) })).status, 200);
    const leadId = await aiLead(c);
    const r = await c.post('/api/campaigns', { leadIds: [leadId], settings: { window: OPEN, gapSeconds: 0 }, confirm: true });
    const before = creates();
    await campaignTick();
    assert.equal(creates(), before, 'no call while the app-wide limit is reached');
    await c.post(`/api/campaigns/${r.json.campaignId}/stop`, {});
  } finally {
    setSetting('max_concurrent_ai_calls', 20);
  }
});

test('eligibility is rechecked right before dialing: an opt-out during the health check stops the call', async () => {
  const c = await admin();
  const leadId = await aiLead(c);
  const phone = one('SELECT phone_e164 FROM leads WHERE id = ?', leadId).phone_e164;
  agentState.delayMs = 50;
  agentState.onCheck = () => run("INSERT OR IGNORE INTO dnc (phone_e164, reason, added_at) VALUES (?, 'replied STOP', ?)", phone, now());
  try {
    const before = creates();
    const r = await c.post('/api/calls/ai', { leadId });
    assert.equal(r.status, 409);
    assert.ok(r.json.blocks.some((b) => b.code === 'dnc'));
    assert.equal(creates(), before);
  } finally {
    agentState.delayMs = 0;
    agentState.onCheck = null;
  }
});

test('test calls need confirmation, a valid number, and respect the Do-not-call list', async () => {
  const c = await admin();
  assert.equal((await c.post('/api/calls/test-ai', { to: '+441134960556' })).status, 400, 'confirmation required');
  assert.equal((await c.post('/api/calls/test-ai', { to: '12', confirm: true })).status, 400, 'invalid number');
  run("INSERT OR IGNORE INTO dnc (phone_e164, reason, added_at) VALUES ('+441134960557', 'test', ?)", now());
  const blocked = await c.post('/api/calls/test-ai', { to: '0113 496 0557', confirm: true });
  assert.equal(blocked.status, 409);
  assert.ok(blocked.json.blocks.some((b) => b.code === 'dnc'));
  const ok = await c.post('/api/calls/test-ai', { to: '0113 496 0558', confirm: true });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(one('SELECT is_test FROM calls WHERE id = ?', ok.json.callId).is_test, 1);
});

test('each call stores the agent configuration it used; later edits do not change it', async () => {
  const c = await admin();
  await c.put('/api/settings', { agent_profile: { businessName: 'First Name Ltd', objective: 'Say hello' } });
  const leadId = await aiLead(c);
  const { json } = await c.post('/api/calls/ai', { leadId });
  await c.put('/api/settings', { agent_profile: { businessName: 'Second Name Ltd', objective: 'Say bye' } });
  const ctx = await agentReq(srv.base, 'GET', `/api/agent/lead/${json.callId}`);
  assert.match(ctx.json.settings.systemPrompt, /First Name Ltd/);
  assert.doesNotMatch(ctx.json.settings.systemPrompt, /Second Name Ltd/);
  assert.ok(ctx.json.settings.configVersion);
  assert.equal((await c.get(`/api/calls/${json.callId}`)).json.agent_config_version, ctx.json.settings.configVersion);
});

test('agent results: applied once, AI meetings are only requests, unknown outcomes are not guessed, people win', async () => {
  const c = await admin();
  const mk = async () => (await c.post('/api/calls/ai', { leadId: await aiLead(c) })).json.callId;

  const a = await mk();
  const r1 = await agentReq(srv.base, 'POST', '/api/agent/result', { callId: a, outcome: 'meeting_booked', meeting_time: new Date(Date.now() + 86400_000).toISOString(), summary: 'Wants a meeting' });
  assert.equal(r1.json.outcome, 'meeting_requested');
  const callA = one('SELECT outcome, outcome_source FROM calls WHERE id = ?', a);
  assert.deepEqual(callA, { outcome: 'meeting_requested', outcome_source: 'ai' });
  const dup = await agentReq(srv.base, 'POST', '/api/agent/result', { callId: a, outcome: 'not_interested' });
  assert.equal(dup.json.duplicate, true);
  assert.equal(one('SELECT outcome FROM calls WHERE id = ?', a).outcome, 'meeting_requested');

  const b = await mk();
  const r2 = await agentReq(srv.base, 'POST', '/api/agent/result', { callId: b, outcome: 'purple monkey', email: 'not-an-email' });
  assert.equal(r2.json.outcome, null);
  assert.equal(one('SELECT outcome FROM calls WHERE id = ?', b).outcome, null);
  assert.equal(JSON.parse(one('SELECT ai_analysis_json FROM calls WHERE id = ?', b).ai_analysis_json).email, null);

  const d = await mk();
  await c.post(`/api/calls/${d}/outcome`, { outcome: 'not_interested' });
  await agentReq(srv.base, 'POST', '/api/agent/result', { callId: d, outcome: 'interested' });
  assert.deepEqual(one('SELECT outcome, outcome_source FROM calls WHERE id = ?', d), { outcome: 'not_interested', outcome_source: 'human' });
});

test('agent requests cannot be replayed', async () => {
  const c = await admin();
  const callId = (await c.post('/api/calls/ai', { leadId: await aiLead(c) })).json.callId;
  const path = '/api/agent/event';
  const raw = JSON.stringify({ callId, type: 'status', text: 'hi' });
  const { ts, signature, nonce } = signRequest('POST', path, raw);
  const send = () => fetch(srv.base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-kanyou-timestamp': ts, 'x-kanyou-signature': signature, 'x-kanyou-nonce': nonce }, body: raw });
  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 409);
});

test('opt-out from the agent takes effect immediately; agent texts are limited and template-only', async () => {
  const c = await admin();
  const leadId = await aiLead(c);
  const callId = (await c.post('/api/calls/ai', { leadId })).json.callId;
  await twilioPost(srv.base, `/twilio/status?callId=${callId}`, { CallSid: one('SELECT twilio_call_sid FROM calls WHERE id = ?', callId).twilio_call_sid, CallStatus: 'in-progress' });

  const s1 = await agentReq(srv.base, 'POST', '/api/agent/actions/send-sms', { callId, body: 'Free text from the model' });
  assert.equal(s1.status, 200, JSON.stringify(s1.json));
  assert.doesNotMatch(s1.json.body, /Free text from the model/, 'the agent can only send saved templates');
  assert.equal((await agentReq(srv.base, 'POST', '/api/agent/actions/send-sms', { callId })).status, 200);
  assert.equal((await agentReq(srv.base, 'POST', '/api/agent/actions/send-sms', { callId })).status, 429);

  const d = await agentReq(srv.base, 'POST', '/api/agent/actions/do-not-call', { callId });
  assert.equal(d.status, 200);
  const phone = one('SELECT phone_e164 FROM leads WHERE id = ?', leadId).phone_e164;
  assert.ok(one('SELECT 1 FROM dnc WHERE phone_e164 = ?', phone), 'on the list before the call has even ended');
  assert.equal(one('SELECT status FROM leads WHERE id = ?', leadId).status, 'dnc');
});

test('recording downloads only ever send credentials to api.twilio.com', () => {
  assert.ok(isTwilioRecordingUrl('https://api.twilio.com/2010-04-01/Accounts/ACx/Recordings/REx'));
  for (const bad of ['https://evil.example/r', 'http://api.twilio.com/x', 'https://api.twilio.com.evil.example/x', 'https://api.twilio.com/../x', '']) {
    assert.equal(isTwilioRecordingUrl(bad), false, bad);
  }
});

test('production start is refused with placeholder secrets or signature checks off', () => {
  const good = { NODE_ENV: 'production', APP_URL: 'https://dialer.test', SESSION_SECRET: 'a'.repeat(20) + 'b'.repeat(20), AI_AGENT_SHARED_SECRET: 'c'.repeat(40) };
  assert.deepEqual(validateConfig(good).errors, []);
  assert.ok(validateConfig({ ...good, SESSION_SECRET: 'generate-with-openssl-rand-hex-32' }).errors.length);
  assert.ok(validateConfig({ ...good, AI_AGENT_SHARED_SECRET: 'short' }).errors.length);
  assert.ok(validateConfig({ ...good, TWILIO_VALIDATE_SIGNATURE: 'false' }).errors.length);
  assert.ok(validateConfig({ ...good, APP_URL: 'http://dialer.test' }).errors.length);
  assert.ok(validateConfig({ ...good, ADMIN_PASSWORD: 'change-me-to-a-long-password' }).errors.length);
  assert.ok(validateConfig({ ...good, DEFAULT_TIMEZONE: 'Mars/Olympus' }).errors.length);
  assert.deepEqual(validateConfig({ ...good, NODE_ENV: 'development', SESSION_SECRET: '' }).errors, [], 'only a warning outside production');
});

test('pause stops new calls only; stop cancels queued contacts', async () => {
  const c = await admin();
  const ids = [await aiLead(c), await aiLead(c)];
  const r = await c.post('/api/campaigns', { leadIds: ids, settings: { window: OPEN, gapSeconds: 0, maxConcurrent: 1 }, confirm: true });
  await campaignTick();
  const placed = one('SELECT COUNT(*) AS n FROM calls WHERE campaign_id = ?', r.json.campaignId).n;
  assert.equal(placed, 1);
  await c.post(`/api/campaigns/${r.json.campaignId}/pause`, {});
  const live = one('SELECT status FROM calls WHERE campaign_id = ?', r.json.campaignId).status;
  assert.ok(['initiated', 'ringing', 'in-progress'].includes(live), 'the live call is not touched by pause');
  await wait(5);
  await campaignTick();
  assert.equal(one('SELECT COUNT(*) AS n FROM calls WHERE campaign_id = ?', r.json.campaignId).n, 1);
  const stopped = await c.post(`/api/campaigns/${r.json.campaignId}/stop`, {});
  assert.equal(stopped.json.queued, 0);
  assert.equal(stopped.json.cancelled, 1);
});
