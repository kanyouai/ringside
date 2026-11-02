import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, importCsv, twilioPost, twilioLog } from './helpers.js';
import { one, run } from '../server/db.js';
import { setSetting } from '../server/settings.js';

const srv = await startServer();
after(() => srv.close());

async function preparedCall(c, phone = '0161 496 0601') {
  const { commit } = await importCsv(c, `Business,Phone\nTwilio Test ${phone},${phone}\n`);
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  run("UPDATE leads SET number_status = 'valid', tps_status = 'clear', tps_checked_at = ? WHERE id = ?", new Date().toISOString(), leadId);
  const r = await c.post('/api/calls/human', { leadId });
  assert.equal(r.status, 200, r.text);
  return { leadId, callId: r.json.callId };
}

test('webhooks without a valid X-Twilio-Signature are rejected', async () => {
  const res = await fetch(`${srv.base}/twilio/voice`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'forged' },
    body: 'From=client%3Auser_1&callId=1',
  });
  assert.equal(res.status, 403);
});

test('/twilio/voice dials the prepared lead with dual-channel recording', async () => {
  const c = client(srv.base);
  await c.login();
  const { callId, leadId } = await preparedCall(c);
  const r = await twilioPost(srv.base, '/twilio/voice', { From: 'client:user_1', CallSid: 'CAparent1', callId: String(callId) });
  assert.equal(r.status, 200);
  assert.match(r.text, /<Dial [^>]*callerId="\+447700900000"/);
  assert.match(r.text, /record="record-from-answer-dual"/);
  assert.match(r.text, /answerOnBridge="true"/);
  assert.match(r.text, /timeout="25"/);
  assert.match(r.text, /recordingStatusCallback="https:\/\/dialer.test\/twilio\/recording"/);
  assert.match(r.text, /<Number statusCallback="https:\/\/dialer.test\/twilio\/status\?callId=\d+" statusCallbackEvent="initiated ringing answered completed"[^>]*>\+441614960601<\/Number>/);
  assert.equal(one('SELECT attempts FROM leads WHERE id = ?', leadId).attempts, 1);

  // The same prepared call can't be reused.
  const again = await twilioPost(srv.base, '/twilio/voice', { From: 'client:user_1', CallSid: 'CAparent2', callId: String(callId) });
  assert.match(again.text, /blocked/);
  assert.doesNotMatch(again.text, /<Dial/);
});

test('a browser cannot dial an arbitrary number or someone else\'s prepared call', async () => {
  const c = client(srv.base);
  await c.login();
  const { callId } = await preparedCall(c, '0161 496 0602');
  const r = await twilioPost(srv.base, '/twilio/voice', { From: 'client:user_99', CallSid: 'CAx', callId: String(callId), To: '+441614960000' });
  assert.doesNotMatch(r.text, /<Dial/);
});

test('"play" recording notice is attached to the called party leg', async () => {
  const c = client(srv.base);
  await c.login();
  setSetting('recording_notice', 'play');
  try {
    const { callId } = await preparedCall(c, '0161 496 0603');
    const r = await twilioPost(srv.base, '/twilio/voice', { From: 'client:user_1', CallSid: 'CAn', callId: String(callId) });
    assert.match(r.text, /<Number [^>]*url="https:\/\/dialer.test\/twilio\/notice"/);
  } finally {
    setSetting('recording_notice', 'reminder');
  }
});

test('status + recording callbacks update the call and queue the download', async () => {
  const c = client(srv.base);
  await c.login();
  const { callId } = await preparedCall(c, '0161 496 0604');
  await twilioPost(srv.base, '/twilio/voice', { From: 'client:user_1', CallSid: 'CAparent9', callId: String(callId) });
  const path = `/twilio/status?callId=${callId}`;
  await twilioPost(srv.base, path, { CallSid: 'CAchild9', ParentCallSid: 'CAparent9', CallStatus: 'ringing' });
  await twilioPost(srv.base, path, { CallSid: 'CAchild9', ParentCallSid: 'CAparent9', CallStatus: 'in-progress' });
  await twilioPost(srv.base, path, { CallSid: 'CAchild9', ParentCallSid: 'CAparent9', CallStatus: 'completed', CallDuration: '75' });
  const call = one('SELECT * FROM calls WHERE id = ?', callId);
  assert.equal(call.status, 'completed');
  assert.equal(call.child_call_sid, 'CAchild9');
  assert.equal(call.duration_sec, 75);
  assert.ok(call.answered_at);
  assert.equal(call.cost_estimate, 0.1); // 2 minutes × 0.05

  const rec = await twilioPost(srv.base, '/twilio/recording', {
    CallSid: 'CAparent9', RecordingSid: 'RE123', RecordingUrl: 'https://api.twilio.com/rec/RE123', RecordingStatus: 'completed', RecordingDuration: '74',
  });
  assert.equal(rec.status, 204);
  const job = one("SELECT * FROM jobs WHERE type = 'recording' ORDER BY id DESC LIMIT 1");
  assert.equal(JSON.parse(job.payload_json).callId, callId);
});

test('outcome "Call back later" stores UK time as UTC; DNC outcome adds to DNC list', async () => {
  const c = client(srv.base);
  await c.login();
  const { callId, leadId } = await preparedCall(c, '0161 496 0605');
  const year = new Date().getUTCFullYear() + 1;
  const r = await c.post(`/api/calls/${callId}/outcome`, { outcome: 'callback', callbackLocal: `${year}-07-01T15:00`, notes: 'Ring after lunch' });
  assert.equal(r.status, 200, r.text);
  const lead = one('SELECT * FROM leads WHERE id = ?', leadId);
  assert.equal(lead.status, 'callback');
  assert.equal(lead.next_callback_at, `${year}-07-01T14:00:00.000Z`); // BST = UTC+1
  assert.equal(one('SELECT notes FROM calls WHERE id = ?', callId).notes, 'Ring after lunch');

  await c.post(`/api/calls/${callId}/outcome`, { outcome: 'dnc' });
  assert.ok(one("SELECT 1 FROM dnc WHERE phone_e164 = '+441614960605'"));
  assert.equal((await c.post('/api/calls/human', { leadId, override: true })).status, 409);
});

test('SMS uses the template and is blocked for DNC numbers', async () => {
  const c = client(srv.base);
  await c.login();
  const { commit } = await importCsv(c, 'Business,Contact,Phone,Preview\nSparky Ltd,Priya,0161 496 0606,https://p.example/sparky\n');
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  const r = await c.post(`/api/leads/${leadId}/sms`, {});
  assert.equal(r.status, 200, r.text);
  const sent = twilioLog.filter((x) => x.op === 'messages.create').pop();
  assert.match(sent.opts.body, /Hi Priya/);
  assert.match(sent.opts.body, /https:\/\/p.example\/sparky/);
  await c.post(`/api/leads/${leadId}/dnc`, {});
  assert.equal((await c.post(`/api/leads/${leadId}/sms`, {})).status, 409);
});

test('inbound call with nobody online goes to voicemail and is logged as missed', async () => {
  setSetting('inbound_mode', 'browser');
  const r = await twilioPost(srv.base, '/twilio/voice', { From: '+441614960777', To: '+447700900000', CallSid: 'CAin1' });
  assert.match(r.text, /<Record /);
  const call = one("SELECT * FROM calls WHERE twilio_call_sid = 'CAin1'");
  assert.equal(call.direction, 'inbound');
  assert.equal(call.outcome, 'missed');
  setSetting('inbound_mode', 'browser_then_ai');
});
