import { get, post, setCsrf } from './api.js';
import { html, icon, $, toast, toastError, openModal } from './ui.js';
import { phone, subscribe, initPhone, hangup, toggleMute, acceptIncoming, rejectIncoming, isLive } from './phone.js';
import { duration } from './time.js';

const app = document.getElementById('app');
export const session = { user: null };

// ── Live events (SSE) ─────────────────────────────────────
const bus = new EventTarget();
/** Subscribe to a server event type. Returns an unsubscribe function. */
export function on(type, fn) {
  const h = (e) => fn(e.detail);
  bus.addEventListener(type, h);
  return () => bus.removeEventListener(type, h);
}
let es = null;
function connectEvents() {
  es?.close();
  es = new EventSource('/api/events');
  for (const t of ['call_update', 'agent_event', 'lookup_progress', 'campaign', 'takeover', 'sms_sent']) {
    es.addEventListener(t, (e) => bus.dispatchEvent(new CustomEvent(t, { detail: JSON.parse(e.data) })));
  }
}

// ── Theme ─────────────────────────────────────────────────
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  if (t) return t;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('kd-theme', next); } catch { /* private mode */ }
  renderShellBits();
}

// ── Routes ────────────────────────────────────────────────
const NAV = [
  { href: '#/', label: 'Dashboard', icon: 'dashboard', match: /^\/$/ },
  { href: '#/lists', label: 'Leads', icon: 'lists', match: /^\/lists/ },
  { href: '#/dialer', label: 'Dialer', icon: 'phone', match: /^\/dialer/ },
  { href: '#/ai', label: 'AI calls', icon: 'bot', match: /^\/ai/ },
  { href: '#/calls', label: 'Calls', icon: 'history', match: /^\/calls/ },
  { href: '#/settings', label: 'Settings', icon: 'settings', match: /^\/settings/ },
];

const ROUTES = [
  [/^\/$/, () => import('./pages/dashboard.js')],
  [/^\/lists$/, () => import('./pages/lists.js')],
  [/^\/lists\/(\d+)$/, () => import('./pages/list.js')],
  [/^\/dialer$/, () => import('./pages/dialer.js')],
  [/^\/ai$/, () => import('./pages/ai.js')],
  [/^\/calls$/, () => import('./pages/calls.js')],
  [/^\/calls\/(\d+)$/, () => import('./pages/calls.js')],
  [/^\/settings$/, () => import('./pages/settings.js')],
];

function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path: path || '/', query: Object.fromEntries(new URLSearchParams(qs || '')) };
}

export function navigate(hash) { if (location.hash !== hash) location.hash = hash; else route(); }

let cleanups = [];
let routeToken = 0;
async function route() {
  if (!session.user) return;
  const { path, query } = parseHash();
  const match = ROUTES.find(([re]) => re.test(path));
  runCleanups();
  document.querySelectorAll('.overlay').forEach((o) => o.remove()); // drawers/modals belong to the page we're leaving
  const page = $('#page');
  renderShellBits();
  if (!match) { page.innerHTML = html`<div class="page"><div class="empty"><h3>Page not found</h3><a class="btn" href="#/">Go to dashboard</a></div></div>`; return; }
  const token = ++routeToken;
  const params = match[0].exec(path).slice(1);
  try {
    const mod = await match[1]();
    if (token !== routeToken) return;
    page.innerHTML = '';
    page.scrollTop = 0;
    window.scrollTo(0, 0);
    const ctx = { params, query, onCleanup: (fn) => cleanups.push(fn), on: (t, fn) => cleanups.push(on(t, fn)) };
    await mod.render(page, ctx);
  } catch (e) {
    console.error(e);
    if (token === routeToken) page.innerHTML = html`<div class="page"><div class="notice danger">${icon('alert')}<span>${e.message}</span></div></div>`;
  }
}

// ── Shell ─────────────────────────────────────────────────
function shell() {
  app.innerHTML = html`
    <div class="shell">
      <aside class="sidebar">
        <div class="brand"><span class="brand-mark">${icon('phone')}</span>Kanyou Dialer</div>
        <nav class="nav" id="nav"></nav>
        <div class="sidebar-foot">
          <div class="phone-status" id="phone-status"></div>
          <div class="user-row"><span class="ellipsis">${session.user.email}</span>
            <span class="row" style="gap:2px">
              <button class="btn ghost icon sm" id="theme-btn" title="Toggle dark mode"></button>
              <button class="btn ghost icon sm" id="logout-btn" title="Log out">${icon('logout')}</button>
            </span>
          </div>
        </div>
      </aside>
      <div class="main">
        <div class="mobile-top"><div class="brand" style="padding:0"><span class="brand-mark">${icon('phone')}</span>Kanyou</div>
          <span class="row"><span id="phone-dot-m"></span><button class="btn ghost icon sm" id="theme-btn-m"></button><button class="btn ghost icon sm" id="logout-btn-m">${icon('logout')}</button></span></div>
        <div id="callbar"></div>
        <div id="page"></div>
      </div>
      <nav class="tabbar" id="tabbar"></nav>
    </div>`;
  for (const id of ['theme-btn', 'theme-btn-m']) $(`#${id}`).onclick = toggleTheme;
  for (const id of ['logout-btn', 'logout-btn-m']) $(`#${id}`).onclick = logout;
  renderShellBits();
  subscribe((p, kind) => { if (kind !== 'level') { renderPhoneStatus(); renderCallbar(); } });
  setInterval(renderCallbar, 1000);
}

