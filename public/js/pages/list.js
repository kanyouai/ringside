import { get, post, patch, del, upload } from '../api.js';
import { html, icon, badge, modeBadge, BADGES, LEAD_STATUS, int, openModal, confirmDialog, toast, toastError, debounce, $ } from '../ui.js';
import { navigate } from '../app.js';
import { openLead } from '../lead.js';
import { toLocalInput, UK } from '../time.js';

const PAGE = 300;

export async function render(root, ctx) {
  const listId = Number(ctx.params[0]);
  const state = { filter: '', q: '', mode: '', selected: new Set(), limit: PAGE, list: null, leads: [] };

  const load = async () => {
    const qs = new URLSearchParams({ listId, ...(state.q ? { q: state.q } : {}), ...(state.mode ? { mode: state.mode } : {}) });
    [state.list, state.leads] = await Promise.all([get(`/lists/${listId}`), get(`/leads?${qs}`)]);
    paint();
  };

  const visible = () => (state.filter ? state.leads.filter((l) => l.badge === state.filter) : state.leads);

  const paint = () => {
    const l = state.list;
    const rows = visible();
    const checking = l.progress.done < l.progress.total;
    const chipCounts = Object.fromEntries(Object.keys(BADGES).map((b) => [b, state.leads.filter((x) => x.badge === b).length]));
    root.innerHTML = html`<div class="page wide" style="max-width:1400px">
      <div class="crumbs"><a href="#/lists">Leads</a> / ${l.name}</div>
      <div class="page-head">
        <div><h1 class="row">${l.name}${l.archived ? html`<span class="badge plain">Archived</span>` : ''}</h1>
          <p class="sub">${int(l.lead_count)} leads · ${l.default_country}${l.paid_checks ? ' · paid line checks on' : ''}</p></div>
        <div class="row wrap">
          <a class="btn" href="/api/lists/${l.id}/export.csv" data-allow-default="1">${icon('download')}Export</a>
          <button class="btn" id="more">${icon('more')}Manage</button>
          <a class="btn" href="#/ai?list=${l.id}">${icon('bot')}AI calls</a>
          <a class="btn primary" href="#/dialer?list=${l.id}">${icon('phone')}Open dialer</a>
        </div>
      </div>

      ${checking ? html`<div class="card card-pad" style="margin-bottom:14px"><div class="row between"><b>Checking numbers…</b><span class="tnum muted">Checked ${int(l.progress.done)} / ${int(l.progress.total)}</span></div>
        <div class="progress" style="margin-top:8px"><span style="width:${(l.progress.done / Math.max(1, l.progress.total)) * 100}%"></span></div></div>` : ''}

      ${l.badges.needs_tps ? html`<div class="notice warn" style="margin-bottom:14px">${icon('shield')}
        <div class="grow"><b>${int(l.badges.needs_tps)} UK numbers need a TPS check</b> before you can call them. Screen them with a TPS service, then import the result.</div>
        <button class="btn sm" id="tps-import">Import screened file</button></div>` : ''}

      <div class="row wrap" style="margin-bottom:12px;gap:10px">
        <div class="chips">
          <button class="chip ${!state.filter ? 'active' : ''}" data-f="">All <span class="count">${int(state.leads.length)}</span></button>
          ${Object.entries(BADGES).filter(([b]) => chipCounts[b]).map(([b, label]) => html`<button class="chip ${state.filter === b ? 'active' : ''}" data-f="${b}">${label} <span class="count">${chipCounts[b]}</span></button>`)}
        </div>
        <div class="row" style="margin-left:auto">
          <select id="mode" style="width:auto"><option value="">Any mode</option><option value="human" ${state.mode === 'human' ? 'selected' : ''}>I call</option><option value="ai" ${state.mode === 'ai' ? 'selected' : ''}>AI calls</option></select>
          <div class="search" style="width:240px">${icon('search')}<input id="q" placeholder="Search name, number, city…" value="${state.q}"></div>
        </div>
      </div>

      <div class="card table-wrap">
        ${rows.length ? html`<table class="table"><thead><tr>
          <th class="check"><input type="checkbox" id="all" ${rows.length && rows.every((r) => state.selected.has(r.id)) ? 'checked' : ''} aria-label="Select all"></th>
          <th>Business</th><th>Phone</th><th class="hide-sm">City</th><th class="hide-sm">Trade</th><th>Status</th><th>Mode</th><th class="hide-sm">Calls</th>
        </tr></thead><tbody>
          ${rows.slice(0, state.limit).map((r) => html`<tr data-id="${r.id}" class="${state.selected.has(r.id) ? 'selected' : ''}">
            <td class="check"><input type="checkbox" data-sel="${r.id}" ${state.selected.has(r.id) ? 'checked' : ''} aria-label="Select"></td>
            <td><div class="cell-title">${r.business || '—'}</div><div class="cell-sub">${r.contact_name || ''}</div></td>
            <td class="tnum"><div>${r.phone_national || r.phone_raw || '—'}</div><div class="cell-sub">${r.line_type ? r.line_type.replace(/_/g, ' ') : ''}</div></td>
            <td class="hide-sm">${r.city || ''}</td>
            <td class="hide-sm">${r.niche || ''}</td>
            <td>${badge(r.badge)}${r.status !== 'new' && r.badge !== 'dnc' ? html`<div class="cell-sub" style="margin-top:2px">${LEAD_STATUS[r.status]}</div>` : ''}</td>
            <td>${modeBadge(r.call_mode)}${r.call_mode === 'ai' && !r.consent_ai_call ? html`<div class="cell-sub" style="color:var(--warn)">no consent</div>` : ''}</td>
            <td class="hide-sm tnum">${r.attempts || ''}</td>
          </tr>`)}
        </tbody></table>
        ${rows.length > state.limit ? html`<div style="padding:12px;text-align:center"><button class="btn" id="more-rows">Show ${Math.min(PAGE, rows.length - state.limit)} more of ${int(rows.length - state.limit)}</button></div>` : ''}`
        : html`<div class="empty"><h3>No leads match</h3><p>Try another filter or search.</p></div>`}
      </div>

      ${state.selected.size ? html`<div class="bulkbar">
        <b class="tnum">${state.selected.size} selected</b><span class="sep"></span>
        <button class="btn sm" data-bulk="mode_human">${icon('user')}I call</button>
        <button class="btn sm" data-bulk="mode_ai">${icon('bot')}AI calls</button>
        <span class="sep"></span>
        <button class="btn sm" data-bulk="tps_clear">TPS clear…</button>
        <button class="btn sm" data-bulk="priority">Priority…</button>
        <button class="btn sm" data-bulk="reset_status">Reset status</button>
        <button class="btn sm" data-bulk="dnc">Do not call</button>
        <button class="btn sm" data-bulk="delete">${icon('trash')}</button>
        <span class="sep"></span>
        <button class="btn sm icon" data-bulk="clear" title="Clear selection">${icon('x')}</button>
      </div>` : ''}
    </div>`;
    wire();
  };

  const wire = () => {
    root.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => { state.filter = b.dataset.f; state.limit = PAGE; paint(); }; });
    const q = $('#q', root);
    q.oninput = debounce(() => { state.q = q.value.trim(); load().then(() => { const n = $('#q', root); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }); }, 350);
    $('#mode', root).onchange = (e) => { state.mode = e.target.value; load(); };
    $('#more-rows', root) && ($('#more-rows', root).onclick = () => { state.limit += PAGE; paint(); });
    $('#all', root) && ($('#all', root).onchange = (e) => {
      for (const r of visible()) e.target.checked ? state.selected.add(r.id) : state.selected.delete(r.id);
      paint();
    });
    $('#tps-import', root) && ($('#tps-import', root).onclick = () => tpsImport(listId, load));
    $('#more', root).onclick = () => manage(state.list, load);
    const tbody = root.querySelector('tbody');
    tbody?.addEventListener('click', (e) => {
      const sel = e.target.closest('[data-sel]');
      if (sel) { const id = Number(sel.dataset.sel); sel.checked ? state.selected.add(id) : state.selected.delete(id); paint(); return; }
      if (e.target.closest('td.check')) return;
      const tr = e.target.closest('tr[data-id]');
      if (tr) openLead(Number(tr.dataset.id), { onChange: load });
    });
    root.querySelectorAll('[data-bulk]').forEach((b) => { b.onclick = () => bulk(b.dataset.bulk); });
  };

  const bulk = async (action) => {
    if (action === 'clear') { state.selected.clear(); return paint(); }
    const ids = [...state.selected];
    let value;
    if (action === 'tps_clear') {
      value = await askTpsDate(ids.length);
      if (!value) return;
    }
    if (action === 'priority') {
      value = await askPriority();
      if (value === null) return;
    }
    if (action === 'delete' && !(await confirmDialog({ title: `Delete ${ids.length} leads?`, message: 'Their call history stays, but the leads are removed from this list.', confirm: 'Delete', danger: true }))) return;
    if (action === 'dnc' && !(await confirmDialog({ title: `Mark ${ids.length} leads Do-not-call?`, message: 'These numbers will be blocked forever.', confirm: 'Mark DNC', danger: true }))) return;
    try {
      const r = await post('/leads/bulk', { ids, action, value });
      toast(`${r.changed} updated${r.skippedNoConsent ? ` · ${r.skippedNoConsent} have no AI consent yet, so they won't be AI-called` : ''}`, { ms: r.skippedNoConsent ? 7000 : 3500 });
      if (action === 'delete') state.selected.clear();
      await load();
    } catch (e) { toastError(e); }
  };

  await load();
  let t;
  ctx.on('lookup_progress', (p) => { if (p.listId === listId) { clearTimeout(t); t = setTimeout(load, 500); } });
}

