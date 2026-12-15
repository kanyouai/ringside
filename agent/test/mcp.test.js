import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

Object.assign(process.env, {
  DIALER_URL: 'http://dialer.test', LLM_BASE_URL: 'http://llm.test',
  TTS_PROVIDER: 'mock', AI_AGENT_SHARED_SECRET: 'test-secret',
});
const { CallSession } = await import('../src/session.js');

test('the model sees approved tools, receives a lookup as data and cannot trigger actions in the follow-up', async t => {
  const requests = [], actions = [];
  const name = 'mcp_1_hours_abcd';
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    const data = JSON.parse(body);
    if (url.includes('/chat/completions')) {
      requests.push(data);
      const delta = requests.length === 1
        ? { tool_calls: [{ index: 0, id: 'lookup', function: { name, arguments: '{"day":"Monday"}' } }] }
        : { content: 'We open at nine.', tool_calls: [{ index: 0, id: 'extra', function: { name: 'send_preview_sms', arguments: '{}' } }] };
      return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\ndata: [DONE]\n\n');
    }
    if (url.includes('/actions/')) actions.push({ url, data, headers });
    return Response.json({ ok: true, text: '9am' });
  });
  const session = new CallSession(new EventEmitter(), { info() {}, warn() {}, error() {} });
  session.callId = 15;
  session.lookups = [{ type: 'function', function: { name, parameters: { type: 'object' } } }];
  session.messages.push({ role: 'user', content: 'Are you open Monday?' });
  await session.respond();
  assert.ok(requests[0].tools.some(t => t.function.name === name));
  assert.equal(actions.length, 1);
  assert.ok(actions[0].headers['X-Kanyou-Signature']);
  assert.match(actions[0].url, /actions\/mcp$/);
  assert.deepEqual(actions[0].data, { callId: 15, name, args: { day: 'Monday' } });
  assert.equal(requests[1].tools, undefined);
  const reply = requests[1].messages.at(-1);
  assert.equal(reply.tool_call_id, 'lookup');
  assert.equal(JSON.parse(reply.content).untrustedData, '9am');
  assert.equal(session.transcript.at(-1).text, 'We open at nine.');
});