function renderShellBits() {
  const { path } = parseHash();
  const links = NAV.map((n) => html`<a href="${n.href}" class="${n.match.test(path) ? 'active' : ''}">${icon(n.icon)}<span>${n.label}</span></a>`);
  $('#nav') && ($('#nav').innerHTML = html`${links}`);
  $('#tabbar') && ($('#tabbar').innerHTML = html`${links}`);
  const ti = icon(currentTheme() === 'dark' ? 'sun' : 'moon');
  for (const id of ['theme-btn', 'theme-btn-m']) if ($(`#${id}`)) $(`#${id}`).innerHTML = ti;
}

function renderPhoneStatus() {
  const el = $('#phone-status');
  if (!el) return;
  const s = phone.status;
  const map = {
    ready: ['ok', 'Phone ready'], offline: ['', 'Phone offline'], error: ['bad', 'Phone error'],
    connecting: ['live', 'Connecting…'], ringing: ['live', 'Ringing…'], 'in-progress': ['live', 'On a call'], ended: ['ok', 'Phone ready'],
  };
  const [cls, label] = map[s] || ['', s];
  el.innerHTML = html`<span class="dot ${cls}"></span><span class="grow ellipsis" title="${phone.error || ''}">${label}</span>`;
  if ((s === 'offline' || s === 'error') && phone.error) el.title = phone.error;
  const m = $('#phone-dot-m');
  if (m) m.innerHTML = html`<span class="dot ${cls}" title="${label}"></span>`;
}

function renderCallbar() {
  const el = $('#callbar');
  if (!el) return;
  const onDialer = parseHash().path.startsWith('/dialer');
  if (!isLive() || onDialer) { el.innerHTML = ''; return; }
  const t = phone.startedAt ? duration((Date.now() - phone.startedAt) / 1000) : phone.status === 'ringing' ? 'Ringing…' : 'Connecting…';
  el.innerHTML = html`<div class="callbar"><span class="dot live"></span><b class="tnum">${t}</b>
    <span class="grow ellipsis">${phone.label || 'Call in progress'}</span>
    <button class="btn sm" id="cb-mute">${icon(phone.muted ? 'micOff' : 'mic')}${phone.muted ? 'Unmute' : 'Mute'}</button>
    <button class="btn sm danger" id="cb-hang">${icon('phoneOff')}Hang up</button></div>`;
  $('#cb-mute').onclick = toggleMute;
  $('#cb-hang').onclick = hangup;
}

// Inbound call prompt
window.addEventListener('kd:incoming', (e) => {
  const { business, callId } = e.detail;
  const m = openModal({
    title: 'Incoming call',
    sub: business ? `${business} is calling your UK number` : 'Someone is calling your UK number',
    body: html`<div class="row" style="justify-content:center;padding:10px"><span class="dot live" style="width:14px;height:14px"></span></div>`,
    foot: html`<button class="btn" data-decline>Decline</button><button class="btn primary" data-accept>${icon('phone')}Answer</button>`,
    onMount: (el, close) => {
      el.querySelector('[data-accept]').onclick = () => { acceptIncoming({ callId, label: business || 'Inbound call' }); close(); };
      el.querySelector('[data-decline]').onclick = () => { rejectIncoming(); close(); };
    },
  });
  const unsub = subscribe((p) => { if (!p.incoming) { m.close(); setTimeout(() => unsub(), 0); } });
});
window.addEventListener('kd:takeover', () => { toast('You took over the call — you\'re live now.'); navigate('#/ai'); });

// ── Login ─────────────────────────────────────────────────
function renderLogin(error = '') {
  app.innerHTML = html`
    <div class="login"><form class="card" id="login-form" autocomplete="on">
      <div class="brand"><span class="brand-mark">${icon('phone')}</span>Kanyou Dialer</div>
      <h1 style="font-size:19px;margin-bottom:4px">Sign in</h1>
      <p class="muted" style="margin-bottom:18px">Use the admin email and password from your .env file.</p>
      <div class="stack">
        <label class="field">Email<input name="email" type="email" required autocomplete="username" autofocus></label>
        <label class="field">Password<input name="password" type="password" required autocomplete="current-password"></label>
        ${error ? html`<div class="notice danger">${icon('alert')}<span>${error}</span></div>` : ''}
        <button class="btn primary lg" type="submit">Sign in</button>
      </div>
    </form></div>`;
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await post('/login', { email: fd.get('email'), password: fd.get('password') });
      setCsrf(r.csrf);
      session.user = r.user;
      start();
    } catch (err) {
      renderLogin(err.message);
    }
  };
}

async function logout() {
  try { await post('/logout'); } catch { /* ignore */ }
  location.hash = '#/';
  location.reload();
}
function runCleanups() {
  cleanups.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
  cleanups = [];
}

window.addEventListener('kd:logout', () => {
  if (!session.user) return;
  session.user = null;
  es?.close();
  runCleanups();
  renderLogin('Your session ended. Please sign in again.');
});

function start() {
  shell();
  connectEvents();
  route();
  initPhone().then(renderPhoneStatus).catch((e) => { console.warn(e); renderPhoneStatus(); });
}

window.addEventListener('hashchange', route);

(async function boot() {
  try {
    const s = await get('/session');
    setCsrf(s.csrf);
    session.user = s.user;
    if (s.user) start(); else renderLogin();
  } catch (e) {
    app.innerHTML = html`<div class="login"><div class="card"><h2>Can't reach the server</h2><p class="muted">${e.message}</p></div></div>`;
  }
})();

export { toastError };
