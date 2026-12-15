// Shared test setup: in-memory DB, fake Twilio, a stub agent health server,
// and a cookie-jar HTTP client that handles login + CSRF.
import http from 'node:http';

Object.assign(process.env, {
  NODE_ENV: 'test',
  BCRYPT_ROUNDS: '4',
  APP_URL: 'https://dialer.test',
  ADMIN_EMAIL: 'admin@test.local',
  ADMIN_PASSWORD: 'test-password-123',
  SESSION_SECRET: 'test-session-secret-0123456789',
  TWILIO_ACCOUNT_SID: 'ACtest',
  TWILIO_AUTH_TOKEN: 'test-auth-token',
  TWILIO_API_KEY_SID: 'SKtest',
  TWILIO_API_KEY_SECRET: 'test-key-secret',
  TWILIO_TWIML_APP_SID: 'APtest',
  TWILIO_CALLER_ID: '+447700900000',
  TWILIO_VALIDATE_SIGNATURE: 'true',
  AI_AGENT_MODE: 'stream',
  AI_AGENT_WS_URL: 'wss://agent.test/twilio-stream',
  AI_AGENT_SHARED_SECRET: 'test-agent-secret',
  DEFAULT_TIMEZONE: 'Europe/London',
  DATA_DIR: './data/test-tmp',
});

// Stub agent health endpoint whose answer the tests can flip.
export const agentState = { healthy: true, delayMs: 0, onCheck: null };
const healthServer = http.createServer((req, res) => {
  agentState.onCheck?.();
  setTimeout(() => {
    res.writeHead(agentState.healthy ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: agentState.healthy }));
  }, agentState.delayMs);
});
await new Promise((r) => healthServer.listen(0, r));
process.env.AI_AGENT_HEALTH_URL = `http://127.0.0.1:${healthServer.address().port}/health`;
healthServer.unref();

const { createApp } = await import('../server/app.js');
const { ensureAdmin } = await import('../server/users.js');
const { setTwilioClient } = await import('../server/twilio.js');
const { registerLookupJobs } = await import('../server/leads.js');
const { registerCallJobs } = await import('../server/calls.js');
const { setSetting } = await import('../server/settings.js');

ensureAdmin();
registerLookupJobs();
registerCallJobs();
// Tests run at any hour: open the calling window fully unless a test narrows it.
setSetting('calling_window', { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' });
// Many test calls stay "live" in the fake network; per-campaign limits are what most tests check.
setSetting('max_concurrent_ai_calls', 20);

/** Fake Twilio REST client that records every call. */
export const twilioLog = [];
let sidCounter = 0;
export const fakeTwilio = {
  calls: Object.assign(
    (sid) => ({ update: async (opts) => { twilioLog.push({ op: 'calls.update', sid, opts }); return { sid }; } }),
    { create: async (opts) => { twilioLog.push({ op: 'calls.create', opts }); return { sid: `CA${++sidCounter}` }; } },
  ),
  messages: { create: async (opts) => { twilioLog.push({ op: 'messages.create', opts }); return { sid: `SM${++sidCounter}`, status: 'queued' }; } },
  lookups: { v2: { phoneNumbers: (n) => ({ fetch: async () => ({ valid: true, nationalFormat: n, countryCode: 'GB', validationErrors: [] }) }) } },
  recordings: (sid) => ({ remove: async () => { twilioLog.push({ op: 'recordings.remove', sid }); } }),
};
setTwilioClient(fakeTwilio);

export async function startServer() {
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** HTTP client with a cookie jar and automatic CSRF header. */
export function client(base) {
  let cookie = '';
  let csrf = '';
  async function req(method, path, body, { form, headers = {} } = {}) {
    // Caddy terminates TLS in production and sets this header; mimic it.
    const h = { cookie, 'x-forwarded-proto': 'https', ...headers };
    if (method !== 'GET' && csrf) h['x-csrf-token'] = csrf;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.getSetCookie?.() || [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  }
  return {
    req,
    get: (p) => req('GET', p),
    post: (p, b, o) => req('POST', p, b, o),
    patch: (p, b) => req('PATCH', p, b),
    put: (p, b) => req('PUT', p, b),
    async login(email = 'admin@test.local', password = 'test-password-123') {
      csrf = (await req('GET', '/api/session')).json.csrf;
      const r = await req('POST', '/api/login', { email, password });
      if (r.json?.csrf) csrf = r.json.csrf;
      return r;
    },
    setCsrf(v) { csrf = v; },
  };
}

/** Sign a Twilio webhook the same way Twilio does. */
export async function twilioPost(base, path, params) {
  const twilio = (await import('twilio')).default;
  const url = `https://dialer.test${path}`;
  const sig = twilio.getExpectedTwilioSignature('test-auth-token', url, params);
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, text: await res.text() };
}

/** Sign an agent request (see AGENT_API.md). */
export async function agentReq(base, method, path, body) {
  const { signRequest } = await import('../server/agentLink.js');
  const raw = body === undefined ? '' : JSON.stringify(body);
  const { ts, signature, nonce } = signRequest(method, path, raw);
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-kanyou-timestamp': ts, 'x-kanyou-signature': signature, 'x-kanyou-nonce': nonce },
    body: method === 'GET' ? undefined : raw,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

export async function importCsv(c, csv, { name = 'Test', defaultCountry = 'GB', mapping } = {}) {
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'leads.csv');
  const prev = await c.post('/api/import/preview', undefined, { form });
  if (prev.status !== 200) throw new Error(prev.text);
  const commit = await c.post('/api/import/commit', { uploadId: prev.json.uploadId, mapping: mapping || prev.json.mapping, name, defaultCountry });
  return { preview: prev.json, commit: commit.json, status: commit.status };
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
