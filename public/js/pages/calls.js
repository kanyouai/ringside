import { get, patch, post } from '../api.js';
import { html, icon, OUTCOMES, outcomeTag, outcomeLabel, modeBadge, statusTag, sourceTag, CALL_STATUS, LIVE_STATUSES, openModal, toast, toastError, debounce, money, $ } from '../ui.js';
import { fmtDateTime, duration } from '../time.js';

// Times are shown in the viewer's own time zone.
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
import { navigate } from '../app.js';
import { openLead } from '../lead.js';

const filters = { listId: '', from: '', to: '', mode: '', outcome: '', status: '', source: '', minDuration: '', q: '' };

export async function render(root, ctx) {
  const lists = await get('/lists');
  if (ctx.query.status !== undefined) filters.status = ctx.query.status;
  let calls = [];
  let limit = 100;

  const qs = () => new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== ''))).toString();
  const load = async () => { calls = await get(`/calls?${qs()}&limit=${limit}`); paintTable(); };

  root.innerHTML = html`<div class="page wide" style="max-width:1400px">
    <div class="page-head"><div><h1>Calls</h1><p class="sub">Every call with its line status, outcome, transcript and recording, stored on your server.</p></div>
      <a class="btn" id="export" href="#" data-allow-default="1">${icon('download')}Export CSV</a></div>
    <details class="card card-pad call-filters" ${matchMedia('(min-width: 861px)').matches || Object.values(filters).some(Boolean) ? 'open' : ''}><summary>Search and filters</summary>
      <div class="row wrap" style="gap:10px">
        <div class="search grow" style="min-width:200px">${icon('search')}<input id="f-q" aria-label="Search calls" placeholder="Search business, number, notes, transcript…" value="${filters.q}"></div>
        <select id="f-list" aria-label="Contact list" style="width:auto"><option value="">All lists</option>${lists.map((l) => html`<option value="${l.id}" ${String(l.id) === filters.listId ? 'selected' : ''}>${l.name}</option>`)}</select>
        <select id="f-mode" aria-label="Caller type" style="width:auto"><option value="">Human + AI</option><option value="human" ${filters.mode === 'human' ? 'selected' : ''}>Human</option><option value="ai" ${filters.mode === 'ai' ? 'selected' : ''}>AI</option></select>
        <select id="f-outcome" aria-label="Outcome" style="width:auto"><option value="">Any outcome</option>${[...OUTCOMES, { key: 'missed', label: 'Missed inbound' }].map((o) => html`<option value="${o.key}" ${filters.outcome === o.key ? 'selected' : ''}>${o.label}</option>`)}</select>
        <select id="f-status" style="width:auto" aria-label="Line status"><option value="">Any line status</option>${Object.entries(CALL_STATUS).filter(([k]) => k !== 'prepared').map(([k, l]) => html`<option value="${k}" ${filters.status === k ? 'selected' : ''}>${l}</option>`)}</select>
        <select id="f-source" style="width:auto" aria-label="Outcome set by"><option value="">Outcome set by anyone</option><option value="ai" ${filters.source === 'ai' ? 'selected' : ''}>AI-inferred</option><option value="human" ${filters.source === 'human' ? 'selected' : ''}>Set by a person</option><option value="system" ${filters.source === 'system' ? 'selected' : ''}>Automatic</option></select>
        <select id="f-dur" style="width:auto" aria-label="Length"><option value="">Any length</option><option value="30" ${filters.minDuration === '30' ? 'selected' : ''}>30s+</option><option value="60" ${filters.minDuration === '60' ? 'selected' : ''}>1 min+</option><option value="180" ${filters.minDuration === '180' ? 'selected' : ''}>3 min+</option></select>
        <input type="date" id="f-from" value="${filters.from}" style="width:auto" title="From" aria-label="From date">
        <input type="date" id="f-to" value="${filters.to}" style="width:auto" title="To" aria-label="To date">
      </div>
    </details>
    <div class="card table-wrap" id="tbl"></div>
  </div>`;

  const bind = (id, key, ev = 'change') => { $(id, root).addEventListener(ev, (e) => { filters[key] = e.target.value; limit = 100; load(); }); };
  bind('#f-list', 'listId'); bind('#f-mode', 'mode'); bind('#f-outcome', 'outcome'); bind('#f-dur', 'minDuration'); bind('#f-from', 'from'); bind('#f-to', 'to'); bind('#f-status', 'status'); bind('#f-source', 'source');
  $('#f-q', root).addEventListener('input', debounce((e) => { filters.q = e.target.value.trim(); load(); }, 350));
  $('#export', root).onclick = (e) => { e.preventDefault(); location.href = `/api/calls/export.csv?${qs()}`; };

  function paintTable() {
    const el = $('#tbl', root);
    el.innerHTML = calls.length ? html`<table class="table"><thead><tr>
        <th>When</th><th>Contact</th><th>Type</th><th class="hide-sm">Number</th><th>Line status</th><th>Length</th><th>Outcome</th><th class="hide-sm"><span class="sr-only">Has recording or transcript</span></th></tr></thead>
      <tbody>${calls.map((c) => html`<tr data-id="${c.id}">
        <td class="tnum"><a class="link" href="#/calls/${c.id}">${fmtDateTime(c.started_at || c.created_at, TZ)}</a></td>
        <td><div class="cell-title">${c.business || (c.is_test ? 'Test call' : '—')}</div><div class="cell-sub">${c.contact_name || c.list_name || ''}</div></td>
        <td><span class="row" style="gap:6px">${modeBadge(c.mode)}${c.direction === 'inbound' ? html`<span class="badge plain">Inbound</span>` : ''}</span></td>
        <td class="hide-sm tnum">${c.direction === 'inbound' ? c.from_number : c.to_number}</td>
        <td>${statusTag(c.status)}</td>
        <td class="tnum">${duration(c.duration_sec)}</td>
        <td><span class="row wrap" style="gap:4px">${outcomeTag(c.outcome)}${c.outcome_source === 'ai' ? sourceTag('ai') : ''}</span></td>
        <td class="hide-sm muted">${c.has_recording ? icon('play') : ''}${c.transcript ? icon('file') : ''}</td></tr>`)}</tbody></table>
      ${calls.length >= limit ? html`<div style="padding:12px;text-align:center"><button class="btn" id="more">Load more</button></div>` : ''}`
      : html`<div class="empty"><h3>${Object.values(filters).some(Boolean) ? 'No calls match these filters' : 'No calls yet'}</h3><p>${Object.values(filters).some(Boolean) ? 'Try removing a filter.' : 'Calls made by you or the agent appear here with their transcripts and recordings.'}</p></div>`;
    el.querySelector('tbody')?.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      e.preventDefault();
      history.replaceState(null, '', `#/calls/${tr.dataset.id}`);
      openCall(Number(tr.dataset.id), load);
    });
    $('#more', el) && ($('#more', el).onclick = () => { limit += 100; load(); });
  }

  await load();
  let t;
  ctx.on('call_update', () => { clearTimeout(t); t = setTimeout(load, 1000); });
  if (ctx.params[0]) openCall(Number(ctx.params[0]), load);
}

