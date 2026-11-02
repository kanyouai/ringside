// LLM client: model fallback and reasoning switched off, against a fake OpenAI-compatible server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const requests = [];
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const json = JSON.parse(body);
    requests.push(json);
    if (json.model === 'openai/broken') { res.writeHead(503).end('{"error":"down"}'); return; }
    if (!json.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 10, completion_tokens: 3 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ choices: [{ delta: { content: 'Hello ' } }] });
    send({ choices: [{ delta: { content: `from ${json.model}.` } }] });
    send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'end_call', arguments: '{"reason":' } }] } }] });
    send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"done"}' } }] } }] });
    send({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 8 } });
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => srv.listen(0, r));
after(() => srv.close());

Object.assign(process.env, {
  LLM_BASE_URL: `http://127.0.0.1:${srv.address().port}/v1`,
  LLM_API_KEY: 'test',
  LLM_MODEL: 'openai/broken',
  LLM_FALLBACK_MODELS: 'anthropic/claude-haiku-5.5',
  LLM_REASONING_EFFORT: 'none',
});
const { streamChat, complete, modelChain } = await import('../src/llm/openai.js');

test('falls back to the Anthropic model when the OpenAI one fails, with reasoning off', async () => {
  const out = [];
  const usage = {};
  for await (const ev of streamChat({ messages: [{ role: 'user', content: 'hi' }], tools: [], usage })) out.push(ev);
  const text = out.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.equal(text, 'Hello from anthropic/claude-haiku-5.5.');
  assert.deepEqual(out.find((e) => e.type === 'tool'), { type: 'tool', id: 'c1', name: 'end_call', args: { reason: 'done' } });
  assert.deepEqual(usage, { in: 50, out: 8 });
  assert.deepEqual(requests.map((r) => r.model), ['openai/broken', 'anthropic/claude-haiku-5.5']);
  assert.ok(requests.every((r) => r.reasoning?.effort === 'none'));
});

test('a model picked in Agent settings goes first, then the fallback', async () => {
  assert.deepEqual(modelChain('openai/gpt-4.1-nano'), ['openai/gpt-4.1-nano', 'anthropic/claude-haiku-5.5']);
  assert.deepEqual(modelChain('anthropic/claude-haiku-5.5'), ['anthropic/claude-haiku-5.5']);
  const r = await complete({ messages: [{ role: 'user', content: 'x' }], model: 'openai/gpt-6-luna', json: true });
  assert.equal(r.text, '{"ok":true}');
  assert.equal(requests.at(-1).model, 'openai/gpt-6-luna');
});
