// End-to-end: fake Twilio WebSocket + fake dialer, mock STT/LLM/TTS.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import WebSocket from 'ws';

const SECRET = 'agent-test-secret';

// ── Fake dialer: verifies HMAC and records everything ──
const seen = { events: [], results: [], actions: [], badSig: 0, nonces: new Set() };
const dialerSrv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const ts = req.headers['x-kanyou-timestamp'];
    const nonce = req.headers['x-kanyou-nonce'];
    const expected = crypto.createHmac('sha256', SECRET).update(`${ts}.${nonce}.${req.method}.${req.url}.${body}`).digest('hex');
    if (!nonce || req.headers['x-kanyou-signature'] !== expected) { seen.badSig++; res.writeHead(401).end('{}'); return; }
    if (seen.nonces.has(nonce)) { seen.badSig++; res.writeHead(409).end('{}'); return; }
    seen.nonces.add(nonce);
    const json = body ? JSON.parse(body) : {};
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url.startsWith('/api/agent/lead/')) {
      return res.end(JSON.stringify({
        call: { id: 7, direction: 'outbound' },
        lead: { business: 'Test Plumbing', contactName: 'Dave', reviews: 57, previewUrl: 'https://p.example' },
        settings: { systemPrompt: 'You are a test agent.', firstMessage: 'Hi Dave, I am an AI assistant calling for Test Studio.', maxCallSeconds: 60, voicemailAction: 'hangup', businessName: 'Test Studio' },
      }));
    }
    if (req.url === '/api/agent/event') seen.events.push(json);
    else if (req.url === '/api/agent/result') seen.results.push(json);
    else seen.actions.push({ url: req.url, ...json });
    res.end(JSON.stringify(req.url.endsWith('/transfer') ? { transferred: false, callbackAt: '2030-01-01T10:00:00Z' } : { ok: true }));
  });
});
await new Promise((r) => dialerSrv.listen(0, r));

Object.assign(process.env, {
  AI_AGENT_SHARED_SECRET: SECRET,
  DIALER_URL: `http://127.0.0.1:${dialerSrv.address().port}`,
  STT_PROVIDER: 'mock', LLM_BASE_URL: 'mock', LLM_API_KEY: 'x', TTS_PROVIDER: 'mock',
  MOCK_STT_SCRIPT: 'Yes please send it|Thanks bye',
  FILLER_AFTER_MS: '5000',
});
const { createAgentServer } = await import('../src/server.js');
const { mulawToPcm16, pcm16ToMulaw, resample, parseWav, buildWav } = await import('../src/audio.js');
const agent = createAgentServer({ log: { info() {}, warn() {}, error: console.error } });
await new Promise((r) => agent.listen(0, r));
after(() => { agent.close(); dialerSrv.close(); });

const token = (callId) => {
  const exp = Math.floor(Date.now() / 1000) + 600;
  return `${exp}.${crypto.createHmac('sha256', SECRET).update(`stream.${callId}.${exp}`).digest('hex')}`;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (loud) => {
  const pcm = new Int16Array(160);
  for (let i = 0; i < 160; i++) pcm[i] = loud ? Math.sin(i / 3) * 12000 : 0;
  return pcm16ToMulaw(pcm).toString('base64');
};

/** Fake Twilio side of a Media Stream. */
function twilio(callId, tok = token(callId), echo = 50) {
  const ws = new WebSocket(`ws://127.0.0.1:${agent.address().port}/twilio-stream`);
  const got = { media: 0, marks: [], clears: 0, closed: false };
  let echoDelay = echo;
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.event === 'media') got.media++;
    if (m.event === 'clear') got.clears++;
    if (m.event === 'mark') { got.marks.push(m.mark.name); setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ event: 'mark', streamSid: 'MZ1', mark: m.mark })), echoDelay); }
  });
  ws.on('close', () => { got.closed = true; });
  const open = new Promise((r) => ws.on('open', r)).then(() => {
    ws.send(JSON.stringify({ event: 'connected' }));
    ws.send(JSON.stringify({ event: 'start', start: { streamSid: 'MZ1', callSid: 'CA1', customParameters: { callId: String(callId), token: tok } } }));
  });
  const speak = async (ms, loud = true) => { for (let t = 0; t < ms; t += 20) { ws.send(JSON.stringify({ event: 'media', media: { track: 'inbound', payload: frame(loud) } })); await wait(2); } };
  return { ws, got, open, speak, setEcho: (ms) => { echoDelay = ms; } };
}

