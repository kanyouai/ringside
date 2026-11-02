import { get, upload, post } from '../api.js';
import { html, icon, int, openModal, toastError, $ } from '../ui.js';
import { navigate } from '../app.js';
import { relative } from '../time.js';

let showArchived = false;

export async function render(root, ctx) {
  const draw = async () => {
    const lists = await get(`/lists${showArchived ? '?archived=1' : ''}`);
    root.innerHTML = html`<div class="page">
      <div class="page-head">
        <div><h1>Leads</h1><p class="sub">Each upload becomes a list. Numbers are checked automatically.</p></div>
        <div class="row">
          <label class="switch small"><input type="checkbox" id="arch" ${showArchived ? 'checked' : ''}>Show archived</label>
          <button class="btn primary" id="upload-btn">${icon('upload')}Upload leads</button>
        </div>
      </div>
      ${!showArchived ? html`<label class="dropzone" id="drop" style="display:block;margin-bottom:20px">
        <input type="file" id="file" accept=".csv,.xlsx,.xls" hidden>
        ${icon('upload')}<h3>Drop a CSV or Excel file here</h3>
        <p class="muted">or click to choose · .csv, .xlsx, .xls · columns are detected automatically</p></label>` : ''}
      ${lists.length ? html`<div class="list-cards">${lists.map(card)}</div>`
        : html`<div class="card empty"><h3>${showArchived ? 'No archived lists' : 'No lists yet'}</h3>
          <p>${showArchived ? '' : 'Upload your first file of leads to get started. Try sample_leads.csv from the project folder.'}</p></div>`}
    </div>`;
    $('#arch', root).onchange = (e) => { showArchived = e.target.checked; draw(); };
    const fileInput = $('#file', root);
    $('#upload-btn', root).onclick = () => (fileInput ? fileInput.click() : (showArchived = false, draw()));
    if (fileInput) {
      fileInput.onchange = () => fileInput.files[0] && startImport(fileInput.files[0]);
      const drop = $('#drop', root);
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('drag'); };
      drop.ondragleave = () => drop.classList.remove('drag');
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('drag'); if (e.dataTransfer.files[0]) startImport(e.dataTransfer.files[0]); };
    }
  };
  await draw();
  let t;
  ctx.on('lookup_progress', () => { clearTimeout(t); t = setTimeout(draw, 800); });
}

function card(l) {
  const b = l.badges;
  const checking = l.progress.done < l.progress.total;
  return html`<a class="card list-card" href="#/lists/${l.id}">
    <div class="row between"><h2 class="ellipsis">${l.name}</h2><span class="muted small tnum">${int(l.lead_count)} leads</span></div>
    <p class="muted small">${l.default_country} · created ${relative(l.created_at)}</p>
    ${checking ? html`<div style="margin-top:12px"><div class="row between small muted"><span>Checking numbers</span><span class="tnum">${l.progress.done} / ${l.progress.total}</span></div>
      <div class="progress" style="margin-top:5px"><span style="width:${(l.progress.done / Math.max(1, l.progress.total)) * 100}%"></span></div></div>` : ''}
    <div class="stats">
      ${b.ready ? html`<span class="badge ready">${b.ready} ready</span>` : ''}
      ${b.needs_tps ? html`<span class="badge needs_tps">${b.needs_tps} need TPS</span>` : ''}
      ${b.called ? html`<span class="badge called">${b.called} called</span>` : ''}
      ${b.interested ? html`<span class="badge interested">${b.interested} interested</span>` : ''}
      ${b.invalid ? html`<span class="badge invalid">${b.invalid} invalid</span>` : ''}
      ${b.dnc ? html`<span class="badge dnc">${b.dnc} DNC</span>` : ''}
    </div></a>`;
}

const COUNTRIES = [['GB', 'United Kingdom'], ['AU', 'Australia'], ['IE', 'Ireland'], ['US', 'United States'], ['CA', 'Canada'], ['NZ', 'New Zealand'], ['MY', 'Malaysia'], ['AE', 'UAE']];

