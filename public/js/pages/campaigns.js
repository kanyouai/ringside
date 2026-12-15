import { get, post } from '../api.js';
import { html, icon, int, outcomeLabel, openModal, toast, toastError, confirmDialog, statusTag, $ } from '../ui.js';
import { duration, fmtDateTime } from '../time.js';
import { initPhone, phone } from '../phone.js';
import { session } from '../app.js';

const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const ZONES = ['Europe/London', 'Europe/Dublin', 'Europe/Berlin', 'Europe/Paris', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto', 'Australia/Sydney', 'Pacific/Auckland', 'Asia/Dubai', 'Asia/Kuala_Lumpur', 'Asia/Singapore'];

// Live transcript lines per call, kept across re-renders.
const transcripts = new Map();
const tx = (id) => { if (!transcripts.has(id)) transcripts.set(id, { lines: [], partial: {} }); return transcripts.get(id); };

export async function render(root, ctx) {
  const s = { health: null, live: [], campaigns: [], control: null, defaults: null, lists: [] };

  async function load() {
    const [health, live, camp, lists] = await Promise.all([
      get('/agent-status').catch((e) => ({ ok: false, detail: e.message })), get('/calls/live'), get('/campaigns'), get('/lists'),
    ]);
    Object.assign(s, { health, live: live.filter((c) => c.mode === 'ai'), campaigns: camp.campaigns, control: camp.control, defaults: camp.defaults, lists });
    for (const c of s.live) {
      const t = tx(c.id);
      if (!t.lines.length && c.transcript) t.lines = c.transcript.split('\n').map((line) => { const [who, ...rest] = line.split(': '); return { speaker: who === 'Agent' ? 'agent' : 'lead', text: rest.join(': ') }; });
    }
  }

  function paint() {
    const ctl = s.control;
    root.innerHTML = html`<div class="page">
      <div class="page-head"><div><h1>Campaigns</h1><p class="sub">The AI agent calls contacts who have recorded consent, inside the hours you choose.</p></div>
        <div class="row wrap">
          <span class="phone-status" title="${typeof s.health?.detail === 'string' ? s.health.detail : ''}"><span class="dot ${s.health?.ok ? 'ok' : 'bad'}"></span>Agent ${s.health?.ok ? 'ready' : 'unavailable'}</span>
          <button class="btn primary" id="new-camp" ${ctl.aiCallsStopped ? 'disabled' : ''}>${icon('play')}New campaign</button></div></div>

      ${ctl.aiCallsStopped ? html`<div class="notice danger" role="status">${icon('stop')}<div><b>AI calling is stopped for the whole app.</b> No campaign or test call will dial until an administrator resumes it.
          ${session.user.role === 'admin' ? html`<div style="margin-top:8px"><button class="btn sm" id="resume-all">${icon('play')}Resume AI calling</button></div>` : ''}</div></div>`
        : !s.health?.ok ? html`<div class="notice danger">${icon('alert')}<div><b>Agent service is unavailable.</b> Campaigns pause automatically and no AI call is placed until it is back.
          <details class="diag"><summary>Technical details</summary><span class="mono small">${typeof s.health?.detail === 'string' ? s.health.detail : JSON.stringify(s.health?.detail)}</span></details></div></div>` : ''}

      <div class="card" style="margin-top:16px"><div class="card-head"><h2>Live AI calls</h2>
          <span class="row"><span class="muted small" id="live-count">${s.live.length ? `${s.live.length} live · limit ${ctl.maxConcurrentAiCalls} at once` : 'None right now'}</span></span></div>
        <div class="card-body" id="live">${liveBody()}</div></div>

      <div class="card" style="margin-top:16px"><div class="card-head"><h2>Campaigns</h2></div>
        ${s.campaigns.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Campaign</th><th>Status</th><th>Progress</th><th class="hide-sm">Outcomes</th><th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${s.campaigns.map(campaignRow)}</tbody></table></div>`
          : html`<div class="empty"><h3>No campaigns yet</h3><p>Start with a <a class="link" href="#/agent?test=1">test call</a> to your own phone, then create a campaign for a contact list.</p></div>`}
        <div class="card-body muted small"><b>Pause</b> stops new calls; calls already in progress continue. <b>Stop</b> also cancels everyone still waiting. Neither hangs up a live call.</div></div>

      <div class="card danger-zone" style="margin-top:16px"><div class="card-head"><h2>Emergency controls</h2></div>
        <div class="card-body row wrap">
          <button class="btn subtle-danger" id="stop-all" ${ctl.aiCallsStopped ? 'disabled' : ''}>${icon('stop')}Stop all AI calling</button>
          <button class="btn subtle-danger" id="end-active" ${s.live.length ? '' : 'disabled'}>${icon('phoneOff')}End all live AI calls</button>
          <span class="muted small grow">Stop blocks every new AI call in the app, including tests. Ending live calls hangs up on the people currently on the phone.</span>
        </div></div>
    </div>`;
    wire();
  }

  const liveBody = () => (s.live.length ? html`${s.live.map(liveCard)}` : html`<p class="muted">When an AI call is running, its live transcript appears here with <b>Take over</b> and <b>Hang up</b> buttons.</p>`);

  function liveCard(c) {
    const t = tx(c.id);
    const started = c.answered_at || c.started_at;
    return html`<div class="card card-pad live-card" data-call="${c.id}">
      <div class="row between wrap"><div><b>${c.business || (c.is_test ? 'Test call' : c.to_number)}</b> <span class="muted small">${c.contact_name || ''} · ${c.to_number}</span></div>
        <div class="row">${statusTag(c.status)}
          <span class="tnum muted" data-timer="${started || ''}">${started ? duration((Date.now() - new Date(started)) / 1000) : ''}</span>
          ${session.demo ? '' : html`<button class="btn sm primary" data-takeover="${c.id}">${icon('headset')}Take over</button>`}
          <button class="btn sm" data-hangup="${c.id}" aria-label="Hang up this call">${icon('phoneOff')}Hang up</button></div></div>
      <div class="transcript" style="margin-top:12px" data-tx="${c.id}" aria-live="polite">${bubbles(t)}</div></div>`;
  }

  const bubbles = (t) => html`${t.lines.map((l) => html`<div class="bubble ${l.speaker === 'agent' ? 'agent' : l.speaker === 'event' ? 'event' : 'lead'}">${l.text}</div>`)}
    ${t.partial.lead ? html`<div class="bubble lead partial">${t.partial.lead}</div>` : ''}
    ${!t.lines.length && !t.partial.lead ? html`<div class="bubble event">Waiting for the conversation…</div>` : ''}`;

  function campaignRow(c) {
    const total = c.queued + c.placed + c.skipped + c.cancelled;
    const outcomes = Object.entries(c.outcomes).map(([k, v]) => `${v} ${outcomeLabel(k).toLowerCase()}`).join(' · ');
    const tone = { running: 'ready', paused: 'needs_tps', stopped: 'invalid', completed: 'called' }[c.status];
    const waiting = c.status === 'running' && (c.notStartedYet ? `starts ${fmtDateTime(c.settings.startAt, c.settings.timezone)}` : !c.inWindow ? 'waiting for calling hours' : '');
    return html`<tr>
      <td><div class="cell-title">${c.name}</div><div class="cell-sub">${fmtDateTime(c.created_at, c.settings.timezone)} · ${c.settings.window.start}–${c.settings.window.end} ${c.settings.timezone} · max ${c.settings.maxConcurrent} at once</div></td>
      <td><span class="badge ${tone}">${c.status}</span>${waiting ? html`<div class="cell-sub">${waiting}</div>` : ''}
        ${c.pause_reason ? html`<div class="cell-sub" style="color:var(--danger);max-width:260px">${c.pause_reason}</div>` : ''}
        ${c.review ? html`<div class="cell-sub" style="color:var(--warn)"><a class="link" href="#/calls">${c.review} need review</a></div>` : ''}</td>
      <td style="min-width:170px"><div class="small tnum">${int(c.placed)} called · ${int(c.queued)} waiting${c.active ? ` · ${c.active} live` : ''}${c.skipped ? ` · ${c.skipped} skipped` : ''}</div>
        <div class="progress" style="margin-top:5px" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${c.placed}"><span style="width:${total ? (c.placed / total) * 100 : 0}%"></span></div></td>
      <td class="hide-sm small ink-2">${outcomes || '—'}</td>
      <td style="text-align:right;white-space:nowrap">
        ${c.status === 'running' ? html`<button class="btn sm" data-camp="pause" data-id="${c.id}" title="Stops new calls. Live calls continue.">${icon('pause')}Pause</button>` : ''}
        ${c.status === 'paused' ? html`<button class="btn sm" data-camp="resume" data-id="${c.id}">${icon('play')}Resume</button>` : ''}
        ${['running', 'paused'].includes(c.status) ? html`<button class="btn sm ghost subtle-danger" data-camp="stop" data-id="${c.id}">${icon('stop')}Stop</button>` : ''}
      </td></tr>`;
  }

  function wire() {
    $('#new-camp', root).onclick = () => newCampaign();
    $('#resume-all', root) && ($('#resume-all', root).onclick = async () => { try { await post('/ai-calling/resume'); toast('AI calling resumed.'); await load(); paint(); } catch (e) { toastError(e); } });
    $('#stop-all', root).onclick = async () => {
      if (!(await confirmDialog({ title: 'Stop all AI calling?', message: 'No campaign or test call will dial until an administrator resumes AI calling. Calls already in progress continue.', confirm: 'Stop AI calling', danger: true }))) return;
      try { await post('/ai-calling/stop'); toast('AI calling stopped.'); await load(); paint(); } catch (e) { toastError(e); }
    };
    $('#end-active', root).onclick = async () => {
      if (!(await confirmDialog({ title: `End ${s.live.length} live AI call${s.live.length === 1 ? '' : 's'}?`, message: 'This hangs up on the people on those calls right now. It does not stop new calls; use "Stop all AI calling" for that.', confirm: 'Hang up now', danger: true }))) return;
      try { const r = await post('/ai-calling/end-active'); toast(`Ended ${r.ended} of ${r.live} live calls.`); await load(); paint(); } catch (e) { toastError(e); }
    };
    root.querySelectorAll('[data-camp]').forEach((b) => {
      b.onclick = async () => {
        if (b.dataset.camp === 'stop' && !(await confirmDialog({ title: 'Stop this campaign?', message: 'Everyone still waiting is cancelled. Calls already in progress finish normally. A stopped campaign cannot be restarted.', confirm: 'Stop campaign', danger: true }))) return;
        try { await post(`/campaigns/${b.dataset.id}/${b.dataset.camp}`); await load(); paint(); } catch (e) { toastError(e); }
      };
    });
    wireLive();
  }

  function wireLive() {
    root.querySelectorAll('[data-takeover]').forEach((b) => {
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
    root.querySelectorAll('[data-hangup]').forEach((b) => {
      b.onclick = async () => { try { await post(`/calls/${b.dataset.hangup}/hangup`); toast('Hanging up…'); } catch (e) { toastError(e); } };
    });
  }

  // ── New campaign: settings → preview (who is in and out, and why) → confirm ──
  function newCampaign() {
    if (!s.lists.length) return toastError(new Error('Import a contact list first (Contacts).'));
    const d = s.defaults;
    const tz = d.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    openModal({
      title: 'New AI campaign', size: 'lg',
      sub: 'Only contacts with recorded AI-call consent, a valid number and no Do-not-call or TPS block are called. Importing a number is not consent.',
      body: html`<form class="stack" id="camp-form">
        <div class="form-grid">
          <label class="field">Contact list<select name="listId">${s.lists.map((l) => html`<option value="${l.id}">${l.name} (${int(l.lead_count)})</option>`)}</select></label>
          <label class="field">Campaign name<input name="name" maxlength="120" placeholder="Optional"></label>
          <label class="field">Time zone for calling hours<span class="hint">Use the time zone of the people you are calling.</span>
            <input name="timezone" list="tz-list" value="${tz}" required><datalist id="tz-list">${ZONES.map((z) => html`<option value="${z}">`)}</datalist></label>
          <label class="field">Start<span class="hint">Empty = as soon as calling hours allow.</span><input name="startAt" type="datetime-local"></label>
          <div class="field full">Calling hours
            <div class="row wrap"><div class="days" role="group" aria-label="Calling days">${DAYS.map(([n, l]) => html`<label><input type="checkbox" name="days" value="${n}" ${d.window.days.includes(n) ? 'checked' : ''}>${l}</label>`)}</div>
              <input type="time" name="start" value="${d.window.start}" style="width:auto" aria-label="From"><span class="muted">to</span><input type="time" name="end" value="${d.window.end}" style="width:auto" aria-label="Until"></div></div>
          <label class="field">Calls at once<input name="maxConcurrent" type="number" min="1" max="10" value="${d.maxConcurrent}"></label>
          <label class="field">Seconds between calls<input name="gapSeconds" type="number" min="0" value="${d.gapSeconds}"></label>
          <label class="field">Attempts per contact<span class="hint">Only no-answer, busy and voicemail are retried.</span><input name="maxAttempts" type="number" min="1" max="5" value="${d.maxAttempts}"></label>
          <label class="field">Retry after (minutes)<input name="retryDelayMinutes" type="number" min="10" value="${d.retryDelayMinutes}"></label>
        </div>
        <div id="camp-preview"></div>
      </form>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn" id="camp-check">${icon('search')}Preview contacts</button><button class="btn primary" id="camp-go" disabled>${icon('play')}Launch</button>`,
      onMount: (el, close) => {
        const f = $('#camp-form', el);
        let previewed = null;
        const body = () => {
          const fd = new FormData(f);
          return {
            listId: Number(fd.get('listId')), name: fd.get('name') || undefined,
            settings: {
              timezone: fd.get('timezone'), startAt: fd.get('startAt') ? new Date(fd.get('startAt')).toISOString() : null,
              window: { days: fd.getAll('days').map(Number), start: fd.get('start'), end: fd.get('end') },
              maxConcurrent: Number(fd.get('maxConcurrent')), gapSeconds: Number(fd.get('gapSeconds')),
              maxAttempts: Number(fd.get('maxAttempts')), retryDelayMinutes: Number(fd.get('retryDelayMinutes')),
            },
          };
        };
        // Changing a setting invalidates the preview; ticking the confirmation box (inside the preview) does not.
        f.addEventListener('input', (e) => {
          if (e.target.closest('#camp-preview')) return;
          previewed = null;
          $('#camp-go', el).disabled = true;
          $('#camp-preview', el).innerHTML = '';
        });
        $('#camp-check', el).onclick = async () => {
          const out = $('#camp-preview', el);
          out.innerHTML = html`<p class="muted">Checking every contact…</p>`;
          try {
            const r = await post('/campaigns/preview', body());
            previewed = r;
            const reasons = {};
            for (const x of r.excluded) for (const why of x.reasons) reasons[why.message] = (reasons[why.message] || 0) + 1;
            out.innerHTML = html`<div class="notice ${r.eligible.length ? 'ok' : 'warn'}">${icon(r.eligible.length ? 'check' : 'alert')}<span>
                Of the <b>${int(r.eligible.length + r.excluded.length)}</b> contacts in this list set to "AI calls", <b>${int(r.eligible.length)}</b> will be called and <b>${int(r.excluded.length)}</b> ${r.excluded.length === 1 ? 'is' : 'are'} excluded.
                <span class="muted">Contacts set to "I call" are never included.</span></span></div>
              ${Object.keys(reasons).length ? html`<div class="section-title" style="margin-top:12px">Why contacts are excluded</div>
                <ul class="reasons">${Object.entries(reasons).map(([m, n]) => html`<li><span class="tnum">${n}</span> ${m}</li>`)}</ul>
                <details class="diag"><summary>Show excluded contacts</summary><div class="table-wrap" style="max-height:220px"><table class="table"><tbody>
                  ${r.excluded.slice(0, 200).map((x) => html`<tr><td>${x.business || x.contact || '—'}</td><td class="tnum">${x.phone || ''}</td><td class="small">${x.reasons.map((y) => y.message).join(' ')}</td></tr>`)}</tbody></table></div></details>` : ''}
              ${r.eligible.length ? html`<label class="check" style="margin-top:12px"><input type="checkbox" id="camp-ok"><span>I confirm these ${int(r.eligible.length)} contacts agreed to automated calls and may be called during these hours (${r.settings.window.start}–${r.settings.window.end}, ${r.settings.timezone}).</span></label>` : ''}`;
            const ok = $('#camp-ok', el);
            if (ok) ok.onchange = () => { $('#camp-go', el).disabled = !ok.checked; };
          } catch (e) { out.innerHTML = html`<div class="notice danger" role="alert">${icon('alert')}<span>${e.message}</span></div>`; }
        };
        $('#camp-go', el).onclick = async (e) => {
          if (!previewed) return;
          e.target.disabled = true;
          try {
            const r = await post('/campaigns', { ...body(), confirm: true });
            toast(`Campaign started: ${r.queued} contacts waiting${r.skipped.length ? `, ${r.skipped.length} excluded` : ''}.`);
            close();
            await load(); paint();
          } catch (err) { e.target.disabled = false; toastError(err); }
        };
      },
    });
  }

  await load();
  paint();
  if (ctx.query.new === '1' && !s.control.aiCallsStopped) newCampaign();

  // ── Live updates ────────────────────────────────────
  const refreshLive = async () => {
    s.live = (await get('/calls/live')).filter((c) => c.mode === 'ai');
    const el = $('#live', root);
    if (el) { el.innerHTML = liveBody(); wireLive(); }
    const count = $('#live-count', root);
    if (count) count.textContent = s.live.length ? `${s.live.length} live · limit ${s.control.maxConcurrentAiCalls} at once` : 'None right now';
    const end = $('#end-active', root);
    if (end) end.disabled = !s.live.length;
  };
  let t1;
  ctx.on('call_update', (c) => { if (c.mode === 'ai') { clearTimeout(t1); t1 = setTimeout(refreshLive, 400); } });
  ctx.on('agent_event', (ev) => {
    const t = tx(ev.callId);
    const who = ev.speaker === 'agent' ? 'agent' : 'lead';
    if (ev.type === 'transcript_partial') t.partial[who] = ev.text;
    else if (ev.type === 'transcript_final') { t.partial[who] = ''; t.lines.push({ speaker: who, text: ev.text }); }
    else if (ev.type === 'tool_call' || ev.type === 'hangup_requested' || ev.type === 'status') t.lines.push({ speaker: 'event', text: ev.text || ev.type.replace(/_/g, ' ') });
    else return;
    const box = root.querySelector(`[data-tx="${ev.callId}"]`);
    if (box) { box.innerHTML = bubbles(t); box.scrollTop = box.scrollHeight; } else refreshLive();
  });
  let t2;
  ctx.on('campaign', () => { clearTimeout(t2); t2 = setTimeout(async () => { if (document.querySelector('.overlay')) return; await load(); paint(); }, 600); });
  const timer = setInterval(() => {
    root.querySelectorAll('[data-timer]').forEach((n) => { if (n.dataset.timer) n.textContent = duration((Date.now() - new Date(n.dataset.timer)) / 1000); });
  }, 1000);
  const healthTimer = setInterval(async () => {
    const h = await get('/agent-status').catch(() => null);
    if (h && h.ok !== s.health?.ok && !document.querySelector('.overlay')) { s.health = h; paint(); }
  }, 15_000);
  ctx.onCleanup(() => { clearInterval(timer); clearInterval(healthTimer); });
}
