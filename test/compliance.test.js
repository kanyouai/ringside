import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, importCsv } from './helpers.js';
import { checkCall } from '../server/compliance.js';
import { setSetting } from '../server/settings.js';
import { one, all, run } from '../server/db.js';

const srv = await startServer();
after(() => srv.close());

const ANY = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
const lead = (over = {}) => ({
  id: 1, phone_e164: '+441614960123', number_status: 'valid', status: 'new',
  tps_status: 'clear', tps_checked_at: new Date().toISOString(), consent_ai_call: 0, ...over,
});
const codes = (r) => r.blocks.map((b) => b.code).sort();

test('clean, TPS-screened UK lead can be called by a human', () => {
  assert.equal(checkCall(lead(), 'human', { window: ANY }).ok, true);
});

test('AI call is blocked without consent and the block cannot be overridden', () => {
  const r = checkCall(lead(), 'ai', { window: ANY, override: true });
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r), ['no_consent']);
  assert.equal(checkCall(lead({ consent_ai_call: 1 }), 'ai', { window: ANY }).ok, true);
});

test('DNC is a hard block, even with override', () => {
  run("INSERT INTO dnc (phone_e164, reason, added_at) VALUES ('+441614960999', 'test', datetime('now'))");
  const r = checkCall(lead({ phone_e164: '+441614960999' }), 'human', { window: ANY, override: true });
  assert.equal(r.ok, false);
  assert.ok(codes(r).includes('dnc'));
});

test('TPS: unchecked, stale (>28 days) and registered UK numbers are blocked; human override lifts it', () => {
  const old = new Date(Date.now() - 29 * 86400_000).toISOString();
  assert.deepEqual(codes(checkCall(lead({ tps_status: 'unchecked', tps_checked_at: null }), 'human', { window: ANY })), ['tps_unchecked']);
  assert.deepEqual(codes(checkCall(lead({ tps_checked_at: old }), 'human', { window: ANY })), ['tps_stale']);
  assert.deepEqual(codes(checkCall(lead({ tps_status: 'registered' }), 'human', { window: ANY })), ['tps_registered']);
  assert.equal(checkCall(lead({ tps_status: 'registered' }), 'human', { window: ANY, override: true }).ok, true);
  assert.equal(checkCall(lead({ tps_status: 'registered', consent_ai_call: 1 }), 'ai', { window: ANY, override: true }).ok, false);
  // Non-UK numbers don't need TPS.
  assert.equal(checkCall(lead({ phone_e164: '+61412345678', tps_status: 'unchecked' }), 'human', { window: ANY }).ok, true);
});

test('calling window is enforced server-side (UK time, weekdays)', () => {
  const win = { days: [1, 2, 3, 4, 5], start: '09:00', end: '20:00' };
  const sunNoon = new Date('2026-11-01T12:00:00Z');  // Sunday
  const monEarly = new Date('2026-11-02T08:30:00Z'); // Monday 08:30 GMT
  const monLate = new Date('2026-11-02T20:00:00Z');  // Monday 20:00 GMT
  const monOk = new Date('2026-11-02T14:00:00Z');
  const summer = new Date('2026-07-06T19:30:00Z');   // Monday 20:30 BST → outside
  assert.ok(codes(checkCall(lead(), 'human', { at: sunNoon, window: win })).includes('outside_window'));
  assert.ok(codes(checkCall(lead(), 'human', { at: monEarly, window: win })).includes('outside_window'));
  assert.ok(codes(checkCall(lead(), 'human', { at: monLate, window: win })).includes('outside_window'));
  assert.ok(codes(checkCall(lead(), 'human', { at: summer, window: win })).includes('outside_window'));
  assert.equal(checkCall(lead(), 'human', { at: monOk, window: win }).ok, true);
});

test('API: blocked call returns reasons; override is written to audit_log', async () => {
  const c = client(srv.base);
  await c.login();
  const { commit } = await importCsv(c, 'Business,Phone\nAcme Roofing,0161 496 0555\n');
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  run("UPDATE leads SET number_status = 'valid' WHERE id = ?", leadId);

  const blocked = await c.post('/api/calls/human', { leadId });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.blocks[0].code, 'tps_unchecked');
  assert.equal(blocked.json.blocks[0].overridable, true);

  const ok = await c.post('/api/calls/human', { leadId, override: true });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.callId);
  const audits = all("SELECT * FROM audit_log WHERE action = 'compliance_override'");
  assert.equal(audits.length, 1);
  assert.match(audits[0].details_json, /tps_unchecked/);
});

test('API: outside the window, the server blocks even if the UI would allow it', async () => {
  const c = client(srv.base);
  await c.login();
  const { commit } = await importCsv(c, 'Business,Phone\nNight Owl Ltd,0161 496 0556\n');
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  run("UPDATE leads SET number_status = 'valid', tps_status = 'clear', tps_checked_at = ? WHERE id = ?", new Date().toISOString(), leadId);
  setSetting('calling_window', { days: [], start: '09:00', end: '20:00' });
  try {
    const r = await c.post('/api/calls/human', { leadId });
    assert.equal(r.status, 409);
    assert.equal(r.json.blocks[0].code, 'outside_window');
  } finally {
    setSetting('calling_window', ANY);
  }
});

test('API: AI consent must be explained, is logged, and DNC removes AI mode', async () => {
  const c = client(srv.base);
  await c.login();
  const { commit } = await importCsv(c, 'Business,Phone\nConsent Co,0161 496 0557\n');
  const leadId = one('SELECT id FROM leads WHERE list_id = ?', commit.listId).id;
  assert.equal((await c.post(`/api/leads/${leadId}/consent`, { consent: true })).status, 400);
  const r = await c.post(`/api/leads/${leadId}/consent`, { consent: true, note: 'Replied YES to SMS' });
  assert.equal(r.json.consent_ai_call, 1);
  assert.ok(one("SELECT 1 FROM audit_log WHERE action = 'ai_consent_given'"));
  await c.patch(`/api/leads/${leadId}`, { call_mode: 'ai' });
  await c.post(`/api/leads/${leadId}/dnc`, {});
  const lead2 = (await c.get(`/api/leads/${leadId}`)).json.lead;
  assert.equal(lead2.badge, 'dnc');
  assert.equal(lead2.call_mode, 'human');
});

test('CSRF and auth are required on the browser API', async () => {
  const anon = client(srv.base);
  assert.equal((await anon.get('/api/leads')).status, 401);
  const c = client(srv.base);
  await c.login();
  c.setCsrf('wrong-token-of-the-same-length-000000000000000');
  assert.equal((await c.post('/api/leads/bulk', { listId: 1, action: 'delete' })).status, 403);
  const bad = client(srv.base);
  assert.equal((await bad.login('admin@test.local', 'nope')).status, 401);
});
