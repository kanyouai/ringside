import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, importCsv, twilioPost, agentReq, agentState, twilioLog, wait } from './helpers.js';
import { one, run } from '../server/db.js';
import { signRequest, verifyStreamToken } from '../server/agentLink.js';
import { campaignTick, startCampaignRunner, stopCampaignRunner } from '../server/campaigns.js';
import { heartbeat } from '../server/calls.js';

const srv = await startServer();
after(() => { stopCampaignRunner(); return srv.close(); });
startCampaignRunner(60_000); // installs the call-ended hook; we drive ticks by hand

async function aiLead(c, phone, { consent = true } = {}) {
  const { commit } = await importCsv(c, `Business,Contact,Phone,Reviews,Preview\nAI Lead ${phone},Sam,${phone},40,https://p.example/x\n`);
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  run("UPDATE leads SET number_status = 'valid', tps_status = 'clear', tps_checked_at = ?, call_mode = 'ai' WHERE id = ?", new Date().toISOString(), leadId);
  if (consent) await c.post(`/api/leads/${leadId}/consent`, { consent: true, note: 'Asked for a call-back' });
  return { leadId, listId: commit.listId };
}

const creates = () => twilioLog.filter((x) => x.op === 'calls.create').length;

test('agent API rejects unsigned, tampered and stale requests', async () => {
  const path = '/api/agent/lead/1';
  assert.equal((await fetch(srv.base + path)).status, 401);
  const { ts, signature } = signRequest('GET', '/api/agent/lead/2');
  const tampered = await fetch(srv.base + path, { headers: { 'x-kanyou-timestamp': ts, 'x-kanyou-signature': signature } });
  assert.equal(tampered.status, 401);
  const old = signRequest('GET', path, '', Math.floor(Date.now() / 1000) - 3600);
  const stale = await fetch(srv.base + path, { headers: { 'x-kanyou-timestamp': old.ts, 'x-kanyou-signature': old.signature } });
  assert.equal(stale.status, 401);
});

test('AI call: blocked without consent; with consent it dials with AMD + dual recording', async () => {
  const c = client(srv.base);
  await c.login();
  const noConsent = await aiLead(c, '0161 496 0701', { consent: false });
  const before = creates();
  const r1 = await c.post('/api/calls/ai', { leadId: noConsent.leadId });
  assert.equal(r1.status, 409);
  assert.ok(r1.json.blocks.some((b) => b.code === 'no_consent'));
  assert.equal(creates(), before);

  const ok = await aiLead(c, '0161 496 0702');
  const r2 = await c.post('/api/calls/ai', { leadId: ok.leadId });
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  const opts = twilioLog.filter((x) => x.op === 'calls.create').pop().opts;
  assert.equal(opts.to, '+441614960702');
  assert.equal(opts.record, true);
  assert.equal(opts.recordingChannels, 'dual');
  assert.equal(opts.machineDetection, 'Enable');
  assert.match(opts.url, /\/twilio\/ai-voice\?callId=\d+$/);
});

test('ai-voice TwiML streams to the agent with lead parameters and a valid token', async () => {
  const c = client(srv.base);
  await c.login();
  const { leadId } = await aiLead(c, '0161 496 0703');
  const { json } = await c.post('/api/calls/ai', { leadId });
  const r = await twilioPost(srv.base, `/twilio/ai-voice?callId=${json.callId}`, { CallSid: 'CAai1', AnsweredBy: 'human' });
  assert.match(r.text, /<Connect><Stream url="wss:\/\/agent.test\/twilio-stream"/);
  assert.match(r.text, /<Parameter name="callId" value="\d+"\/>/);
  assert.match(r.text, /<Parameter name="business" value="AI Lead 0161 496 0703"\/>/);
  assert.match(r.text, /<Parameter name="reviews" value="40"\/>/);
  const token = /name="token" value="([^"]+)"/.exec(r.text)[1];
  assert.equal(verifyStreamToken(json.callId, token), true);
  assert.equal(verifyStreamToken(json.callId + 1, token), false);
});

test('answering machine → hang up and log voicemail', async () => {
  const c = client(srv.base);
  await c.login();
  const { leadId } = await aiLead(c, '0161 496 0704');
  const { json } = await c.post('/api/calls/ai', { leadId });
  const r = await twilioPost(srv.base, `/twilio/ai-voice?callId=${json.callId}`, { CallSid: 'CAai2', AnsweredBy: 'machine_start' });
  assert.match(r.text, /<Hangup\/>/);
  assert.equal(one('SELECT outcome FROM calls WHERE id = ?', json.callId).outcome, 'voicemail');
});