function askTpsDate(count) {
  return new Promise((resolve) => {
    let v = null;
    openModal({
      title: 'Mark as TPS screened (clear)',
      sub: `For ${count} selected leads. Only do this if you screened these numbers against TPS/CTPS.`,
      body: html`<label class="field">Date screened (UK)<input type="datetime-local" id="d" value="${toLocalInput(new Date(), UK)}"></label>
        <p class="muted small" style="margin-top:8px">This is logged. Checks older than 28 days need redoing.</p>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Mark clear</button>`,
      onMount: (el, close) => { $('#ok', el).onclick = () => { v = $('#d', el).value; close(); }; },
      onClose: () => resolve(v ? new Date(v).toISOString() : null),
    });
  });
}

function askPriority() {
  return new Promise((resolve) => {
    let v = null;
    openModal({
      title: 'Set priority', sub: 'Higher numbers are called first.',
      body: html`<label class="field">Priority<input type="number" id="p" value="5" min="0" max="100"></label>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="ok">Set</button>`,
      onMount: (el, close) => { $('#ok', el).onclick = () => { v = Number($('#p', el).value); close(); }; },
      onClose: () => resolve(v),
    });
  });
}

function tpsImport(listId, reload) {
  openModal({
    title: 'Import TPS screening results',
    sub: 'Upload the CSV your TPS screening service sent back. Numbers are matched to leads in this list.',
    body: html`<div class="stack">
      <input type="file" id="f" accept=".csv,.xlsx,.xls">
      <label class="field">If the file has no TPS status column, the numbers in it are…
        <select id="assume"><option value="clear">Clear to call (a "clean" list)</option><option value="registered">Registered on TPS (a "remove" list)</option></select></label>
      <label class="field">Screened on<input type="date" id="d" value="${new Date().toISOString().slice(0, 10)}"></label>
    </div>`,
    foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">${icon('upload')}Import</button>`,
    onMount: (el, close) => {
      $('#go', el).onclick = async () => {
        const f = $('#f', el).files[0];
        if (!f) return toastError(new Error('Choose the file first.'));
        const form = new FormData();
        form.append('file', f);
        form.append('assume', $('#assume', el).value);
        form.append('checkedAt', $('#d', el).value);
        try {
          const r = await upload(`/lists/${listId}/tps-import`, form);
          toast(`TPS: ${r.clear} clear · ${r.registered} registered · ${r.unmatched} not matched`, { ms: 6000 });
          close(); reload();
        } catch (e) { toastError(e); }
      };
    },
  });
}

