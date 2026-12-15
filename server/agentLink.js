// Everything that connects the dialer to YOUR AI agent: HMAC request signing,
// signed stream tokens, the health check, and the TwiML that hands a call over.
import crypto from 'node:crypto';
import { config } from './config.js';
import { agentMode } from './settings.js';
import { run } from './db.js';

const secret = () => config.agent.sharedSecret;
const hmac = (data) => crypto.createHmac('sha256', secret()).update(data).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Signature the agent must send: hex HMAC-SHA256 of `${ts}.${nonce}.${METHOD}.${path}.${rawBody}`
 * with a random nonce in X-Kanyou-Nonce (recommended), or `${ts}.${METHOD}.${path}.${rawBody}` without one.
 */
export function signRequest(method, path, body = '', ts = Math.floor(Date.now() / 1000), nonce = crypto.randomBytes(12).toString('hex')) {
  const base = nonce ? `${ts}.${nonce}.` : `${ts}.`;
  return { ts: String(ts), nonce: nonce || '', signature: hmac(`${base}${method.toUpperCase()}.${path}.${body}`) };
}

/** Express middleware for /api/agent/* — rejects unsigned, stale or tampered requests. */
export function verifyAgent(req, res, next) {
  if (!secret()) return res.status(503).json({ error: 'AI_AGENT_SHARED_SECRET is not set on the dialer.' });
  const ts = Number(req.get('x-kanyou-timestamp'));
  const sig = req.get('x-kanyou-signature') || '';
  if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) return res.status(401).json({ error: 'Missing or stale timestamp' });
  const raw = req.rawBody ? req.rawBody.toString('utf8') : '';
  const nonce = String(req.get('x-kanyou-nonce') || '').slice(0, 100);
  const expected = hmac(`${ts}.${nonce ? `${nonce}.` : ''}${req.method}.${req.originalUrl}.${raw}`);
  if (!safeEqual(sig, expected)) return res.status(401).json({ error: 'Bad signature' });
  // Replay protection for writes: each nonce (or, without one, each signature) is accepted
  // once within the 5-minute window. GETs are read-only and may legitimately repeat.
  if (req.method === 'GET') return next();
  const t = Date.now();
  if (t - lastNoncePurge > 60_000) { run('DELETE FROM agent_nonces WHERE expires_at < ?', t); lastNoncePurge = t; }
  if (run('INSERT OR IGNORE INTO agent_nonces (sig, expires_at) VALUES (?, ?)', nonce ? `n:${nonce}` : sig, t + 600_000).changes !== 1) {
    return res.status(409).json({ error: 'Replayed request' });
  }
  next();
}
let lastNoncePurge = 0;

/** Short-lived token passed to the agent as a Stream <Parameter> so it can trust the WebSocket. */
export function streamToken(callId, ttlSec = 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `${exp}.${hmac(`stream.${callId}.${exp}`)}`;
}

export function verifyStreamToken(callId, token) {
  const [exp, sig] = String(token || '').split('.');
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, hmac(`stream.${callId}.${exp}`));
}

let lastHealth = { ok: false, at: 0, detail: 'not checked' };

export async function agentHealth({ maxAgeMs = 5000 } = {}) {
  if (config.demoMode) return { ok: true, at: Date.now(), detail: { demo: true, providers: { stt: 'simulated', llm: 'simulated', tts: 'simulated' } } };
  if (Date.now() - lastHealth.at < maxAgeMs) return lastHealth;
  if (!config.agent.healthUrl) {
    lastHealth = { ok: false, at: Date.now(), detail: 'AI_AGENT_HEALTH_URL is not set' };
    return lastHealth;
  }
  try {
    const r = await fetch(config.agent.healthUrl, { signal: AbortSignal.timeout(3000) });
    const body = await r.json().catch(() => ({}));
    const why = body.problems?.length ? `Agent not ready: ${body.problems.join(', ')} (Settings → API keys)` : `HTTP ${r.status}`;
    lastHealth = { ok: r.ok && body.ok !== false, at: Date.now(), detail: r.ok ? body : why };
  } catch (e) {
    lastHealth = { ok: false, at: Date.now(), detail: e.name === 'TimeoutError' ? 'timed out' : e.message };
  }
  return lastHealth;
}

const clip = (v, n = 500) => String(v ?? '').slice(0, n);

/** Add <Connect><Stream> or <Dial><Sip> to a VoiceResponse, handing the call to the agent. */
export function connectToAgent(response, { call, lead, answeredBy = '', direction = 'outbound', firstMessage = '' }) {
  const params = {
    callId: String(call.id),
    leadId: String(lead?.id ?? ''),
    business: clip(lead?.business, 200),
    contactName: clip(lead?.contact_name, 100),
    reviews: String(lead?.reviews ?? ''),
    previewUrl: clip(lead?.preview_url, 300),
    script: clip(firstMessage, 500),
    answeredBy: answeredBy || '',
    direction,
    token: streamToken(call.id),
  };

  if (agentMode() === 'sip') {
    if (!config.agent.sipUri) throw new Error('AI_AGENT_SIP_URI is not set');
    const headers = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v) headers.set(`X-${k[0].toUpperCase()}${k.slice(1)}`, v.replace(/[\r\n]/g, ' '));
    }
    const sep = config.agent.sipUri.includes('?') ? '&' : '?';
    response.dial({ answerOnBridge: true }).sip(`${config.agent.sipUri}${sep}${headers.toString()}`);
    return;
  }

  if (!config.agent.wsUrl) throw new Error('AI_AGENT_WS_URL is not set');
  const stream = response.connect().stream({ url: config.agent.wsUrl, name: `call-${call.id}` });
  for (const [name, value] of Object.entries(params)) {
    if (value !== '') stream.parameter({ name, value });
  }
}
