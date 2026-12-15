// Small UI toolkit: escaped HTML templates, icons, toasts, modals, drawers, badges.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));

/** Tagged template: interpolations are escaped unless wrapped in raw(); arrays are joined. */
export function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => {
    if (v instanceof Raw) out += v.s;
    else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('');
    else if (v === false || v === null || v === undefined) out += '';
    else out += esc(v);
    out += strings[i + 1];
  });
  return raw(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Delegate clicks on [data-act] inside root to handlers[act](el, event). */
export function onAct(root, handlers, type = 'click') {
  root.addEventListener(type, (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !root.contains(el)) return;
    const fn = handlers[el.dataset.act];
    if (fn) { if (type === 'click' && el.tagName === 'A' && !el.dataset.allowDefault) e.preventDefault(); fn(el, e); }
  });
}

// ── Icons (24px stroke icons) ─────────────────────────────
const P = {
  wave: '<path stroke-width="2.6" d="M3 10v4M7.5 6v12M12 3v18M16.5 7v10M21 10v4"/>',
  skills: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4ZM20 2v4m-2-2h4"/>',
  plug: '<path d="m15 2 2 2-4 4m7-1 2 2m-2-2-4 4M9 6l9 9M10 7l-3 3a5 5 0 0 0 7 7l3-3M7 17l-5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  setup: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 4a4 4 0 0 1 0 8m2 3q4 1 4 6"/>',
  campaign: '<path d="M3 10h4l13-6v16L7 14H3zM7 10v4l2 7H6l-2-7"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h1"/>',
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  lists: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  phoneOff: '<path d="M10.7 13.3a11 11 0 0 0 2.8 2.2L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 6.6 15.4M4.2 11.6A16 16 0 0 1 3 6a2 2 0 0 1 2-2h4l2 5-2.5 1.5"/><path d="M22 2 2 22"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13v1M15 13v1M2 14h2M20 14h2"/><circle cx="12" cy="3.5" r="1"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4"/>',
  micOff: '<path d="M2 2l20 20M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.9-.6M17 16.9A7 7 0 0 1 5 11v-1M19 10v1a7 7 0 0 1-.1 1.3M12 18v4"/>',
  skip: '<path d="m5 4 10 8-10 8V4zM19 5v14"/>',
  grid: '<circle cx="5" cy="5" r="1.4"/><circle cx="12" cy="5" r="1.4"/><circle cx="19" cy="5" r="1.4"/><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/><circle cx="5" cy="19" r="1.4"/><circle cx="12" cy="19" r="1.4"/><circle cx="19" cy="19" r="1.4"/>',
  sms: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  play: '<path d="m6 4 14 8-14 8z"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  headset: '<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M21 15a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2zM3 15a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2zM18 17v1a3 3 0 0 1-3 3h-3"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12A9 9 0 0 1 18.5 5.8L21 8M21 3v5h-5M3 21v-5h5"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  incoming: '<path d="M16 2v6h6M22 2l-6 6"/><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
};
export const icon = (name, cls = '') => raw(`<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`);

// ── Toasts ────────────────────────────────────────────────
export function toast(message, { type = 'info', ms = 3500, action } = {}) {
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.innerHTML = html`<span>${message}</span>${action ? html`<button class="btn sm">${action.label}</button>` : ''}`;
  if (action) t.querySelector('button').onclick = () => { action.fn(); t.remove(); };
  box.append(t);
  setTimeout(() => t.remove(), ms);
}
export const toastError = (e) => toast(e?.message || String(e), { type: 'error', ms: 6000 });

// ── Modal ─────────────────────────────────────────────────
/**
 * openModal({ title, sub, body, foot, size, onMount, drawer })
 * body/foot are html`` values. onMount(el, close) wires events. Returns { el, close }.
 */
export function openModal({ title, sub, body, foot, size = '', onMount, drawer = false, onClose }) {
  const overlay = document.createElement('div');
  overlay.className = `overlay${drawer ? ' drawer-overlay' : ''}`;
  overlay.innerHTML = drawer
    ? html`<aside class="drawer" role="dialog" aria-modal="true">
        <div class="drawer-head row between"><div class="grow">${title ? html`<h2>${title}</h2>` : ''}${sub ? html`<p class="muted small">${sub}</p>` : ''}</div>
        <button class="btn ghost icon" data-close aria-label="Close">${icon('x')}</button></div>
        <div class="drawer-body">${body || ''}</div></aside>`
    : html`<div class="modal ${size}" role="dialog" aria-modal="true">
        <div class="modal-head"><div><h2>${title}</h2>${sub ? html`<p>${sub}</p>` : ''}</div>
        <button class="btn ghost icon sm" data-close aria-label="Close">${icon('x')}</button></div>
        <div class="modal-body">${body || ''}</div>
        ${foot ? html`<div class="modal-foot">${foot}</div>` : ''}</div>`;
  document.body.append(overlay);
  const prevFocus = document.activeElement;
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    prevFocus?.focus?.();
    onClose?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  const el = overlay.firstElementChild;
  onMount?.(el, close);
  // Drawers are mostly for reading: focus the close button so the content starts at the top.
  setTimeout(() => (drawer ? el.querySelector('[data-close]') : el.querySelector('[autofocus], input:not([type=hidden]), textarea, select'))?.focus(), 30);
  return { el, close };
}