async function manage(list, reload) {
  const est = await get(`/lists/${list.id}/estimate`).catch(() => null);
  openModal({
    title: 'Manage list',
    body: html`<div class="stack">
      <label class="field">Name<div class="row"><input id="name" value="${list.name}"><button class="btn" id="rename">Rename</button></div></label>
      <div class="divider"></div>
      <label class="switch"><input type="checkbox" id="paid" ${list.paid_checks ? 'checked' : ''}><span><b>Paid line checks</b> (line type + active line)</span></label>
      ${est ? html`<p class="muted small" style="margin-left:43px;margin-top:-6px">Re-checking all ${int(est.numbers)} numbers with paid checks costs about <b>$${est.total.toFixed(2)}</b>.</p>` : ''}
      <div class="row wrap"><button class="btn" id="recheck">${icon('refresh')}Re-check all numbers</button><button class="btn" id="tps">${icon('shield')}Import TPS results</button></div>
      <div class="divider"></div>
      <div class="row wrap"><button class="btn" id="archive">${list.archived ? 'Unarchive' : 'Archive'}</button>
        <button class="btn subtle-danger" id="delete">${icon('trash')}Delete list</button></div>
    </div>`,
    onMount: (el, close) => {
      const act = (fn) => async () => { try { await fn(); } catch (e) { toastError(e); } };
      $('#rename', el).onclick = act(async () => { await patch(`/lists/${list.id}`, { name: $('#name', el).value }); toast('Renamed'); close(); reload(); });
      $('#paid', el).onchange = act(async (e) => { await patch(`/lists/${list.id}`, { paid_checks: $('#paid', el).checked }); toast('Saved — re-check to apply'); });
      $('#recheck', el).onclick = act(async () => { await post(`/lists/${list.id}/recheck`); toast('Re-checking numbers…'); close(); reload(); });
      $('#tps', el).onclick = () => { close(); tpsImport(list.id, reload); };
      $('#archive', el).onclick = act(async () => { await patch(`/lists/${list.id}`, { archived: !list.archived }); close(); reload(); });
      $('#delete', el).onclick = act(async () => {
        if (!(await confirmDialog({ title: `Delete "${list.name}"?`, message: `All ${list.lead_count} leads in this list are deleted. Call records are kept.`, confirm: 'Delete list', danger: true }))) return;
        await del(`/lists/${list.id}`); close(); navigate('#/lists');
      });
    },
  });
}
