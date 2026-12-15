import { get, post, setCsrf } from './api.js';
import { html, icon, $, toast, toastError, openModal } from './ui.js';
import { phone, subscribe, initPhone, hangup, toggleMute, acceptIncoming, rejectIncoming, isLive } from './phone.js';
import { duration, setZones } from './time.js';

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
  { href: '#/', label: 'Overview', icon: 'dashboard', match: /^\/$/, group: 'Workspace' },
  { href: '#/lists', label: 'Contacts', icon: 'users', match: /^\/lists/ },
  { href: '#/campaigns', label: 'Campaigns', icon: 'campaign', match: /^\/(campaigns|ai)/ },
  { href: '#/calls', label: 'Calls', icon: 'history', match: /^\/calls/ },
  { href: '#/dialer', label: 'Dialer', icon: 'phone', match: /^\/dialer/ },
  { href: '#/agent', label: 'Voice agent', icon: 'bot', match: /^\/agent/, group: 'AI agent' },
  { href: '#/skills', label: 'Skills', icon: 'skills', match: /^\/skills/, admin: true },
  { href: '#/mcp', label: 'MCP connections', icon: 'plug', match: /^\/mcp/, admin: true },
  { href: '#/setup', label: 'Setup guide', icon: 'setup', match: /^\/setup/, admin: true, group: 'Manage' },
  { href: '#/settings', label: 'Settings', icon: 'settings', match: /^\/settings/ },
];

