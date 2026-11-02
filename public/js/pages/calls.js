import { get, patch, post } from '../api.js';
import { html, icon, OUTCOMES, outcomeTag, outcomeLabel, modeBadge, openModal, toast, toastError, debounce, money, $ } from '../ui.js';
import { fmtDateTime, duration, UK, MY } from '../time.js';
import { navigate } from '../app.js';
import { openLead } from '../lead.js';

const filters = { listId: '', from: '', to: '', mode: '', outcome: '', minDuration: '', q: '' };

export async function render(root, ctx) {
  const lists = await get('/lists');
  let calls = [];
  let limit = 100;

  const qs = () => new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== ''))).toString();
  const load = async () => { calls = await get(`/calls?${qs()}&limit=${limit}`); paintTable(); };

  root.innerHTML = html`<div class="page wide" style="max-width:1400px">
    <div class="page-head"><div><h1>Calls</h1><p class="sub">Every call, recording and transcript — stored on your server.</p></div>
      <a class="btn" id="export" href="#" data-allow-default="1">${icon('download')}Export CSV</a></div>
    <div class="card card-pad" style="margin-bottom:14px">
      <div class="row wrap" style="gap:10px">
        <div class="search grow" style="min-width:200px">${icon('search')}<input id="f-q" placeholder="Search business, number, notes, transcript…" value="${filters.q}"></div>
        <select id="f-list" style="width:auto"><option value="">All lists</option>${lists.map((l) => html`<option value="${l.id}" ${String(l.id) === filters.listId ? 'selected' : ''}>${l.name}</option>`)}</select>
        <select id="f-mode" style="width:auto"><option value="">Human + AI</option><option value="human" ${filters.mode === 'human' ? 'selected' : ''}>Human</option><option value="ai" ${filters.mode === 'ai' ? 'selected' : ''}>AI</option></select>
        <select id="f-outcome" style="width:auto"><option value="">Any outcome</option>${[...OUTCOMES, { key: 'missed', label: 'Missed inbound' }].map((o) => html`<option value="${o.key}" ${filters.outcome === o.key ? 'selected' : ''}>${o.label}</option>`)}</select>
        <select id="f-dur" style="width:auto"><option value="">Any length</option><option value="30" ${filters.minDuration === '30' ? 'selected' : ''}>30s+</option><option value="60" ${filters.minDuration === '60' ? 'selected' : ''}>1 min+</option><option value="180" ${filters.minDuration === '180' ? 'selected' : ''}>3 min+</option></select>
        <input type="date" id="f-from" value="${filters.from}" style="width:auto" title="From (UK date)">
        <input type="date" id="f-to" value="${filters.to}" style="width:auto" title="To (UK date)">
      </div>
    </div>
    <div class="card table-wrap" id="tbl"></div>
  </div>`;

  const bind = (id, key, ev = 'change') => { $(id, root).addEventListener(ev, (e) => { filters[key] = e.target.value; limit = 100; load(); }); };
  bind('#f-list', 'listId'); bind('#f-mode', 'mode'); bind('#f-outcome', 'outcome'); bind('#f-dur', 'minDuration'); bind('#f-from', 'from'); bind('#f-to', 'to');
  $('#f-q', root).addEventListener('input', debounce((e) => { filters.q = e.target.value.trim(); load(); }, 350));
  $('#export', root).onclick = (e) => { e.preventDefault(); location.href = `/api/calls/export.csv?${qs()}`; };

  function paintTable() {
    const el = $('#tbl', root);
    el.innerHTML = calls.length ? html`<table class="table"><thead><tr>
        <th>When (UK)</th><th>Lead</th><th>Type</th><th class="hide-sm">Number</th><th>Length</th><th>Outcome</th><th class="hide-sm"></th></tr></thead>
      <tbody>${calls.map((c) => html`<tr data-id="${c.id}">
        <td class="tnum"><div>${fmtDateTime(c.started_at || c.created_at, UK)}</div></td>
        <td><div class="cell-title">${c.business || (c.is_test ? 'Test call' : '—')}</div><div class="cell-sub">${c.contact_name || c.list_name || ''}</div></td>
        <td><span class="row" style="gap:6px">${modeBadge(c.mode)}${c.direction === 'inbound' ? html`<span class="badge plain">Inbound</span>` : ''}</span></td>
        <td class="hide-sm tnum">${c.direction === 'inbound' ? c.from_number : c.to_number}</td>
        <td class="tnum">${duration(c.duration_sec)}</td>
        <td>${outcomeTag(c.outcome)}${!c.outcome && ['initiated', 'ringing', 'in-progress'].includes(c.status) ? html`<span class="badge plain"><span class="dot live"></span>live</span>` : ''}</td>
        <td class="hide-sm muted">${c.has_recording ? icon('play') : ''}${c.transcript ? icon('file') : ''}</td></tr>`)}</tbody></table>
      ${calls.length >= limit ? html`<div style="padding:12px;text-align:center"><button class="btn" id="more">Load more</button></div>` : ''}`
      : html`<div class="empty"><h3>No calls yet</h3><p>Calls you or the AI make show up here with their recordings.</p></div>`;
    el.querySelector('tbody')?.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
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
  openModal({
    drawer: true,
    title: c.business || (c.is_test ? 'Test call' : c.direction === 'inbound' ? c.from_number : c.to_number),
    sub: `${fmtDateTime(c.started_at || c.created_at, UK)} UK · ${fmtDateTime(c.started_at || c.created_at, MY)} MY`,
    body: html`
      <div class="row wrap">${modeBadge(c.mode)}${c.direction === 'inbound' ? html`<span class="badge plain">Inbound</span>` : ''}${outcomeTag(c.outcome)}
        <span class="muted small tnum">${duration(c.duration_sec)}${c.cost_estimate ? ` · est. ${money(c.cost_estimate)}` : ''}</span></div>

      <section><div class="section-title">Recording</div>
        ${c.has_recording ? html`<audio controls preload="metadata" src="/api/calls/${c.id}/recording"></audio>
          <div class="row" style="margin-top:8px"><a class="btn sm" href="/api/calls/${c.id}/recording?download=1">${icon('download')}Download MP3</a>
          <span class="muted small">Stored on your server${c.recording_url_remote ? ' · also on Twilio' : ''}</span></div>`
          : html`<p class="muted">${['initiated', 'ringing', 'in-progress'].includes(c.status) ? 'Call is still live.' : 'No recording for this call (yet). It appears a few seconds after the call ends.'}</p>`}
      </section>

      ${c.summary ? html`<section><div class="section-title">Summary</div><p>${c.summary}</p></section>` : ''}
      ${c.analysis ? html`<section><div class="section-title">AI result</div><dl class="kv">
        ${c.analysis.interested != null ? html`<dt>Interested</dt><dd>${c.analysis.interested ? 'Yes' : 'No'}</dd>` : ''}
        ${c.analysis.email ? html`<dt>Email</dt><dd>${c.analysis.email}</dd>` : ''}
        ${c.analysis.callback_time ? html`<dt>Call back</dt><dd>${fmtDateTime(c.analysis.callback_time, UK)} UK</dd>` : ''}
        ${c.analysis.meeting_time ? html`<dt>Meeting</dt><dd>${fmtDateTime(c.analysis.meeting_time, UK)} UK</dd>` : ''}
        ${c.analysis.do_not_call ? html`<dt>DNC</dt><dd>Asked not to be called</dd>` : ''}
        ${c.analysis.cost_estimate ? html`<dt>Agent cost</dt><dd>${money(c.analysis.cost_estimate)}</dd>` : ''}</dl></section>` : ''}
      ${c.transcript ? html`<section><div class="section-title">Transcript</div><div class="transcript-text">${c.transcript}</div></section>` : ''}

      <section><div class="section-title">Outcome & notes</div>
        <div class="stack">
          <select id="oc"><option value="">— none —</option>${OUTCOMES.map((o) => html`<option value="${o.key}" ${c.outcome === o.key ? 'selected' : ''}>${o.label}</option>`)}</select>
          <textarea id="nt" rows="4" placeholder="Notes">${c.notes || ''}</textarea>
          <div class="row"><button class="btn primary" id="save">Save</button>${c.lead_id ? html`<button class="btn" id="lead">${icon('user')}Lead timeline</button>` : ''}</div>
        </div></section>
      <section><dl class="kv small"><dt>From</dt><dd class="tnum">${c.from_number || '—'}</dd><dt>To</dt><dd class="tnum">${c.to_number || '—'}</dd>
        <dt>Twilio SID</dt><dd class="mono">${c.twilio_call_sid || '—'}</dd>${c.answered_by ? html`<dt>Answered by</dt><dd>${c.answered_by}</dd>` : ''}</dl></section>`,
    onMount: (el, close) => {
      $('#save', el).onclick = async () => {
        try {
          const oc = $('#oc', el).value;
          const notes = $('#nt', el).value;
          if (oc && oc !== c.outcome) {
            if (oc === 'callback') { toast('Use the dialer to schedule a call-back with a time.'); return; }
            await post(`/calls/${c.id}/outcome`, { outcome: oc, notes });
          } else await patch(`/calls/${c.id}`, { notes });
          toast(oc && oc !== c.outcome ? `Saved — ${outcomeLabel(oc)}` : 'Notes saved');
          reload();
        } catch (e) { toastError(e); }
      };
      $('#lead', el) && ($('#lead', el).onclick = () => { close(); openLead(c.lead_id); });
    },
    onClose: () => { if (location.hash.startsWith('#/calls/')) history.replaceState(null, '', '#/calls'); },
  });
}