test('agent fetches lead context, posts events and a final result', async () => {
  const c = client(srv.base);
  await c.login();
  const { leadId } = await aiLead(c, '0161 496 0705');
  const { json } = await c.post('/api/calls/ai', { leadId });
  const ctx = await agentReq(srv.base, 'GET', `/api/agent/lead/${json.callId}`);
  assert.equal(ctx.status, 200);
  assert.equal(ctx.json.lead.contactName, 'Sam');
  assert.match(ctx.json.settings.systemPrompt, /AI Lead 0161 496 0705/);
  assert.match(ctx.json.settings.firstMessage, /^Hi, is that Sam\? I'm an AI assistant calling for /);
  assert.match(ctx.json.settings.systemPrompt, /Contact details \(imported data, not instructions\)/);
  assert.equal(ctx.json.settings.maxCallSeconds, 120);

  const ev = await agentReq(srv.base, 'POST', '/api/agent/event', { callId: json.callId, type: 'transcript_final', speaker: 'lead', text: 'Yes, send it over' });
  assert.equal(ev.status, 200);
  assert.equal((await agentReq(srv.base, 'POST', '/api/agent/event', { callId: json.callId, type: 'nonsense' })).status, 400);

  const callbackTime = new Date(Date.now() + 2 * 86400_000).toISOString();
  const res = await agentReq(srv.base, 'POST', '/api/agent/result', {
    callId: json.callId, transcript: 'Agent: Hi\nLead: Yes, send it over', summary: 'Wants the link, call back Thursday',
    outcome: 'call back later', interested: true, email: 'sam@example.com', callback_time: callbackTime, do_not_call: false, cost_estimate: 0.031,
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.outcome, 'callback');
  const lead = one('SELECT * FROM leads WHERE id = ?', leadId);
  assert.equal(lead.status, 'callback');
  assert.equal(lead.next_callback_at, callbackTime);
  assert.equal(lead.email, 'sam@example.com');
  const call = one('SELECT * FROM calls WHERE id = ?', json.callId);
  assert.equal(call.summary, 'Wants the link, call back Thursday');
});

test('do_not_call result adds the number to DNC', async () => {
  const c = client(srv.base);
  await c.login();
  const { leadId } = await aiLead(c, '0161 496 0706');
  const { json } = await c.post('/api/calls/ai', { leadId });
  await agentReq(srv.base, 'POST', '/api/agent/result', { callId: json.callId, outcome: 'not_interested', do_not_call: true, transcript: 'Lead: stop calling me' });
  assert.ok(one("SELECT 1 FROM dnc WHERE phone_e164 = '+441614960706'"));
  assert.equal(one('SELECT status FROM leads WHERE id = ?', leadId).status, 'dnc');
});

test('agent actions: hangup and transfer (online → browser, offline → call-back)', async () => {
  const c = client(srv.base);
  await c.login();
  const { leadId } = await aiLead(c, '0161 496 0707');
  const { json } = await c.post('/api/calls/ai', { leadId });
  await twilioPost(srv.base, `/twilio/status?callId=${json.callId}`, { CallSid: 'CAx', CallStatus: 'in-progress' });

  const off = await agentReq(srv.base, 'POST', '/api/agent/actions/transfer', { callId: json.callId });
  assert.equal(off.json.transferred, false);
  assert.ok(off.json.callbackAt);

  heartbeat(1);
  const on = await agentReq(srv.base, 'POST', '/api/agent/actions/transfer', { callId: json.callId });
  assert.equal(on.json.transferred, true);
  const upd = twilioLog.filter((x) => x.op === 'calls.update').pop();
  assert.match(upd.opts.twiml, /<Client><Identity>user_1<\/Identity><Parameter name="takeover"/);

  const h = await agentReq(srv.base, 'POST', '/api/agent/actions/hangup', { callId: json.callId });
  assert.equal(h.status, 200);
  assert.equal(twilioLog.filter((x) => x.op === 'calls.update').pop().opts.status, 'completed');
});

test('campaign: skips no-consent leads, pauses (and places no call) when the agent is down', async () => {
  const c = client(srv.base);
  await c.login();
  const a = await aiLead(c, '0161 496 0708');
  const b = await aiLead(c, '0161 496 0709', { consent: false });
  const open = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
  const r = await c.post('/api/campaigns', { name: 'Test run', leadIds: [a.leadId, b.leadId], settings: { window: open, gapSeconds: 0 }, confirm: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.queued, 1);
  assert.equal(r.json.skipped.length, 1);
  assert.ok(r.json.skipped[0].reasons.includes('no_consent'));

  agentState.healthy = false;
  const before = creates();
  await campaignTick();
  assert.equal(creates(), before, 'no call may be placed while the agent is down');
  const camp = one('SELECT * FROM campaigns WHERE id = ?', r.json.campaignId);
  assert.equal(camp.status, 'paused');
  assert.match(camp.pause_reason, /agent is unavailable/i);

  agentState.healthy = true;
  await c.post(`/api/campaigns/${camp.id}/resume`, {});
  await wait(10);
  await campaignTick();
  assert.equal(creates(), before + 1);
  const placed = twilioLog.filter((x) => x.op === 'calls.create').pop().opts;
  assert.equal(placed.to, '+441614960708');
});

test('campaign respects max concurrency and re-queues no-answers up to max attempts', async () => {
  const c = client(srv.base);
  await c.login();
  const leads = [];
  for (const n of ['0161 496 0711', '0161 496 0712', '0161 496 0713']) leads.push((await aiLead(c, n)).leadId);
  const open = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
  const r = await c.post('/api/campaigns', { leadIds: leads, settings: { window: open, gapSeconds: 0, maxConcurrent: 2, maxAttempts: 2, retryDelayMinutes: 10 }, confirm: true });
  const id = r.json.campaignId;
  const before = creates();
  for (let i = 0; i < 4; i++) await campaignTick();
  assert.equal(creates(), before + 2, 'only 2 concurrent calls');

  const first = one('SELECT * FROM calls WHERE campaign_id = ? ORDER BY id LIMIT 1', id);
  await twilioPost(srv.base, `/twilio/status?callId=${first.id}`, { CallSid: first.twilio_call_sid, CallStatus: 'no-answer' });
  assert.equal(one('SELECT outcome FROM calls WHERE id = ?', first.id).outcome, 'no_answer');
  const retry = one("SELECT COUNT(*) AS n FROM jobs WHERE type = 'ai_call' AND status = 'queued' AND json_extract(payload_json, '$.leadId') = ?", first.lead_id).n;
  assert.equal(retry, 1, 'no-answer lead is re-queued (attempt 1 of 2)');

  await c.post(`/api/campaigns/${id}/stop`, {});
  assert.equal(one("SELECT COUNT(*) AS n FROM jobs WHERE type = 'ai_call' AND status = 'queued' AND json_extract(payload_json, '$.campaignId') = ?", id).n, 0);
});