async function startImport(file) {
  const form = new FormData();
  form.append('file', file);
  let p;
  try { p = await upload('/import/preview', form); } catch (e) { return toastError(e); }

  const mapping = { ...p.mapping };
  const settings = await get('/settings').catch(() => null);
  const perLookup = settings ? Number(settings.settings.lookup_lti_cost) + Number(settings.settings.lookup_line_status_cost) : 0.014;

  const fieldSelect = (f) => html`<label class="field">${f.label}
    <select data-field="${f.key}"><option value="">— not in file —</option>
      ${p.headers.map((h, i) => html`<option value="${i}" ${mapping[f.key] === i ? 'selected' : ''}>${h}</option>`)}</select></label>`;

  const previewTable = () => {
    const mappedCols = new Map(Object.entries(mapping).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => [Number(v), k]));
    const label = (k) => p.fields.find((f) => f.key === k)?.label;
    return html`<div class="table-wrap card" style="box-shadow:none;max-height:300px"><table class="table preview-table">
      <thead><tr>${p.headers.map((h, i) => html`<th class="${mappedCols.has(i) ? 'mapped' : ''}">${mappedCols.has(i) ? html`${label(mappedCols.get(i))}<br><span class="muted" style="font-weight:400">${h}</span>` : h}</th>`)}</tr></thead>
      <tbody>${p.preview.map((r) => html`<tr>${r.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody></table></div>`;
  };

  openModal({
    title: 'Import leads',
    sub: `${p.filename} · ${int(p.rowCount)} rows. Check the columns, then import.`,
    size: 'lg',
    body: html`<div class="stack">
      <div class="form-grid">
        <label class="field">List name<input id="imp-name" value="${p.suggestedName}" maxlength="120"></label>
        <label class="field">Country for numbers without +code
          <select id="imp-country">${COUNTRIES.map(([c, n]) => html`<option value="${c}" ${c === p.defaultCountry ? 'selected' : ''}>${n}</option>`)}</select></label>
      </div>
      <div><div class="section-title">Columns</div><div class="mapping">${p.fields.map(fieldSelect)}</div></div>
      <div><div class="section-title">Preview · first ${p.preview.length} rows</div><div id="imp-preview">${previewTable()}</div></div>
      <div class="card card-pad" style="box-shadow:none">
        <label class="switch"><input type="checkbox" id="imp-paid"><span><b>Paid line checks</b> — line type (mobile / landline / VoIP) and whether the line is active</span></label>
        <p class="muted small" id="imp-cost" style="margin:6px 0 0 43px">Off. Free checks still run: format check + Twilio Lookup basic.</p>
      </div>
    </div>`,
    foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="imp-go">${icon('upload')}Import ${int(p.rowCount)} rows</button>`,
    onMount: (el, close) => {
      el.querySelectorAll('[data-field]').forEach((s) => {
        s.onchange = () => {
          mapping[s.dataset.field] = s.value === '' ? '' : Number(s.value);
          $('#imp-preview', el).innerHTML = previewTable();
        };
      });
      $('#imp-paid', el).onchange = (e) => {
        $('#imp-cost', el).innerHTML = e.target.checked
          ? html`<span style="color:var(--warn)">Billed by Twilio per number: about <b>$${(p.rowCount * perLookup).toFixed(2)}</b> for ${int(p.rowCount)} numbers ($${perLookup.toFixed(3)} each).</span>`
          : html`Off. Free checks still run: format check + Twilio Lookup basic.`;
      };
      $('#imp-go', el).onclick = async (e) => {
        if (mapping.phone === '' || mapping.phone === undefined) return toastError(new Error('Pick the column that holds the phone number.'));
        e.target.disabled = true;
        try {
          const r = await post('/import/commit', {
            uploadId: p.uploadId, mapping, name: $('#imp-name', el).value,
            defaultCountry: $('#imp-country', el).value, paidChecks: $('#imp-paid', el).checked,
          });
          close();
          showResult(r);
        } catch (err) { e.target.disabled = false; toastError(err); }
      };
    },
  });
}

function showResult(r) {
  const s = r.stats;
  openModal({
    title: 'Import complete',
    body: html`<div class="kpis" style="grid-template-columns:repeat(3,1fr)">
      <div class="card kpi" style="box-shadow:none"><div class="label">Imported</div><div class="value">${int(s.imported)}</div></div>
      <div class="card kpi" style="box-shadow:none"><div class="label">Duplicates skipped</div><div class="value">${int(s.duplicates)}</div></div>
      <div class="card kpi" style="box-shadow:none"><div class="label">Invalid numbers</div><div class="value">${int(s.invalid)}</div></div></div>
      <p class="muted" style="margin-top:14px">${s.dupExisting ? `${s.dupExisting} were already in another list. ` : ''}Numbers are being checked in the background now.</p>`,
    foot: html`<button class="btn primary" data-close id="go">Open list ${icon('arrowRight')}</button>`,
    onMount: (el) => { $('#go', el).addEventListener('click', () => navigate(`#/lists/${r.listId}`)); },
  });
}