async function until(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(20); }
  return false;
}

test('μ-law round trip, resampling and WAV parsing', () => {
  const pcm = new Int16Array(800).map((_, i) => Math.round(Math.sin(i / 10) * 10000));
  const back = mulawToPcm16(pcm16ToMulaw(pcm));
  const maxErr = Math.max(...pcm.map((v, i) => Math.abs(v - back[i])));
  assert.ok(maxErr < 400, `μ-law error ${maxErr}`);
  assert.equal(resample(new Int16Array(24000), 24000, 8000).length, 8000);
  const wav = parseWav(buildWav(pcm, 22050));
  assert.equal(wav.sampleRate, 22050);
  assert.equal(wav.pcm.length, 800);
});

test('rejects a stream without a valid signed token', async () => {
  const t = twilio(5, 'bogus.token');
  await t.open;
  assert.ok(await until(() => t.got.closed));
  assert.equal(t.got.media, 0);
});

test('full call: greets, barge-in clears audio, answers, uses tools, hangs up, posts result', async () => {
  const t = twilio(7, token(7), 3000); // marks echo back only after "playback", like Twilio
  await t.open;
  // First message is spoken.
  assert.ok(await until(() => t.got.media > 0), 'agent should speak the first message');

  // Hold the playback "mark" so the agent is still speaking, then talk over it.
  // Still "playing" the greeting: talk over it.
  await t.speak(200);
  assert.ok(await until(() => t.got.clears > 0), 'barge-in should send a clear event');
  t.setEcho(30);
  await t.speak(300, false); // silence → utterance 1: "Yes please send it"

  assert.ok(await until(() => seen.actions.some((a) => a.url.endsWith('/send-sms'))), 'agent should ask the dialer to send the SMS');
  assert.ok(await until(() => seen.events.some((e) => e.type === 'transcript_final' && e.speaker === 'agent' && /text the link/.test(e.text))));

  await wait(300);
  await t.speak(200);
  await t.speak(400, false); // utterance 2: "Thanks bye" → end_call
  assert.ok(await until(() => seen.actions.some((a) => a.url.endsWith('/hangup')), 6000), 'agent should hang up via the dialer');

  t.ws.send(JSON.stringify({ event: 'stop', streamSid: 'MZ1' }));
  assert.ok(await until(() => seen.results.length === 1, 6000), 'result should be posted');
  const r = seen.results[0];
  assert.equal(r.callId, 7);
  assert.equal(r.outcome, 'interested');
  assert.equal(r.interested, true);
  assert.ok(r.transcript.length >= 4);
  assert.match(r.transcript[0].text, /AI assistant calling for Test Studio/);
  assert.ok(r.latency_ms.length >= 1, 'latency is measured per turn');
  assert.ok(r.latency_ms.every((ms) => ms < 1000), `latency under 1s with mock providers: ${r.latency_ms}`);
  assert.ok(typeof r.cost_estimate === 'number');
  assert.equal(seen.badSig, 0, 'every request to the dialer is correctly signed');
});

test('health endpoint reports providers and latency', async () => {
  const res = await fetch(`http://127.0.0.1:${agent.address().port}/health`);
  const h = await res.json();
  assert.equal(h.ok, true);
  assert.equal(h.providers.stt, 'mock');
  assert.ok(h.latencyMs.turns >= 1);
});
