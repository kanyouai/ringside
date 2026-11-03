import { get, post, put } from '../api.js';
import { html, icon, int, outcomeLabel, openModal, toast, toastError, confirmDialog, $ } from '../ui.js';
import { duration, fmtDateTime, UK } from '../time.js';
import { initPhone, phone } from '../phone.js';

const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
// Cheap OpenRouter models with tool calling (prices per 1M tokens in / out, Nov 2026).
const LLM_MODELS = [
  { id: 'openai/gpt-6-luna', label: 'OpenAI GPT-6 Luna', price: '$0.10 / $0.50' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Anthropic Claude Haiku 5.5', price: '$0.10 / $0.50' },
  { id: 'openai/gpt-4.1-nano', label: 'OpenAI GPT-4.1 nano', price: '$0.10 / $0.40' },
  { id: 'openai/gpt-4o-mini', label: 'OpenAI GPT-4o mini', price: '$0.15 / $0.60' },
];
let tab = 'live';

// Live transcript lines per call, kept across re-renders.
const transcripts = new Map(); // callId -> { lines: [{speaker,text}], partial: {lead, agent} }
const tx = (id) => { if (!transcripts.has(id)) transcripts.set(id, { lines: [], partial: {} }); return transcripts.get(id); };

export async function render(root, ctx) {
  const s = { health: null, live: [], campaigns: [], defaults: null, lists: [], settings: null, env: null, listId: Number(ctx.query.list) || null, eligible: null };

  async function load() {
    const [health, live, camp, lists, st] = await Promise.all([
      get('/agent-status').catch((e) => ({ ok: false, detail: e.message })), get('/calls/live'), get('/campaigns'), get('/lists'), get('/settings'),
    ]);
    Object.assign(s, { health, live: live.filter((c) => c.mode === 'ai'), campaigns: camp.campaigns, defaults: camp.defaults, lists, settings: st.settings, env: st.env });
    if (!s.listId) s.listId = lists[0]?.id || null;
    for (const c of s.live) {
      const t = tx(c.id);
      if (!t.lines.length && c.transcript) t.lines = c.transcript.split('\n').map((line) => { const [who, ...rest] = line.split(': '); return { speaker: who === 'Agent' ? 'agent' : 'lead', text: rest.join(': ') }; });
    }
    await loadEligible();
  }

  async function loadEligible() {
    if (!s.listId) { s.eligible = null; return; }
    const leads = await get(`/leads?listId=${s.listId}&mode=ai`);
    s.eligible = { total: leads.length, consent: leads.filter((l) => l.consent_ai_call && !['dnc', 'invalid'].includes(l.badge)).length };
  }

  function paint() {
    root.innerHTML = html`<div class="page">
      <div class="page-head"><div><h1>AI calls</h1><p class="sub">Your own voice agent places the call. Twilio still records it.</p></div>
        <div class="row">${healthPill()}</div></div>
      <div class="tabs"><button data-tab="live" class="${tab === 'live' ? 'active' : ''}">Live & campaigns</button><button data-tab="agent" class="${tab === 'agent' ? 'active' : ''}">Agent settings</button></div>
      <div id="tab"></div></div>`;
    root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; paint(); }; });
    const el = $('#tab', root);
    if (tab === 'live') paintLive(el); else paintAgent(el);
  }

  function healthPill() {
    const h = s.health;
    const detail = typeof h?.detail === 'string' ? h.detail : '';
    return html`<span class="phone-status" title="${detail}"><span class="dot ${h?.ok ? 'ok' : 'bad'}"></span>Agent ${h?.ok ? 'online' : 'offline'} · ${(h?.mode || 'stream').toUpperCase()}</span>`;
  }

  // ── Live & campaigns ────────────────────────────────
  function paintLive(el) {
    const w = s.defaults?.window || { days: [1, 2, 3, 4, 5], start: '09:00', end: '20:00' };
    el.innerHTML = html`<div class="stack" style="gap:16px">
      ${!s.health?.ok ? html`<div class="notice danger">${icon('alert')}<div><b>Your AI agent isn't reachable.</b> Campaigns pause automatically and no AI calls are placed until it's back.
        <div class="small" style="margin-top:2px">${typeof s.health?.detail === 'string' ? s.health.detail : ''} · Health URL: ${s.env.agentHealthUrl || 'not set'}</div></div></div>` : ''}

      <div class="card"><div class="card-head"><h2>Live AI calls</h2><span class="muted small" id="live-count">${s.live.length ? `${s.live.length} active` : 'None right now'}</span></div>
        <div class="card-body" id="live">${s.live.length ? s.live.map(liveCard) : html`<p class="muted">When an AI call is running, its live transcript appears here with a <b>Take over</b> button.</p>`}</div></div>

      <div class="grid cols-2">
        <div class="card"><div class="card-head"><h2>Start AI calls</h2></div>
          <div class="card-body stack">
            <label class="field">List<select id="c-list">${s.lists.map((l) => html`<option value="${l.id}" ${l.id === s.listId ? 'selected' : ''}>${l.name}</option>`)}</select></label>
            ${s.eligible ? html`<div class="notice ${s.eligible.consent ? 'ok' : 'warn'}">${icon(s.eligible.consent ? 'check' : 'alert')}<span>
              <b>${s.eligible.consent}</b> of ${s.eligible.total} leads set to "AI calls" have consent and can be called.
              ${s.eligible.total - s.eligible.consent ? html`<br><span class="small">The rest are skipped — record consent on each lead first.</span>` : ''}</span></div>` : ''}
            <div class="form-grid">
              <label class="field">Max calls at once<input type="number" id="c-conc" min="1" max="10" value="${s.defaults?.maxConcurrent ?? 2}"></label>
              <label class="field">Gap between calls (s)<input type="number" id="c-gap" min="0" value="${s.defaults?.gapSeconds ?? 20}"></label>
              <label class="field">Max attempts per lead<input type="number" id="c-att" min="1" max="5" value="${s.defaults?.maxAttempts ?? 1}"></label>
              <label class="field">Retry after (min)<input type="number" id="c-retry" min="5" value="${s.defaults?.retryDelayMinutes ?? 120}"></label>
              <div class="field full">Calling window (UK time)
                <div class="row wrap"><div class="days" id="c-days">${DAYS.map(([d, l]) => html`<label><input type="checkbox" value="${d}" ${w.days.includes(d) ? 'checked' : ''}>${l}</label>`)}</div>
                <input type="time" id="c-start" value="${w.start}" style="width:auto"><span class="muted">to</span><input type="time" id="c-end" value="${w.end}" style="width:auto"></div></div>
            </div>
            <button class="btn primary" id="c-start-btn" ${s.eligible?.consent ? '' : 'disabled'}>${icon('play')}Start AI calls</button>
          </div></div>

        <div class="card"><div class="card-head"><h2>Test call</h2></div>
          <div class="card-body stack">
            <p class="ink-2">The AI calls your own phone first so you can hear exactly what leads will hear.</p>
            <label class="field">Your number<input id="t-num" value="${s.settings.test_number || ''}" placeholder="+60 12-345 6789"></label>
            <button class="btn" id="t-go">${icon('bot')}Call me with the AI</button>
            <p class="muted small">Test calls skip the calling window and consent checks, and are logged in the audit log.</p>
          </div></div>
      </div>

      <div class="card"><div class="card-head"><h2>Campaigns</h2></div>
        ${s.campaigns.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Campaign</th><th>Status</th><th>Progress</th><th class="hide-sm">Outcomes</th><th></th></tr></thead>
          <tbody>${s.campaigns.map(campaignRow)}</tbody></table></div>` : html`<div class="empty">No campaigns yet.</div>`}</div>
    </div>`;
    wireLive(el);
  }

  function liveCard(c) {
    const t = tx(c.id);
    const started = c.answered_at || c.started_at;
    return html`<div class="card card-pad" style="box-shadow:none;margin-bottom:10px" data-call="${c.id}">
      <div class="row between wrap"><div><b>${c.business || (c.is_test ? 'Test call' : c.to_number)}</b> <span class="muted small">${c.contact_name || ''} · ${c.to_number}</span></div>
        <div class="row"><span class="badge plain"><span class="dot live" style="margin-right:2px"></span>${c.status}</span>
          <span class="tnum muted" data-timer="${started || ''}">${started ? duration((Date.now() - new Date(started)) / 1000) : ''}</span>
          <button class="btn sm primary" data-takeover="${c.id}">${icon('headset')}Take over</button>
          <button class="btn sm" data-hangup="${c.id}">${icon('phoneOff')}</button></div></div>
      <div class="transcript" style="margin-top:12px" data-tx="${c.id}">${bubbles(t)}</div></div>`;
  }

  const bubbles = (t) => html`${t.lines.map((l) => html`<div class="bubble ${l.speaker === 'agent' ? 'agent' : l.speaker === 'event' ? 'event' : 'lead'}">${l.text}</div>`)}
    ${t.partial.lead ? html`<div class="bubble lead partial">${t.partial.lead}</div>` : ''}${t.partial.agent ? html`<div class="bubble agent partial">${t.partial.agent}</div>` : ''}
    ${!t.lines.length && !t.partial.lead && !t.partial.agent ? html`<div class="bubble event">Waiting for the conversation…</div>` : ''}`;

  function campaignRow(c) {
    const total = c.queued + c.placed + c.skipped + c.cancelled;
    const outcomes = Object.entries(c.outcomes).map(([k, v]) => `${v} ${outcomeLabel(k).toLowerCase()}`).join(' · ');
    const statusTone = { running: 'ready', paused: 'needs_tps', stopped: 'invalid', completed: 'called' }[c.status];
    return html`<tr>
      <td><div class="cell-title">${c.name}</div><div class="cell-sub">${fmtDateTime(c.created_at, UK)} · max ${c.settings.maxConcurrent} at once</div></td>
      <td><span class="badge ${statusTone}">${c.status}</span>${c.status === 'running' && !c.inWindow ? html`<div class="cell-sub">waiting for window</div>` : ''}
        ${c.pause_reason ? html`<div class="cell-sub" style="color:var(--danger);max-width:260px">${c.pause_reason}</div>` : ''}</td>
      <td style="min-width:160px"><div class="small tnum">${int(c.placed)} called · ${int(c.queued)} queued${c.active ? ` · ${c.active} live` : ''}${c.skipped ? ` · ${c.skipped} skipped` : ''}</div>
        <div class="progress" style="margin-top:5px"><span style="width:${total ? (c.placed / total) * 100 : 0}%"></span></div></td>
      <td class="hide-sm small ink-2">${outcomes || '—'}</td>
      <td style="text-align:right;white-space:nowrap">
        ${c.status === 'running' ? html`<button class="btn sm" data-camp="pause" data-id="${c.id}">${icon('pause')}Pause</button>` : ''}
        ${c.status === 'paused' ? html`<button class="btn sm" data-camp="resume" data-id="${c.id}">${icon('play')}Resume</button>` : ''}
        ${['running', 'paused'].includes(c.status) ? html`<button class="btn sm ghost subtle-danger" data-camp="stop" data-id="${c.id}">${icon('stop')}Stop</button>` : ''}
      </td></tr>`;
  }

  function wireLive(el) {
    $('#c-list', el).onchange = async (e) => { s.listId = Number(e.target.value); await loadEligible(); paint(); };
    $('#c-start-btn', el).onclick = async () => {
      const days = [...el.querySelectorAll('#c-days input:checked')].map((i) => Number(i.value));
      const list = s.lists.find((l) => l.id === s.listId);
      if (!(await confirmDialog({ title: 'Start AI calls?', message: `The AI agent will call ${s.eligible.consent} consented leads in "${list?.name}" during the window you set.`, confirm: 'Start calling' }))) return;
      try {
        const r = await post('/campaigns', {
          listId: s.listId, name: `${list?.name} – AI`,
          settings: {
            maxConcurrent: Number($('#c-conc', el).value), gapSeconds: Number($('#c-gap', el).value),
            maxAttempts: Number($('#c-att', el).value), retryDelayMinutes: Number($('#c-retry', el).value),
            window: { days, start: $('#c-start', el).value, end: $('#c-end', el).value },
          },
        });
        toast(`Campaign started: ${r.queued} queued${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`);
        await load(); paint();
      } catch (e) {
        if (e.body?.skipped) toastError(new Error(`${e.message} (${e.body.skipped.length} skipped)`)); else toastError(e);
      }
    };
    $('#t-go', el).onclick = async (e) => {
      const to = $('#t-num', el).value.trim();
      if (!to) return toastError(new Error('Enter your own number first.'));
      e.target.disabled = true;
      try {
        if (to !== s.settings.test_number) await put('/settings', { test_number: to });
        const r = await post('/calls/test-ai', { to });
        toast(`Calling you now (call #${r.callId})…`);
      } catch (err) { toastError(err); } finally { e.target.disabled = false; }
    };
    el.querySelectorAll('[data-camp]').forEach((b) => {
      b.onclick = async () => {
        if (b.dataset.camp === 'stop' && !(await confirmDialog({ title: 'Stop campaign?', message: 'Queued calls are cancelled. Calls already live finish normally.', confirm: 'Stop', danger: true }))) return;
        try { await post(`/campaigns/${b.dataset.id}/${b.dataset.camp}`); await load(); paint(); } catch (e) { toastError(e); }
      };
    });
    el.querySelectorAll('[data-takeover]').forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try {
          await initPhone();
          if (!phone.device) throw new Error(phone.error || 'Your browser phone is offline.');
          await post(`/calls/${b.dataset.takeover}/takeover`);
          toast('Transferring to your browser…');
        } catch (e) { toastError(e); b.disabled = false; }
      };
    });
    el.querySelectorAll('[data-hangup]').forEach((b) => {
      b.onclick = async () => { try { await post(`/calls/${b.dataset.hangup}/hangup`); } catch (e) { toastError(e); } };
    });
  }

  // ── Agent settings ──────────────────────────────────
  function paintAgent(el) {
    const st = s.settings;
    el.innerHTML = html`<form class="stack" id="agent-form" style="gap:16px">
      <div class="card"><div class="card-head"><h2>Connection</h2></div><div class="card-body">
        <div class="form-grid">
          <label class="field">Connection mode<select name="agent_mode">
            <option value="" ${!st.agent_mode ? 'selected' : ''}>Use API keys setting (${s.env.agentMode})</option>
            <option value="stream" ${st.agent_mode === 'stream' ? 'selected' : ''}>Media Streams (WebSocket)</option>
            <option value="sip" ${st.agent_mode === 'sip' ? 'selected' : ''}>SIP</option></select></label>
          <div class="field">Endpoints <span class="hint mono">${s.env.agentWsUrl || '—'}<br>${s.env.agentSipUri || 'SIP URI not set'}</span></div>
        </div>
        ${!s.env.agentSecret ? html`<div class="notice danger" style="margin-top:12px">${icon('alert')}<span>AI_AGENT_SHARED_SECRET is not set — your agent can't talk to the dialer.</span></div>` : ''}
      </div></div>

      <div class="card"><div class="card-head"><h2>What the agent says</h2><span class="muted small">Variables: {business} {contactName} {reviews} {previewUrl} {city} {niche}</span></div>
        <div class="card-body stack">
          <label class="field">System prompt<textarea name="agent_system_prompt" rows="14" class="mono">${st.agent_system_prompt}</textarea></label>
          <label class="field">First message<span class="hint">Must say it's an AI assistant calling for Ibrahem.</span><textarea name="agent_first_message" rows="3">${st.agent_first_message}</textarea></label>
          <label class="field">Rules<textarea name="agent_rules" rows="6">${st.agent_rules}</textarea></label>
        </div></div>

      <div class="card"><div class="card-head"><h2>Voice, model & limits</h2></div><div class="card-body">
        <div class="form-grid">
          <label class="field">Voice ID<span class="hint">Blank = Voice ID from Settings → API keys</span><input name="agent_voice" value="${st.agent_voice}"></label>
          <label class="field">LLM model (OpenRouter)<span class="hint">Blank = main model from Settings → API keys. If it fails, the fallback model takes over.</span>
            <select name="agent_model">
              ${[['', 'Use default from API keys (GPT-6 Luna → Claude Haiku 5.5)'], ...LLM_MODELS.map((m) => [m.id, `${m.label} · ${m.price}`])].map(([v, l]) => html`<option value="${v}" ${st.agent_model === v ? 'selected' : ''}>${l}</option>`)}
              ${st.agent_model && !LLM_MODELS.some((m) => m.id === st.agent_model) ? html`<option value="${st.agent_model}" selected>${st.agent_model}</option>` : ''}
            </select></label>
          <label class="field">Max call length (seconds)<input name="agent_max_seconds" type="number" min="30" max="900" value="${st.agent_max_seconds}"></label>
          <label class="field">Answering machine<select name="voicemail_action">
            <option value="hangup" ${st.voicemail_action === 'hangup' ? 'selected' : ''}>Hang up and log voicemail</option>
            <option value="leave_message" ${st.voicemail_action === 'leave_message' ? 'selected' : ''}>Let the agent leave a message</option></select></label>
          <label class="field full">Voicemail message<textarea name="voicemail_message" rows="2">${st.voicemail_message}</textarea></label>
        </div></div></div>
      <div class="row" style="justify-content:flex-end"><button class="btn primary" type="submit">${icon('check')}Save agent settings</button></div>
    </form>`;
    $('#agent-form', el).onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      fd.agent_max_seconds = Number(fd.agent_max_seconds);
      try { const r = await put('/settings', fd); s.settings = r.settings; toast('Agent settings saved — used from the next call'); } catch (err) { toastError(err); }
    };
  }

  await load();
  paint();

  // ── Live updates ────────────────────────────────────
  const refreshLive = async () => {
    s.live = (await get('/calls/live')).filter((c) => c.mode === 'ai');
    const count = $('#live-count', root);
    if (count) count.textContent = s.live.length ? `${s.live.length} active` : 'None right now';
    if (tab === 'live') { const el = $('#live', root); if (el) { el.innerHTML = s.live.length ? html`${s.live.map(liveCard)}` : html`<p class="muted">No AI calls running.</p>`; wireLive($('#tab', root)); } }
  };
  let t1;
  ctx.on('call_update', (c) => { if (c.mode === 'ai') { clearTimeout(t1); t1 = setTimeout(refreshLive, 400); } });
  ctx.on('agent_event', (ev) => {
    const t = tx(ev.callId);
    const who = ev.speaker === 'agent' ? 'agent' : 'lead';
    if (ev.type === 'transcript_partial') t.partial[who] = ev.text;
    else if (ev.type === 'transcript_final') { t.partial[who] = ''; t.lines.push({ speaker: who, text: ev.text }); }
    else if (ev.type === 'tool_call' || ev.type === 'hangup_requested') t.lines.push({ speaker: 'event', text: ev.text || ev.type.replace(/_/g, ' ') });
    else return;
    const box = root.querySelector(`[data-tx="${ev.callId}"]`);
    if (box) { box.innerHTML = bubbles(t); box.scrollTop = box.scrollHeight; } else refreshLive();
  });
  let t2;
  ctx.on('campaign', () => { clearTimeout(t2); t2 = setTimeout(async () => { if (tab !== 'live') return; const c = await get('/campaigns'); s.campaigns = c.campaigns; paint(); }, 600); });
  const timer = setInterval(() => {
    root.querySelectorAll('[data-timer]').forEach((n) => { if (n.dataset.timer) n.textContent = duration((Date.now() - new Date(n.dataset.timer)) / 1000); });
  }, 1000);
  const healthTimer = setInterval(async () => {
    const h = await get('/agent-status').catch(() => null);
    if (h && h.ok !== s.health?.ok) { s.health = h; paint(); }
  }, 15_000);
  ctx.onCleanup(() => { clearInterval(timer); clearInterval(healthTimer); });
}