async function openCall(id, reload) {
  let c;
  try { c = await get(`/calls/${id}`); } catch (e) { toastError(e); return navigate('#/calls'); }
  const live = LIVE_STATUSES.includes(c.status);
  const a = c.analysis;
  const cost = c.cost_estimate
    ? html`<span title="Billed minutes × ${money(c.rate_per_min, c.currency)}/min (Settings → Costs) plus the agent's own estimate of AI usage. Your provider invoices are the real cost.">Estimated cost ${money(c.cost_estimate, c.currency)}</span>`
    : html`<span title="No estimate: the call has not ended, or no rate is set in Settings.">Cost unavailable</span>`;
  openModal({
    drawer: true,
    title: c.business || (c.is_test ? 'Test call' : c.direction === 'inbound' ? c.from_number : c.to_number),
    sub: `${fmtDateTime(c.started_at || c.created_at, TZ)} (${TZ})`,
    body: html`
      <div class="row wrap">${modeBadge(c.mode)}${c.direction === 'inbound' ? html`<span class="badge plain">Inbound</span>` : ''}${c.is_test ? html`<span class="badge plain">Test</span>` : ''}
        <span class="muted small tnum">${duration(c.duration_sec)} · ${cost}</span></div>

      <section><div class="section-title">Phone line</div>
        <div class="row wrap">${statusTag(c.status)}${c.answered_by ? html`<span class="muted small">answered by ${c.answered_by}</span>` : ''}</div>
        ${c.error ? html`<div class="notice ${c.status === 'needs_review' ? 'warn' : 'danger'}" style="margin-top:8px">${icon('alert')}<span>${c.error}</span></div>` : ''}
      </section>

      <section><div class="section-title">Outcome</div>
        <div class="row wrap">${outcomeTag(c.outcome)}${sourceTag(c.outcome_source)}</div>
        ${c.outcome_source === 'ai' ? html`<p class="muted small" style="margin-top:6px">The AI inferred this from the conversation. Check the transcript, and change it below if it is wrong.</p>` : ''}
      </section>

      ${c.messages.length || c.dnc ? html`<section><div class="section-title">Confirmed actions</div><ul class="plain-list">
        ${c.messages.map((m) => html`<li>${icon('sms')} Text ${m.direction === 'inbound' ? 'received' : `sent by ${m.sent_by || 'the app'}`} · ${fmtDateTime(m.created_at, TZ)} <span class="muted small">(${m.status || 'accepted'})</span><div class="ink-2 small">${m.body}</div></li>`)}
        ${c.dnc ? html`<li>${icon('shield')} On the Do-not-call list since ${fmtDateTime(c.dnc.added_at, TZ)} <span class="muted small">(${c.dnc.reason || ''})</span></li>` : ''}</ul></section>` : ''}

      ${c.summary ? html`<section><div class="section-title">Summary${c.mode === 'ai' ? ' (AI-written)' : ''}</div><p>${c.summary}</p></section>` : ''}
      ${a ? html`<section><div class="section-title">What the AI understood</div><dl class="kv">
        ${a.interested != null ? html`<dt>Interested</dt><dd>${a.interested ? 'Yes' : 'No'}</dd>` : ''}
        ${a.email ? html`<dt>Email</dt><dd>${a.email}</dd>` : ''}
        ${a.callback_time ? html`<dt>Call-back</dt><dd>${fmtDateTime(a.callback_time, TZ)}</dd>` : ''}
        ${a.meeting_time ? html`<dt>Meeting requested</dt><dd>${fmtDateTime(a.meeting_time, TZ)} <span class="muted small">(not booked: confirm it yourself)</span></dd>` : ''}
        ${a.do_not_call ? html`<dt>Opt-out</dt><dd>Asked not to be called again</dd>` : ''}
        ${a.outcome_raw && !c.outcome ? html`<dt>Agent said</dt><dd>"${a.outcome_raw}" (not a recognised outcome; set one below)</dd>` : ''}
        ${c.agent_config_version ? html`<dt>Agent version</dt><dd class="mono small">${c.agent_config_version}</dd>` : ''}</dl></section>` : ''}

      <section><div class="section-title">Recording</div>
        ${c.has_recording ? html`<audio controls preload="metadata" src="/api/calls/${c.id}/recording" aria-label="Call recording"></audio>
          <div class="row" style="margin-top:8px"><a class="btn sm" href="/api/calls/${c.id}/recording?download=1">${icon('download')}Download MP3</a>
          <span class="muted small">Stored on your server${c.recording_url_remote ? ' · also on Twilio' : ''}</span></div>`
          : html`<p class="muted">${live ? 'The call is still in progress.' : c.status === 'completed' ? 'No recording available. Recordings arrive a few seconds after a call ends, and may have been deleted by the retention setting.' : 'No recording: the call was not connected.'}</p>`}
      </section>

      ${c.transcript ? html`<section><div class="section-title">Transcript</div><div class="transcript-text">${c.transcript}</div></section>` : ''}

      <section><div class="section-title">Set outcome & notes</div>
        <div class="stack">
          <label class="field">Outcome<select id="oc"><option value="">— none —</option>${OUTCOMES.map((o) => html`<option value="${o.key}" ${c.outcome === o.key ? 'selected' : ''}>${o.label}</option>`)}</select></label>
          <label class="field">Notes<textarea id="nt" rows="4">${c.notes || ''}</textarea></label>
          <div class="row"><button class="btn primary" id="save">Save</button>${c.lead_id ? html`<button class="btn" id="lead">${icon('user')}Contact history</button>` : ''}</div>
        </div></section>
      <section><dl class="kv small"><dt>From</dt><dd class="tnum">${c.from_number || '—'}</dd><dt>To</dt><dd class="tnum">${c.to_number || '—'}</dd>
        <dt>Twilio SID</dt><dd class="mono">${c.twilio_call_sid || '—'}</dd></dl></section>`,
    onMount: (el, close) => {
      $('#save', el).onclick = async () => {
        try {
          const oc = $('#oc', el).value;
          const notes = $('#nt', el).value;
          if (oc && oc !== c.outcome) {
            if (oc === 'callback') { toast('Use the Dialer to schedule a call-back with a time.'); return; }
            await post(`/calls/${c.id}/outcome`, { outcome: oc, notes });
          } else await patch(`/calls/${c.id}`, { notes });
          toast(oc && oc !== c.outcome ? `Saved: ${outcomeLabel(oc)}` : 'Notes saved');
          reload();
        } catch (e) { toastError(e); }
      };
      $('#lead', el) && ($('#lead', el).onclick = () => { close(); openLead(c.lead_id); });
    },
    onClose: () => { if (location.hash.startsWith('#/calls/')) history.replaceState(null, '', '#/calls'); },
  });
}
