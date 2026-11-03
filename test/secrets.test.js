import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, client, agentReq } from './helpers.js';
import { all, one } from '../server/db.js';
import { config } from '../server/config.js';
import { createUser } from '../server/users.js';

const srv = await startServer();
after(() => srv.close());

test('API keys are encrypted at rest, masked in the UI, and used immediately', async () => {
  const c = client(srv.base);
  await c.login();
  const r = await c.put('/api/secrets', { TWILIO_AUTH_TOKEN: 'new-token-abcd1234', LLM_API_KEY: 'sk-or-v1-secretvalue9999', LLM_MODEL: 'openai/gpt-6-luna' });
  assert.equal(r.status, 200, r.text);

  const row = one("SELECT value_enc FROM secrets WHERE key = 'LLM_API_KEY'");
  assert.ok(row && !row.value_enc.includes('secretvalue'), 'stored encrypted, not in plain text');

  const ui = (await c.get('/api/secrets')).json;
  assert.ok(!JSON.stringify(ui).includes('secretvalue'), 'full secret never sent to the browser');
  const llm = ui.find((f) => f.key === 'LLM_API_KEY');
  assert.equal(llm.masked, '••••9999');
  assert.equal(llm.source, 'app');
  assert.equal(ui.find((f) => f.key === 'LLM_MODEL').value, 'openai/gpt-6-luna');

  // The server uses the new token straight away (no restart).
  assert.equal(config.twilio.authToken, 'new-token-abcd1234');

  // Clearing falls back to .env.
  await c.put('/api/secrets', { TWILIO_AUTH_TOKEN: null });
  assert.equal(config.twilio.authToken, 'test-auth-token');
  assert.ok(all('SELECT id FROM audit_log WHERE action = ?', 'api_keys_changed').length >= 2);
  assert.ok(!all('SELECT details_json FROM audit_log').some((a) => a.details_json.includes('secretvalue')), 'audit log holds key names only');
});

test('bad values are rejected; callers (non-admins) cannot read or change keys', async () => {
  const c = client(srv.base);
  await c.login();
  assert.equal((await c.put('/api/secrets', { STT_PROVIDER: 'siri' })).status, 400);
  assert.equal((await c.put('/api/secrets', { NOT_A_KEY: 'x' })).status, 400);

  createUser('caller@test.local', 'caller-password-1', 'caller');
  const u = client(srv.base);
  await u.login('caller@test.local', 'caller-password-1');
  assert.equal((await u.get('/api/secrets')).status, 403);
  assert.equal((await u.put('/api/secrets', { LLM_API_KEY: 'x' })).status, 403);
});

test('the agent fetches its provider keys over the signed agent API', async () => {
  const c = client(srv.base);
  await c.login();
  await c.put('/api/secrets', { LLM_API_KEY: 'sk-or-v1-agentkey', TTS_VOICE_ID: 'voice-123', STT_PROVIDER: 'deepgram' });
  const r = await agentReq(srv.base, 'GET', '/api/agent/config');
  assert.equal(r.status, 200);
  assert.equal(r.json.LLM_API_KEY, 'sk-or-v1-agentkey');
  assert.equal(r.json.TTS_VOICE_ID, 'voice-123');
  assert.equal(r.json.TWILIO_AUTH_TOKEN, undefined, 'Twilio secrets are not shared with the agent');
  assert.equal((await fetch(`${srv.base}/api/agent/config`)).status, 401, 'unsigned requests are refused');
});
