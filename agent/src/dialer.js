// Signed client for the Kanyou Dialer agent API (see AGENT_API.md).
import crypto from 'node:crypto';
import { config } from './config.js';

export function sign(method, path, body) {
  const ts = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', config.sharedSecret).update(`${ts}.${method}.${path}.${body}`).digest('hex');
  return { 'X-Kanyou-Timestamp': String(ts), 'X-Kanyou-Signature': signature };
}

async function call(method, path, payload) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const res = await fetch(config.dialerUrl + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...sign(method, path, body) },
    body: method === 'GET' ? undefined : body,
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Dialer ${method} ${path} → ${res.status} ${data.error || ''}`);
  return data;
}

export const dialer = {
  context: (callId) => call('GET', `/api/agent/lead/${callId}`),
  event: (callId, type, extra = {}) => call('POST', '/api/agent/event', { callId, type, ...extra }).catch((e) => console.warn(`[dialer] event failed: ${e.message}`)),
  result: (payload) => call('POST', '/api/agent/result', payload),
  sendSms: (callId) => call('POST', '/api/agent/actions/send-sms', { callId }),
  transfer: (callId) => call('POST', '/api/agent/actions/transfer', { callId }),
  hangup: (callId) => call('POST', '/api/agent/actions/hangup', { callId }),
};

/** Verify the stream token the dialer put in the <Stream> parameters. */
export function verifyStreamToken(callId, token) {
  const [exp, sig] = String(token || '').split('.');
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const expected = crypto.createHmac('sha256', config.sharedSecret).update(`stream.${callId}.${exp}`).digest('hex');
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
