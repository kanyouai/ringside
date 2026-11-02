import { insert, now } from './db.js';

const SECRET_KEYS = /pass|secret|token|key|auth/i;

function scrub(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SECRET_KEYS.test(k) ? '[redacted]' : typeof v === 'object' ? scrub(v) : v;
  }
  return out;
}

export function audit(userId, action, details = {}) {
  insert('audit_log', {
    user_id: userId ?? null,
    action,
    details_json: JSON.stringify(scrub(details)),
    created_at: now(),
  });
}