const ROUTES = [
  [/^\/skills$/, () => import('./pages/skills.js')],
  [/^\/mcp$/, () => import('./pages/mcp.js')],
  [/^\/$/, () => import('./pages/dashboard.js')],
  [/^\/setup$/, () => import('./pages/setup.js')],
  [/^\/lists$/, () => import('./pages/lists.js')],
  [/^\/lists\/(\d+)$/, () => import('./pages/list.js')],
  [/^\/dialer$/, () => import('./pages/dialer.js')],
  [/^\/agent$/, () => import('./pages/agent.js')],
  [/^\/(?:campaigns|ai)$/, () => import('./pages/campaigns.js')],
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
  if (!session.user || !$('#page')) return;
  const { path, query } = parseHash();
  const match = ROUTES.find(([re]) => re.test(path));
  const token = ++routeToken;
  runCleanups();
  document.querySelectorAll('.overlay').forEach((o) => o.remove()); // drawers/modals belong to the page we're leaving
  const page = document.createElement('main');
  page.id = 'page';
  $('#page').replaceWith(page);
  renderShellBits();
  if (!match) { page.innerHTML = html`<div class="page"><div class="empty"><h3>Page not found</h3><a class="btn" href="#/">Go to dashboard</a></div></div>`; return; }
  const params = match[0].exec(path).slice(1);
  try {
    const mod = await match[1]();
    if (token !== routeToken) return;
    page.innerHTML = '';
    page.scrollTop = 0;
    window.scrollTo(0, 0);
    const cleanup = fn => token === routeToken ? cleanups.push(fn) : fn();
    const ctx = { params, query, onCleanup: cleanup, on: (t, fn) => cleanup(on(t, fn)) };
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
        <div class="brand"><span class="brand-mark">${icon('wave')}</span><span>Ringside</span></div>
        <nav class="nav" id="nav"></nav>
        <div class="sidebar-foot">
          <div class="phone-status" id="phone-status"></div>
          <div class="user-row"><span class="avatar">${session.user.email[0].toUpperCase()}</span><div class="grow"><div class="ellipsis" title="${session.user.email}">${session.user.email.split('@')[0]}</div><small>${session.user.role === 'admin' ? 'Administrator' : 'Caller'}</small></div>
            <span class="row" style="gap:2px">
              <button class="btn ghost icon sm" id="theme-btn" title="Toggle dark mode" aria-label="Toggle dark mode"></button>
              <button class="btn ghost icon sm" id="logout-btn" title="Log out" aria-label="Log out">${icon('logout')}</button>
            </span>
          </div>
        </div>
      </aside>
      <div class="main">
        ${session.demo ? html`<div class="demo-banner" role="status"><span class="dot"></span><b>Demo mode</b><span>${session.localDemo ? 'Simulated calls and texts. Resets on restart.' : 'Calls and texts are simulated.'}</span><a class="link" href="#/setup">Setup guide ${icon('arrowRight')}</a></div>` : ''}
        <div class="mobile-top"><div class="brand" style="padding:0"><span class="brand-mark">${icon('wave')}</span>Ringside</div>
          <span class="row"><span id="phone-dot-m"></span><button class="btn ghost icon sm" id="theme-btn-m" aria-label="Toggle dark mode"></button><button class="btn ghost icon sm" id="logout-btn-m" aria-label="Log out">${icon('logout')}</button></span></div>
        <div id="callbar"></div>
        <div id="page"></div>
      </div>
      <nav class="tabbar" id="tabbar"></nav>
    </div>`;
  for (const id of ['theme-btn', 'theme-btn-m']) $(`#${id}`).onclick = toggleTheme;
  for (const id of ['logout-btn', 'logout-btn-m']) $(`#${id}`).onclick = logout;
  renderShellBits();
  if (session.localDemo) {
    $('#logout-btn').hidden = $('#logout-btn-m').hidden = true;
  }
  subscribe((p, kind) => { if (kind !== 'level') { renderPhoneStatus(); renderCallbar(); } });
  setInterval(renderCallbar, 1000);
}

function renderShellBits() {
  const { path } = parseHash();
  const items = NAV.filter(n => !n.admin || session.user.role === 'admin');
  document.title = (items.find(n => n.match.test(path))?.label || 'Workspace') + ' · Ringside';
  const link = n => html`<a href="${n.href}" class="${n.match.test(path) ? 'active' : ''}" aria-current="${n.match.test(path) ? 'page' : 'false'}">${icon(n.icon)}<span>${n.label}</span></a>`;
  $('#nav').innerHTML = html`${items.map(n => html`${n.group ? html`<div class="nav-label">${n.group}</div>` : ''}${link(n)}`)}`;
  $('#tabbar').innerHTML = html`${items.slice(0, 4).map(link)}
    <button id="more-nav" class="${items.slice(4).some(n => n.match.test(path)) ? 'active' : ''}">${icon('more')}<span>More</span></button>`;
  $('#more-nav').onclick = () => openModal({
    title: 'More', body: html`<nav class="nav">${items.slice(4).map(link)}</nav>`,
    onMount: (el, close) => el.querySelectorAll('a').forEach(a => { a.onclick = close; }),
  });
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
  const [cls, label] = session.demo ? ['ok', 'Simulator ready'] : map[s] || ['', s];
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
window.addEventListener('kd:takeover', () => { toast('You took over the call — you\'re live now.'); navigate('#/campaigns'); });

// ── Login ─────────────────────────────────────────────────
function renderLogin(error = '') {
  app.innerHTML = html`
    <div class="login"><form class="card" id="login-form" autocomplete="on">
      <div class="brand"><span class="brand-mark">${icon('wave')}</span><span>Ringside</span></div>
      <h1 style="font-size:19px;margin-bottom:4px">Sign in</h1>
      <p class="muted" style="margin-bottom:18px">Sign in with your email and password.</p>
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

// First run: no accounts yet. The setup code is printed in the server log, so only
// someone with access to the server can create the first admin.
function renderFirstRun() {
  app.innerHTML = html`
    <div class="login"><form class="card" id="setup-form" autocomplete="on">
      <div class="brand"><span class="brand-mark">${icon('wave')}</span><span>Ringside</span></div>
      <h1 style="font-size:19px;margin-bottom:4px">Create the administrator account</h1>
      <p class="muted" style="margin-bottom:18px">Find the one-time setup code in the server log:
        <span class="mono small">docker compose logs app</span> (or the terminal running <span class="mono small">npm start</span>).</p>
      <div class="stack">
        <label class="field">Setup code<input name="setupCode" required autocomplete="off" placeholder="XXXX-XXXX" autofocus spellcheck="false"></label>
        <label class="field">Your email<input name="email" type="email" required autocomplete="username"></label>
        <label class="field">Password<span class="hint">At least 12 characters.</span><input name="password" type="password" required minlength="12" autocomplete="new-password"></label>
        <div id="setup-error" hidden class="notice danger" role="alert"></div>
        <button class="btn primary lg" type="submit">Create account and continue</button>
      </div>
    </form></div>`;
  $('#setup-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await post('/setup/admin', { setupCode: fd.get('setupCode'), email: fd.get('email'), password: fd.get('password') });
      setCsrf(r.csrf);
      session.user = r.user;
      history.replaceState(null, '', '#/setup');
      start();
    } catch (err) {
      if (err.status === 409) return renderLogin(err.message);
      const errorBox = $('#setup-error');
      errorBox.hidden = false;
      errorBox.textContent = err.message;
      if (err.status === 403) e.target.elements.setupCode.select();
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

async function start() {
  let voice = false;
  try {
    const s = await get('/settings');
    setZones(s.env.timezone, s.env.myTimezone);
    voice = s.env.voice;
  } catch { /* defaults */ }
  shell();
  connectEvents();
  route();
  // Demo mode has no real Twilio account, so there is no browser phone to register.
  if (session.demo) { phone.error = 'Browser calling is not available in demo mode.'; renderPhoneStatus(); return; }
  if (!voice) { phone.error = 'Complete Twilio setup for browser calls.'; renderPhoneStatus(); return; }
  initPhone().then(renderPhoneStatus).catch((e) => { console.warn(e); renderPhoneStatus(); });
}

window.addEventListener('hashchange', route);

(async function boot() {
  try {
    const s = await get('/session');
    setCsrf(s.csrf);
    session.user = s.user;
    session.demo = s.demo;
    session.localDemo = s.localDemo;
    if (s.localDemo && !s.user) {
      const result = await post('/demo/login');
      setCsrf(result.csrf);
      session.user = result.user;
      return start();
    }
    if (s.user) start(); else if (s.needsSetup) renderFirstRun(); else renderLogin();
  } catch (e) {
    app.innerHTML = html`<div class="login"><div class="card"><h2>Can't reach the server</h2><p class="muted">${e.message}</p></div></div>`;
  }
})();

export { toastError };
