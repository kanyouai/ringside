import { get, post, patch } from '../api.js';
import {
  html, icon, badge, OUTCOMES, outcomeTag, openModal, toast, toastError, debounce, fillTemplate, $, int,
} from '../ui.js';
import { phone, subscribe, placeCall, hangup, toggleMute, sendDigits, isLive, markAnswered, resetEnded, initPhone } from '../phone.js';
import { UK, MY, tzLabel, fmtTime, fmtDateTime, duration, ukCallingWarning, toLocalInput, zonedToUtc } from '../time.js';
import { openLead, smsComposer } from '../lead.js';
import { session } from '../app.js';

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`kd-dialer-${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`kd-dialer-${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

export async function render(root, ctx) {
  const [lists, { settings }] = await Promise.all([get('/lists'), get('/settings')]);
  const s = {
    lists,
    settings,
    listId: Number(ctx.query.list) || store.get('list', lists[0]?.id) || null,
    filter: store.get('filter', 'ready'),
    power: store.get('power', false),
    scriptId: store.get('script', settings.default_script),
    queue: [],
    leadId: Number(ctx.query.lead) || null,
    detail: null,
    callId: null,
    callStatus: null, // server-side status of the current call
    outcome: null,
    suggested: null,
    keypad: false,
    countdown: null,
    showQueue: false,
  };
  if (s.listId && !lists.some((l) => l.id === s.listId)) s.listId = lists[0]?.id || null;

  if (!lists.length) {
    root.innerHTML = html`<div class="page"><div class="card empty"><h3>No contacts to call yet</h3><p>Import a contact list first.</p><a class="btn primary" href="#/lists">${icon('upload')}Import contacts</a></div></div>`;
    return;
  }
  // Demo mode has no real Twilio account, so the browser phone can't register.
  if (!session.demo) initPhone();

  // ── Data ─────────────────────────────────────────────
  async function loadQueue() {
    s.queue = await get(`/queue?listId=${s.listId}&filter=${s.filter}`);
  }
  async function selectLead(id) {
    s.leadId = id;
    s.detail = id ? await get(`/leads/${id}`) : null;
    if (!isLive()) { s.callId = null; s.outcome = null; s.suggested = null; s.callStatus = null; }
  }
  async function refresh({ keepLead = true } = {}) {
    await loadQueue();
    const keep = keepLead && s.leadId && (s.queue.some((l) => l.id === s.leadId) || s.detail?.lead.id === s.leadId);
    await selectLead(keep ? s.leadId : s.queue[0]?.id || null);
    paint();
  }

  // ── Calling ──────────────────────────────────────────
  async function startCall(override = false) {
    const lead = s.detail?.lead;
    if (!lead || isLive()) return;
    if (phone.status === 'offline' || phone.status === 'error') {
      return toastError(new Error(phone.error || 'Phone is offline. Add your Twilio keys in Settings → API keys.'));
    }
    try {
      const r = await post('/calls/human', { leadId: lead.id, override });
      s.callId = r.callId; s.outcome = null; s.suggested = null; s.callStatus = 'initiated';
      if (r.overridden?.length) toast('Override logged in the audit log.');
      await placeCall({ callId: r.callId, leadId: lead.id, label: lead.business || lead.phone_national });
      paintPanel();
    } catch (e) {
      if (e.body?.blocks) return blockedModal(e.body.blocks);
      toastError(e);
    }
  }

  function blockedModal(blocks) {
    const canOverride = blocks.every((b) => b.overridable);
    openModal({
      title: 'This call is blocked',
      body: html`<div class="stack">${blocks.map((b) => html`<div class="notice ${b.overridable ? 'warn' : 'danger'}">${icon(b.overridable ? 'alert' : 'shield')}<span>${b.message}</span></div>`)}
        ${canOverride ? html`<p class="muted small">You can call anyway. Your override is written to the audit log with the time and reason codes.</p>` : html`<p class="muted small">This block can't be overridden.</p>`}</div>`,
      foot: html`<button class="btn" data-close>Cancel</button>${canOverride ? html`<button class="btn danger" id="ov">Call anyway (logged)</button>` : ''}`,
      onMount: (el, close) => { $('#ov', el) && ($('#ov', el).onclick = () => { close(); startCall(true); }); },
    });
  }

  async function chooseOutcome(key) {
    if (!s.callId) return toast('Call this lead first — or press Skip.');
    if (isLive()) hangup();
    let callbackLocal;
    if (key === 'callback') {
      callbackLocal = await pickCallback();
      if (!callbackLocal) return;
    }
    const email = $('#email', root)?.value.trim() || undefined;
    const notes = $('#notes', root)?.value;
    try {
      await post(`/calls/${s.callId}/outcome`, { outcome: key, notes, email, callbackLocal });
      s.outcome = key;
      paintPanel();
      if (key === 'interested' && s.detail?.lead) await smsComposer({ ...s.detail.lead, email: email || s.detail.lead.email }, { callId: s.callId });
      afterOutcome();
    } catch (e) { toastError(e); }
  }

  async function afterOutcome() {
    resetEnded();
    const prev = s.leadId;
    await loadQueue();
    const next = s.queue.find((l) => l.id !== prev) || null;
    if (s.power && next) {
      startCountdown(next);
    } else {
      await selectLead(next?.id || null);
      paint();
    }
  }

  function startCountdown(next) {
    let n = Number(s.settings.power_dialer_delay) || 3;
    s.countdown = { next, n };
    const box = document.createElement('div');
    box.className = 'countdown';
    const draw = () => { box.innerHTML = html`<span class="n">${n}</span><span>Calling <b>${next.business || next.phone_national}</b> next…</span><button class="btn sm" id="cd-pause">${icon('pause')}Pause</button><button class="btn sm" id="cd-now">Call now</button>`; };
    draw();
    document.body.append(box);
    const stop = () => { clearInterval(s.countdown?.timer); box.remove(); s.countdown = null; };
    const go = async () => { stop(); await selectLead(next.id); paint(); startCall(); };
    box.addEventListener('click', async (e) => {
      if (e.target.closest('#cd-pause')) { stop(); s.power = false; store.set('power', false); await selectLead(next.id); paint(); toast('Power dialer paused'); }
      if (e.target.closest('#cd-now')) go();
    });
    s.countdown.timer = setInterval(() => { n -= 1; if (n <= 0) go(); else draw(); }, 1000);
    s.countdown.stop = stop;
  }

  function skip() {
    if (isLive()) return toast('Hang up before skipping.');
    const idx = s.queue.findIndex((l) => l.id === s.leadId);
    const next = s.queue[idx + 1] || s.queue[0];
    if (next && next.id !== s.leadId) selectLead(next.id).then(paint);
  }

  function pickCallback() {
    return new Promise((resolve) => {
      let value = null;
      const d = new Date(Date.now() + 86400_000);
      d.setUTCMinutes(0);
      openModal({
        title: 'Call back later',
        sub: `Pick the time in the contact's time zone (${tzLabel(UK)}). Your own time is shown underneath.`,
        body: html`<div class="stack">
          <label class="field">Date & time (${tzLabel(UK)})<input type="datetime-local" id="cb" value="${toLocalInput(d, UK)}"></label>
          <div class="row wrap" id="quick">${[['In 1 hour', 1], ['In 3 hours', 3], ['Tomorrow 10:00', 't10'], ['Tomorrow 14:00', 't14']].map(([l, v]) => html`<button class="chip" data-q="${v}">${l}</button>`)}</div>
          <div class="notice info" id="my">${icon('clock')}<span></span></div></div>`,
        foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Save call-back</button>`,
        onMount: (el, close) => {
          const input = $('#cb', el);
          const show = () => {
            const utc = zonedToUtc(input.value, UK);
            $('#my span', el).innerHTML = utc ? html`That's <b>${fmtDateTime(utc, MY)}</b> your time (${tzLabel(MY)}).` : 'Pick a time';
          };
          show(); input.oninput = show;
          $('#quick', el).onclick = (e) => {
            const q = e.target.closest('[data-q]')?.dataset.q;
            if (!q) return;
            let t;
            if (q.startsWith('t')) {
              const tomorrow = toLocalInput(new Date(Date.now() + 86400_000), UK).slice(0, 10);
              t = zonedToUtc(`${tomorrow}T${q.slice(1)}:00`, UK);
            } else t = new Date(Date.now() + Number(q) * 3600_000);
            input.value = toLocalInput(t, UK); show();
          };
          $('#ok', el).onclick = () => { value = input.value; close(); };
        },
        onClose: () => resolve(value),
      });
    });
  }

  // ── Rendering ────────────────────────────────────────
  function clocks() {
    const warn = ukCallingWarning(s.settings.calling_window);
    return html`<span class="clock">${tzLabel(UK)} <b>${fmtTime(new Date(), UK)}</b></span>${MY !== UK ? html`<span class="clock">${tzLabel(MY)} <b>${fmtTime(new Date(), MY)}</b></span>` : ''}
      ${warn ? html`<span class="badge needs_tps" title="Calls outside the window are blocked unless you override">${warn}</span>` : html`<span class="badge ready">Good time to call</span>`}`;
  }

  function paint() {
    const lead = s.detail?.lead;
    root.innerHTML = html`<div class="page wide" style="max-width:1500px">
      <div class="dialer-top">
        <select id="list" style="width:auto;max-width:260px">${s.lists.map((l) => html`<option value="${l.id}" ${l.id === s.listId ? 'selected' : ''}>${l.name}</option>`)}</select>
        <div class="seg">${[['ready', 'Ready'], ['callbacks', 'Call-backs'], ['retry', 'Retry no-answer']].map(([k, l]) => html`<button data-filter="${k}" class="${s.filter === k ? 'active' : ''}">${l}</button>`)}</div>
        <label class="switch" title="Auto-dial the next lead after you pick an outcome"><input type="checkbox" id="power" ${s.power ? 'checked' : ''}>Power dialer</label>
        <button class="btn sm ghost queue-toggle" id="qt">${icon('lists')}Queue (${s.queue.length})</button>
        <div class="clocks" id="clocks">${clocks()}</div>
      </div>
      <div class="dialer ${s.showQueue ? 'show-queue' : ''}">
        <div class="card queue">
          <div class="card-head"><h3>Queue</h3><span class="muted small tnum">${int(s.queue.length)}</span></div>
          <div class="queue-list">${s.queue.length ? s.queue.map((l) => html`<div class="queue-item ${l.id === s.leadId ? 'current' : ''}" data-lead="${l.id}">
              <span class="b ellipsis">${l.business || l.phone_national}</span>
              <span class="muted small ellipsis">${[l.city, l.niche].filter(Boolean).join(' · ') || l.phone_national}</span>
              ${l.status === 'callback' && l.next_callback_at ? html`<span class="small" style="color:var(--warn)">Call back ${fmtDateTime(l.next_callback_at, UK)}</span>` : ''}
            </div>`) : html`<div class="empty small">${emptyQueueText()}</div>`}</div>
        </div>
        <div class="stack">${lead ? leadCard(lead) : html`<div class="card empty"><h3>Nothing to call here</h3><p>${emptyQueueText()}</p>
          <a class="btn" href="#/lists/${s.listId}">Open list</a></div>`}</div>
        <div class="card callpanel" id="panel"></div>
      </div>
    </div>`;
    paintPanel();
    wire();
  }

  function emptyQueueText() {
    const l = s.lists.find((x) => x.id === s.listId);
    if (s.filter === 'ready' && l?.badges?.needs_tps) return `${l.badges.needs_tps} leads in this list are waiting for a TPS check. Import your screened file on the list page.`;
    if (s.filter === 'callbacks') return 'No call-backs scheduled in this list.';
    if (s.filter === 'retry') return 'No unanswered leads to retry.';
    return 'Every ready lead in this list has been called.';
  }

  function leadCard(l) {
    const scripts = s.settings.script_templates;
    const script = scripts.find((x) => x.id === s.scriptId) || scripts[0];
    const blocks = s.detail.checks.human.blocks;
    const calls = s.detail.timeline.filter((t) => t.kind === 'call').map((t) => t.item);
    return html`
      <div class="card lead-card">
        <div class="row between" style="align-items:flex-start">
          <div class="grow">
            <div class="lead-title">${l.business || 'Unknown business'}</div>
            ${l.contact_name ? html`<div class="ink-2" style="font-size:15px;margin-top:2px">${l.contact_name}</div>` : ''}
          </div>
          <div class="row">${badge(l.badge)}<button class="btn sm ghost" id="open-lead">Details</button></div>
        </div>
        <div class="lead-phone">${l.phone_national || l.phone_raw}<span class="muted small" style="font-weight:400;margin-left:8px">${l.line_type ? l.line_type.replace(/_/g, ' ') : ''}</span></div>
        <div class="lead-meta">
          ${l.city ? html`<span>${icon('pin')}${l.city}</span>` : ''}
          ${l.niche ? html`<span>${icon('tag')}${l.niche}</span>` : ''}
          ${l.rating ? html`<span class="stars">★ ${l.rating}</span>` : ''}
          ${l.reviews != null ? html`<span>${l.reviews} reviews</span>` : ''}
          ${l.website ? html`<a class="link" href="${l.website}" target="_blank" rel="noopener noreferrer">${icon('globe')}Website</a>` : ''}
          ${l.preview_url ? html`<a class="link" href="${l.preview_url}" target="_blank" rel="noopener noreferrer">${icon('globe')}Preview site</a>` : ''}
          ${l.attempts ? html`<span>${icon('history')}${l.attempts} previous ${l.attempts === 1 ? 'call' : 'calls'}</span>` : ''}
        </div>
        ${blocks.length ? html`<div class="notice ${blocks.every((b) => b.overridable) ? 'warn' : 'danger'}" style="margin-top:14px">${icon('alert')}<div>${blocks.map((b) => html`<div>${b.message}</div>`)}</div></div>` : ''}
        ${l.notes ? html`<div class="notice info" style="margin-top:14px">${icon('info')}<span class="ink">${l.notes}</span></div>` : ''}
      </div>
      <div class="card">
        <div class="card-head"><h3>Script</h3>
          ${scripts.length > 1 ? html`<select id="script" style="width:auto;min-height:28px;padding:3px 8px">${scripts.map((x) => html`<option value="${x.id}" ${x.id === script.id ? 'selected' : ''}>${x.name}</option>`)}</select>` : html`<span class="muted small">${script?.name || ''}</span>`}</div>
        <div class="card-body"><div class="script">${fillTemplate(script?.body || 'Add a script in Settings → Templates.', l, true)}</div></div>
      </div>
      ${calls.length ? html`<div class="card"><div class="card-head"><h3>Past calls</h3></div><div class="card-body" style="padding-top:4px;padding-bottom:4px">
        ${calls.map((c) => html`<div class="history-item"><div class="row between"><span class="row">${icon(c.mode === 'ai' ? 'bot' : 'phone')}${outcomeTag(c.outcome)}</span>
          <span class="muted small tnum">${fmtDateTime(c.started_at || c.created_at, UK)} · ${duration(c.duration_sec)}</span></div>
          ${c.notes ? html`<p class="ink-2" style="margin-top:4px">${c.notes}</p>` : ''}
          ${c.has_recording ? html`<a class="link small" href="#/calls/${c.id}">▶ Recording</a>` : ''}</div>`)}
      </div></div>` : ''}`;
  }

  function paintPanel() {
    const el = $('#panel', root);
    if (!el) return;
    const lead = s.detail?.lead;
    const live = isLive() && phone.callId === s.callId;
    const offline = !live && ['offline', 'error'].includes(phone.status);
    const st = live ? phone.status : s.callId ? 'ended' : offline ? 'offline' : 'idle';
    const statusLabel = session.demo ? 'Browser phone unavailable in demo' : { idle: 'Ready', offline: 'Phone offline', connecting: 'Connecting', ringing: 'Ringing', 'in-progress': 'In progress', ended: 'Call ended' }[st] || st;
    const timer = live && phone.startedAt ? duration((Date.now() - phone.startedAt) / 1000) : '0:00';
    const reminder = s.settings.recording_notice === 'reminder' && live && phone.status === 'in-progress';
    el.innerHTML = html`
      <div class="call-state">
        <div class="status" title="${offline ? phone.error : ''}"><span class="dot ${live ? 'live' : st === 'idle' ? 'ok' : ''}"></span>${statusLabel}</div>
        <div class="timer" id="timer">${timer}</div>
        <div class="meter" id="meter" aria-hidden="true">${Array.from({ length: 12 }, () => html`<i></i>`)}</div>
      </div>
      ${reminder ? html`<div style="padding:0 18px 12px"><div class="notice info">${icon('info')}<span>Say: "${s.settings.recording_notice_text}"</span></div></div>` : ''}
      <div class="call-btns">
        ${session.demo ? html`<a class="btn primary lg" href="#/agent?test=1">${icon('bot')}Simulate an AI call</a>` : live
          ? html`<button class="btn danger lg" id="hang">${icon('phoneOff')}Hang up <kbd class="muted" style="font-size:11px;opacity:.7">Esc</kbd></button>`
          : html`<button class="btn primary lg" id="call" ${lead ? '' : 'disabled'}>${icon('phone')}Call ${lead ? lead.phone_national || '' : ''}</button>`}
      </div>
      <div class="call-tools">
        <button class="btn ${phone.muted ? 'on' : ''}" id="mute" ${live ? '' : 'disabled'}>${icon(phone.muted ? 'micOff' : 'mic')}${phone.muted ? 'Muted' : 'Mute'}</button>
        <button class="btn ${s.keypad ? 'on' : ''}" id="kp" ${live ? '' : 'disabled'}>${icon('grid')}Keypad</button>
        <button class="btn" id="skip" ${live || !lead ? 'disabled' : ''}>${icon('skip')}Skip</button>
      </div>
      ${s.keypad && live ? html`<div class="keypad">${'123456789*0#'.split('').map((d) => html`<button data-dtmf="${d}">${d}</button>`)}</div>` : ''}
      <div style="padding:14px 18px;border-top:1px solid var(--border)">
        <div class="section-title row between"><span>Outcome</span><span style="text-transform:none;letter-spacing:0;font-weight:400">keys 1–9</span></div>
        <div class="outcomes">${OUTCOMES.map((o, i) => html`<button class="outcome ${o.tone || ''} ${s.outcome === o.key ? 'chosen' : ''}" data-outcome="${o.key}" ${s.callId ? '' : 'disabled'}
          style="${s.suggested === o.key && !s.outcome ? 'border-color:var(--accent)' : ''}"><kbd>${i + 1}</kbd><span class="grow">${o.label}</span></button>`)}</div>
      </div>
      <div style="padding:0 18px 18px" class="stack">
        <label class="field">Notes${s.callId ? html`<span class="hint" id="saved"></span>` : ''}
          <textarea id="notes" rows="3" placeholder="${s.callId ? 'Saved automatically' : 'Start a call to take notes'}" ${s.callId ? '' : 'disabled'}></textarea></label>
        <label class="field">Email<input id="email" type="email" value="${lead?.email || ''}" placeholder="Capture their email"></label>
        <button class="btn" id="sms" ${lead?.phone_e164 ? '' : 'disabled'}>${icon('sms')}Send preview link by SMS</button>
      </div>`;
    wirePanel();
  }

  const saveNotes = debounce(async (text) => {
    if (!s.callId) return;
    try { await patch(`/calls/${s.callId}`, { notes: text }); const sv = $('#saved', root); if (sv) sv.textContent = 'Saved'; } catch (e) { toastError(e); }
  }, 700);

  function wirePanel() {
    const el = $('#panel', root);
    $('#call', el) && ($('#call', el).onclick = () => startCall());
    $('#hang', el) && ($('#hang', el).onclick = hangup);
    $('#mute', el).onclick = toggleMute;
    $('#kp', el).onclick = () => { s.keypad = !s.keypad; paintPanel(); };
    $('#skip', el).onclick = skip;
    el.querySelectorAll('[data-dtmf]').forEach((b) => { b.onclick = () => sendDigits(b.dataset.dtmf); });
    el.querySelectorAll('[data-outcome]').forEach((b) => { b.onclick = () => chooseOutcome(b.dataset.outcome); });
    const notes = $('#notes', el);
    if (notes) {
      if (notesDraft.callId === s.callId) notes.value = notesDraft.text;
      notes.oninput = () => { notesDraft.callId = s.callId; notesDraft.text = notes.value; const sv = $('#saved', root); if (sv) sv.textContent = 'Saving…'; saveNotes(notes.value); };
    }
    const email = $('#email', el);
    email.onchange = async () => {
      if (!s.detail?.lead || !email.value.trim()) return;
      try { await patch(`/leads/${s.detail.lead.id}`, { email: email.value.trim() }); s.detail.lead.email = email.value.trim(); toast('Email saved'); } catch (e) { toastError(e); }
    };
    $('#sms', el).onclick = () => s.detail?.lead && smsComposer(s.detail.lead, { callId: s.callId });
  }
  const notesDraft = { callId: null, text: '' };

  function wire() {
    $('#list', root).onchange = async (e) => {
      s.listId = Number(e.target.value); store.set('list', s.listId);
      s.leadId = null; await refresh({ keepLead: false });
    };
    root.querySelectorAll('[data-filter]').forEach((b) => {
      b.onclick = async () => { s.filter = b.dataset.filter; store.set('filter', s.filter); await refresh({ keepLead: false }); };
    });
    $('#power', root).onchange = (e) => { s.power = e.target.checked; store.set('power', s.power); toast(s.power ? `Power dialer on — next lead is dialled ${s.settings.power_dialer_delay}s after each outcome` : 'Power dialer off'); };
    $('#qt', root).onclick = () => { s.showQueue = !s.showQueue; paint(); };
    root.querySelector('.queue-list')?.addEventListener('click', async (e) => {
      const item = e.target.closest('[data-lead]');
      if (!item) return;
      if (isLive()) return toast('Finish the current call first.');
      await selectLead(Number(item.dataset.lead)); s.showQueue = false; paint();
    });
    $('#script', root) && ($('#script', root).onchange = (e) => { s.scriptId = e.target.value; store.set('script', s.scriptId); paint(); });
    $('#open-lead', root) && ($('#open-lead', root).onclick = () => openLead(s.detail.lead.id, { onChange: async () => { await selectLead(s.leadId); paint(); } }));
  }

  // ── Live updates ─────────────────────────────────────
  ctx.onCleanup(subscribe((p, kind) => {
    if (kind === 'level') {
      const bars = root.querySelectorAll('#meter i');
      const lit = Math.round(Math.min(1, p.level * 2.2) * bars.length);
      bars.forEach((b, i) => { b.classList.toggle('on', i < lit); b.style.height = `${30 + (i < lit ? 70 * ((i + 1) / bars.length) : 0)}%`; });
      return;
    }
    if (p.status === 'ended' && s.callId && !s.outcome && !s.suggested) s.suggested = 'no_answer';
    paintPanel();
  }));
  ctx.on('call_update', (c) => {
    if (c.id !== s.callId) return;
    if (c.answered_at) markAnswered(c.id);
    s.callStatus = c.status;
    if (!s.outcome) {
      if (c.status === 'busy') s.suggested = 'busy';
      else if (['no-answer', 'canceled', 'failed'].includes(c.status)) s.suggested = 'no_answer';
      else if (c.status === 'completed' && c.answered_at) s.suggested = null;
    }
    paintPanel();
  });
  const tick = setInterval(() => {
    const t = $('#timer', root);
    if (t && isLive() && phone.startedAt) t.textContent = duration((Date.now() - phone.startedAt) / 1000);
    const c = $('#clocks', root);
    if (c && Date.now() % 30_000 < 1000) c.innerHTML = clocks();
  }, 1000);
  ctx.onCleanup(() => { clearInterval(tick); s.countdown?.stop?.(); document.removeEventListener('keydown', onKey); });

  // ── Keyboard ─────────────────────────────────────────
  function onKey(e) {
    if (e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('.overlay')) return;
    const k = e.key;
    if (s.keypad && isLive() && /^[0-9*#]$/.test(k)) { sendDigits(k); return; }
    if (/^[1-9]$/.test(k)) { e.preventDefault(); chooseOutcome(OUTCOMES[Number(k) - 1].key); return; }
    if (k === 'Enter' && !isLive()) { e.preventDefault(); startCall(); }
    if (k === 'Escape' && isLive()) { e.preventDefault(); hangup(); }
    if (k === 'm' || k === 'M') toggleMute();
    if (k === 's' || k === 'S') skip();
  }
  document.addEventListener('keydown', onKey);

  await refresh();
}