export function confirmDialog({ title, message, confirm = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    openModal({
      title, body: html`<p class="ink-2">${message}</p>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${confirm}</button>`,
      onMount: (el, close) => el.querySelector('[data-ok]').addEventListener('click', () => { done = true; close(); resolve(true); }),
      onClose: () => { if (!done) resolve(false); },
    });
  });
}

// ── Badges & labels ───────────────────────────────────────
export const BADGES = {
  ready: 'Ready', needs_tps: 'Needs TPS check', invalid: 'Invalid', dnc: 'Do not call',
  called: 'Called', interested: 'Interested', checking: 'Checking…',
};
export const badge = (b) => html`<span class="badge ${b}">${BADGES[b] || b}</span>`;
export const modeBadge = (m) => html`<span class="badge plain mode-${m}">${m === 'ai' ? 'AI' : 'Human'}</span>`;

export const OUTCOMES = [
  { key: 'no_answer', label: 'No answer' },
  { key: 'voicemail', label: 'Voicemail' },
  { key: 'busy', label: 'Busy' },
  { key: 'wrong_number', label: 'Wrong number', tone: 'bad' },
  { key: 'not_interested', label: 'Not interested' },
  { key: 'callback', label: 'Call back later' },
  { key: 'interested', label: 'Interested – send follow-up', tone: 'good' },
  { key: 'meeting_booked', label: 'Meeting booked', tone: 'good' },
  { key: 'dnc', label: 'Do not call', tone: 'bad' },
];
const EXTRA = { missed: 'Missed inbound', failed: 'Failed', meeting_requested: 'Meeting requested (to confirm)' };
export const outcomeLabel = (k) => OUTCOMES.find((o) => o.key === k)?.label || EXTRA[k] || (k ? k.replace(/_/g, ' ') : '—');
const GOOD = ['interested', 'meeting_booked', 'meeting_requested'];
export const outcomeTag = (k) => (k ? html`<span class="badge plain ${GOOD.includes(k) ? 'ready' : k === 'dnc' || k === 'wrong_number' ? 'invalid' : k === 'callback' ? 'needs_tps' : ''}">${outcomeLabel(k)}</span>` : html`<span class="muted">—</span>`);

/** Who decided the business outcome. AI outcomes are inferences, not confirmed facts. */
export const sourceTag = (src) => (src === 'ai' ? html`<span class="badge plain src-ai" title="The AI inferred this from the conversation. Check the transcript before relying on it.">AI-inferred</span>`
  : src === 'human' ? html`<span class="badge plain" title="Set by a person">Set by a person</span>`
    : src === 'system' ? html`<span class="badge plain" title="Set automatically from the call status">Automatic</span>` : '');

/** Telephony status: what happened on the phone line (separate from the business outcome). */
export const CALL_STATUS = {
  prepared: 'Not connected', queued: 'Queued', initiated: 'Dialing', ringing: 'Ringing', 'in-progress': 'In progress',
  completed: 'Completed', busy: 'Busy', 'no-answer': 'No answer', failed: 'Failed', canceled: 'Canceled', needs_review: 'Needs review',
};
export const LIVE_STATUSES = ['queued', 'initiated', 'ringing', 'in-progress'];
export const statusTag = (s) => html`<span class="badge plain ${s === 'needs_review' ? 'needs_tps' : s === 'failed' ? 'invalid' : ''}">${LIVE_STATUSES.includes(s) ? html`<span class="dot live"></span>` : ''}${CALL_STATUS[s] || s}</span>`;

export const LEAD_STATUS = {
  new: 'New', called: 'Called', callback: 'Call back', interested: 'Interested', meeting: 'Meeting booked',
  not_interested: 'Not interested', wrong_number: 'Wrong number', dnc: 'Do not call',
};

export const money = (n, cur = 'USD') => new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(n || 0);
export const int = (n) => new Intl.NumberFormat('en-GB').format(n || 0);
export const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');

/** Debounce helper for autosave. */
export function debounce(fn, ms = 600) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

const templateVars = (lead) => ({
  business: lead?.business || 'your business', name: lead?.contact_name || 'there', contactName: lead?.contact_name || 'there',
  reviews: lead?.reviews ?? '?', preview: lead?.preview_url || '[preview link]', previewUrl: lead?.preview_url || '[preview link]',
  city: lead?.city || '', niche: lead?.niche || '', website: lead?.website || '', rating: lead?.rating ?? '',
});

/** Plain-text fill, for SMS bodies. */
export function fillText(text, lead) {
  const map = templateVars(lead);
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in map ? String(map[k]) : m));
}

/** Fill {business} {name} {reviews} {preview} … as HTML; highlight=true wraps values in <mark>. */
export function fillTemplate(text, lead, highlight = false) {
  const map = templateVars(lead);
  const parts = String(text || '').split(/(\{\w+\})/g);
  return raw(parts.map((p) => {
    const m = /^\{(\w+)\}$/.exec(p);
    if (m && m[1] in map) return highlight ? `<mark>${esc(map[m[1]])}</mark>` : esc(map[m[1]]);
    return esc(p);
  }).join(''));
}
