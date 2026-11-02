import { get, put, post, del, upload } from '../api.js';
import { html, icon, toast, toastError, confirmDialog, $ } from '../ui.js';
import { fmtDateTime, UK } from '../time.js';
import { session } from '../app.js';

const TABS = [
  ['general', 'Setup & general'], ['calling', 'Calling rules'], ['recordings', 'Recordings'], ['templates', 'SMS & scripts'],
  ['inbound', 'Inbound calls'], ['dnc', 'Do-not-call list'], ['team', 'Team'], ['audit', 'Audit log'],
];
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
let tab = 'general';

export async function render(root) {
  let data = await get('/settings');
  const isAdmin = session.user.role === 'admin';

  const paint = () => {
    root.innerHTML = html`<div class="page"><div class="page-head"><div><h1>Settings</h1>
      ${!isAdmin ? html`<p class="sub">Only admins can change settings.</p>` : ''}</div></div>
      <div class="settings"><nav class="tabs-v">${TABS.map(([k, l]) => html`<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`)}</nav>
      <div id="pane"></div></div></div>`;
    root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; paint(); }; });
    const pane = $('#pane', root);
    ({ general, calling, recordings, templates, inbound, dnc, team, audit })[tab](pane);
  };

  const save = async (patchObj, msg = 'Saved') => {
    try { data = { ...data, ...(await put('/settings', patchObj)) }; toast(msg); } catch (e) { toastError(e); }
  };
  const card = (title, body, sub = '') => html`<div class="card" style="margin-bottom:16px"><div class="card-head"><h2>${title}</h2>${sub ? html`<span class="muted small">${sub}</span>` : ''}</div><div class="card-body">${body}</div></div>`;
  const saveBtn = html`<div class="row" style="justify-content:flex-end"><button class="btn primary" type="submit">${icon('check')}Save</button></div>`;
  const formSubmit = (pane, build) => { $('form', pane).onsubmit = (e) => { e.preventDefault(); save(build(new FormData(e.target), e.target)); }; };

  function general(pane) {
    const s = data.settings, env = data.env;
    const check = (ok, label, hint) => html`<div class="envcheck"><span class="dot ${ok ? 'ok' : 'bad'}"></span><span class="grow">${label}</span><span class="muted small">${hint}</span></div>`;
    pane.innerHTML = html`
      ${card('Setup checklist', html`
        ${check(env.appUrl.startsWith('https://'), 'HTTPS address', env.appUrl)}
        ${check(env.twilio, 'Twilio account', env.twilio ? 'connected' : 'set TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN')}
        ${check(env.voice, 'Browser calling', env.voice ? 'API key, TwiML App and caller ID set' : 'set TWILIO_API_KEY_*, TWILIO_TWIML_APP_SID, TWILIO_CALLER_ID')}
        ${check(env.agentSecret && (env.agentWsUrl || env.agentSipUri), 'AI agent link', env.agentWsUrl || env.agentSipUri || 'set AI_AGENT_WS_URL and AI_AGENT_SHARED_SECRET')}
        ${check(true, 'TPS provider', env.tpsProvider === 'stub' ? 'manual CSV import' : env.tpsProvider)}
        <p class="muted small" style="margin-top:10px">These come from the .env file on your server. Change them there and restart: <span class="mono">docker compose up -d</span></p>`)}
      <form>${card('General', html`<div class="form-grid">
        <label class="field">Caller ID<span class="hint">Your Twilio UK number. Blank = TWILIO_CALLER_ID (${env.callerIdEnv || 'not set'})</span><input name="caller_id" value="${s.caller_id}" placeholder="${env.callerIdEnv}"></label>
        <label class="field">Default country for new lists<select name="default_country">${['GB', 'AU', 'IE', 'US', 'CA', 'NZ', 'MY'].map((c) => html`<option ${s.default_country === c ? 'selected' : ''}>${c}</option>`)}</select></label>
        <label class="field">Twilio cost per minute (${s.currency})<span class="hint">Used for cost estimates on the dashboard</span><input name="twilio_rate_per_min" type="number" step="0.001" value="${s.twilio_rate_per_min}"></label>
        <label class="field">Paid lookup cost per number<span class="hint">Line type + line status</span><div class="row"><input name="lookup_lti_cost" type="number" step="0.001" value="${s.lookup_lti_cost}"><input name="lookup_line_status_cost" type="number" step="0.001" value="${s.lookup_line_status_cost}"></div></label>
        <div class="full muted small">Time zones: leads in ${env.timezone}, you in ${env.myTimezone}.</div>
      </div>`)}${saveBtn}</form>`;
    formSubmit(pane, (fd) => ({
      caller_id: fd.get('caller_id').trim(), default_country: fd.get('default_country'),
      twilio_rate_per_min: Number(fd.get('twilio_rate_per_min')), lookup_lti_cost: Number(fd.get('lookup_lti_cost')), lookup_line_status_cost: Number(fd.get('lookup_line_status_cost')),
    }));
  }

  function calling(pane) {
    const s = data.settings, w = s.calling_window;
    pane.innerHTML = html`<form>
      ${card('Calling window', html`<div class="stack">
        <p class="ink-2">Calls outside this window are blocked by the server (UK time). You can override a human call; every override is logged.</p>
        <div class="days">${DAYS.map(([d, l]) => html`<label><input type="checkbox" name="days" value="${d}" ${w.days.includes(d) ? 'checked' : ''}>${l}</label>`)}</div>
        <div class="row"><input type="time" name="start" value="${w.start}" style="width:auto"><span class="muted">to</span><input type="time" name="end" value="${w.end}" style="width:auto"><span class="muted">UK time</span></div></div>`)}
      ${card('TPS / CTPS', html`<div class="stack">
        <label class="switch"><input type="checkbox" name="tps_block" ${s.tps_block ? 'checked' : ''}><span><b>Block UK numbers that aren't TPS-screened</b> (recommended)</span></label>
        <label class="field" style="max-width:260px">A TPS check expires after (days)<input type="number" name="tps_max_age_days" min="1" max="90" value="${s.tps_max_age_days}"></label>
        <p class="muted small">Import screened files from a list's page. A live TPS API can be plugged into server/tps/ later.</p></div>`)}
      ${card('Power dialer', html`<label class="field" style="max-width:260px">Seconds before dialling the next lead<input type="number" name="power_dialer_delay" min="1" max="30" value="${s.power_dialer_delay}"></label>`)}
      ${saveBtn}</form>`;
    formSubmit(pane, (fd) => ({
      calling_window: { days: fd.getAll('days').map(Number), start: fd.get('start'), end: fd.get('end') },
      tps_block: fd.get('tps_block') === 'on', tps_max_age_days: Number(fd.get('tps_max_age_days')), power_dialer_delay: Number(fd.get('power_dialer_delay')),
    }));
  }

  function recordings(pane) {
    const s = data.settings;
    pane.innerHTML = html`<form>
      ${card('Recording notice', html`<div class="stack">
        <label class="field">Before the call connects<select name="recording_notice">
          <option value="off" ${s.recording_notice === 'off' ? 'selected' : ''}>Do nothing</option>
          <option value="reminder" ${s.recording_notice === 'reminder' ? 'selected' : ''}>Show me a reminder to say it</option>
          <option value="play" ${s.recording_notice === 'play' ? 'selected' : ''}>Play a message to the person when they answer</option></select></label>
        <label class="field">Message<input name="recording_notice_text" value="${s.recording_notice_text}"></label></div>`)}
      ${card('Storage', html`<div class="stack">
        <label class="switch"><input type="checkbox" name="delete_from_twilio" ${s.delete_from_twilio ? 'checked' : ''}><span><b>Delete recordings from Twilio</b> once saved on this server</span></label>
        <label class="field" style="max-width:320px">Auto-delete recordings after (days)<span class="hint">0 = keep forever</span><input type="number" name="retention_days" min="0" value="${s.retention_days}"></label></div>`)}
      ${card('Transcribe my calls', html`<div class="stack">
        <label class="field" style="max-width:320px">Provider<select name="transcribe_human">
          <option value="off" ${s.transcribe_human === 'off' ? 'selected' : ''}>Off</option>
          <option value="deepgram" ${s.transcribe_human === 'deepgram' ? 'selected' : ''}>Deepgram</option></select></label>
        ${!data.env.transcribeKey ? html`<p class="muted small">Needs TRANSCRIBE_API_KEY in .env.</p>` : ''}
        <p class="muted small">AI calls are always transcribed by your agent.</p></div>`)}
      ${saveBtn}</form>`;
    formSubmit(pane, (fd) => ({
      recording_notice: fd.get('recording_notice'), recording_notice_text: fd.get('recording_notice_text'),
      delete_from_twilio: fd.get('delete_from_twilio') === 'on', retention_days: Number(fd.get('retention_days')), transcribe_human: fd.get('transcribe_human'),
    }));
  }

  function templates(pane) {
    const s = data.settings;
    const editor = (kind, items, def) => html`${items.map((t, i) => html`<div class="card card-pad" style="box-shadow:none;margin-bottom:10px" data-kind="${kind}" data-i="${i}">
        <div class="row" style="margin-bottom:8px"><input data-k="name" value="${t.name}" style="max-width:280px">
          <label class="check small" style="margin-left:auto"><input type="radio" name="def-${kind}" value="${t.id}" ${t.id === def ? 'checked' : ''}>Default</label>
          <button type="button" class="btn sm ghost icon" data-remove="${kind}:${i}" title="Remove">${icon('trash')}</button></div>
        <textarea data-k="body" rows="${kind === 'script' ? 9 : 3}">${t.body}</textarea></div>`)}
      <button type="button" class="btn sm" data-add="${kind}">+ Add ${kind === 'sms' ? 'SMS template' : 'script'}</button>`;
    pane.innerHTML = html`<form>
      ${card('SMS templates', editor('sms', s.sms_templates, s.default_sms_template), 'Variables: {name} {business} {preview} {reviews} {city}')}
      ${card('Call scripts', editor('script', s.script_templates, s.default_script), 'Shown on the dialer with the lead filled in')}
      ${saveBtn}</form>`;
    const collect = (kind) => [...pane.querySelectorAll(`[data-kind="${kind}"]`)].map((c, i) => ({
      id: (kind === 'sms' ? s.sms_templates : s.script_templates)[i]?.id || `${kind}-${Date.now()}-${i}`,
      name: c.querySelector('[data-k=name]').value.trim() || 'Untitled', body: c.querySelector('[data-k=body]').value,
    }));
    pane.onclick = (e) => {
      const add = e.target.closest('[data-add]')?.dataset.add;
      const rem = e.target.closest('[data-remove]')?.dataset.remove;
      if (add) {
        const list = add === 'sms' ? s.sms_templates = collect('sms') : s.script_templates = collect('script');
        list.push({ id: `${add}-${Date.now()}`, name: 'New template', body: '' });
        templates(pane);
      }
      if (rem) {
        const [kind, i] = rem.split(':');
        const list = kind === 'sms' ? (s.sms_templates = collect('sms')) : (s.script_templates = collect('script'));
        if (list.length === 1) return toast('Keep at least one.');
        list.splice(Number(i), 1);
        templates(pane);
      }
    };
    formSubmit(pane, (fd) => {
      const sms = collect('sms'), scripts = collect('script');
      return {
        sms_templates: sms, script_templates: scripts,
        default_sms_template: fd.get('def-sms') || sms[0].id, default_script: fd.get('def-script') || scripts[0].id,
      };
    });
  }

  function inbound(pane) {
    const s = data.settings;
    pane.innerHTML = html`<form>
      ${card('When someone calls your UK number', html`<div class="stack">
        <label class="field">Route inbound calls<select name="inbound_mode">
          <option value="browser_then_ai" ${s.inbound_mode === 'browser_then_ai' ? 'selected' : ''}>Ring my browser, then the AI agent if I don't answer</option>
          <option value="browser" ${s.inbound_mode === 'browser' ? 'selected' : ''}>Ring my browser, then voicemail</option>
          <option value="ai" ${s.inbound_mode === 'ai' ? 'selected' : ''}>Always the AI agent</option>
          <option value="voicemail" ${s.inbound_mode === 'voicemail' ? 'selected' : ''}>Always voicemail</option></select></label>
        <div class="field">My hours (Malaysia time) — outside these, calls skip the browser
          <div class="row"><input type="time" name="my_start" value="${s.my_hours.start}" style="width:auto"><span class="muted">to</span><input type="time" name="my_end" value="${s.my_hours.end}" style="width:auto"></div></div>
        <label class="field">Voicemail greeting<input name="voicemail_greeting" value="${s.voicemail_greeting}"></label>
        <div class="notice info">${icon('info')}<span>In Twilio, set your number's <b>A call comes in</b> webhook to <span class="mono">${data.env.appUrl}/twilio/voice</span> (POST) and <b>A message comes in</b> to <span class="mono">${data.env.appUrl}/twilio/sms</span>.</span></div>
      </div>`)}${saveBtn}</form>`;
    formSubmit(pane, (fd) => ({ inbound_mode: fd.get('inbound_mode'), my_hours: { start: fd.get('my_start'), end: fd.get('my_end') }, voicemail_greeting: fd.get('voicemail_greeting') }));
  }

  async function dnc(pane) {
    const rows = await get('/dnc');
    pane.innerHTML = html`
      ${card('Add a number', html`<form class="row wrap" id="add"><input name="phone" placeholder="07700 900123 or +44…" style="max-width:240px" required>
        <input name="reason" placeholder="Reason (optional)" style="max-width:280px"><button class="btn primary">Add to DNC</button></form>
        <div class="row" style="margin-top:12px"><input type="file" id="imp" accept=".csv,.xlsx,.xls" style="max-width:320px"><button class="btn" id="imp-go">${icon('upload')}Import file</button></div>`)}
      ${card(`Blocked numbers (${rows.length})`, rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Number</th><th>Reason</th><th>Added</th><th></th></tr></thead><tbody>
        ${rows.map((r) => html`<tr style="cursor:default"><td class="tnum">${r.phone_e164}</td><td class="ink-2">${r.reason || ''}</td><td class="muted small">${fmtDateTime(r.added_at, UK)} · ${r.added_by || ''}</td>
          <td style="text-align:right">${isAdmin ? html`<button class="btn sm ghost" data-rm="${r.phone_e164}">Remove</button>` : ''}</td></tr>`)}</tbody></table></div>`
        : html`<p class="muted">No numbers blocked yet. Numbers marked "Do not call" anywhere in the app land here.</p>`)}`;
    $('#add', pane).onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      try { await post('/dnc', fd); toast('Added to DNC'); dnc(pane); } catch (err) { toastError(err); }
    };
    $('#imp-go', pane).onclick = async () => {
      const f = $('#imp', pane).files[0];
      if (!f) return toastError(new Error('Choose a file first.'));
      const form = new FormData(); form.append('file', f);
      try { const r = await upload('/dnc/import', form); toast(`${r.added} added · ${r.invalid} invalid`); dnc(pane); } catch (err) { toastError(err); }
    };
    pane.querySelectorAll('[data-rm]').forEach((b) => {
      b.onclick = async () => {
        if (!(await confirmDialog({ title: 'Remove from DNC?', message: `${b.dataset.rm} could be called again. This is logged.`, confirm: 'Remove', danger: true }))) return;
        try { await del(`/dnc/${encodeURIComponent(b.dataset.rm)}`); dnc(pane); } catch (err) { toastError(err); }
      };
    });
  }

  async function team(pane) {
    if (!isAdmin) { pane.innerHTML = card('Team', html`<p class="muted">Only admins can manage the team.</p>`); return; }
    const users = await get('/users');
    pane.innerHTML = html`${card('Team members', html`${users.map((u) => html`<div class="list-item"><span class="grow">${u.email}</span><span class="badge plain">${u.role}</span><span class="muted small">${fmtDateTime(u.created_at, UK)}</span></div>`)}`)}
      ${card('Add a caller', html`<form class="form-grid" id="add">
        <label class="field">Email<input name="email" type="email" required></label>
        <label class="field">Password<span class="hint">10+ characters</span><input name="password" type="password" minlength="10" required></label>
        <label class="field">Role<select name="role"><option value="caller">Caller</option><option value="admin">Admin</option></select></label>
        <div class="row" style="align-items:flex-end"><button class="btn primary">Add member</button></div></form>`)}`;
    $('#add', pane).onsubmit = async (e) => {
      e.preventDefault();
      try { await post('/users', Object.fromEntries(new FormData(e.target))); toast('Member added'); team(pane); } catch (err) { toastError(err); }
    };
  }

  async function audit(pane) {
    if (!isAdmin) { pane.innerHTML = card('Audit log', html`<p class="muted">Admins only.</p>`); return; }
    const rows = await get('/audit');
    pane.innerHTML = card('Audit log', rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>When (UK)</th><th>Who</th><th>Action</th><th>Details</th></tr></thead><tbody>
      ${rows.map((r) => html`<tr style="cursor:default"><td class="tnum small">${fmtDateTime(r.created_at, UK)}</td><td class="small">${r.email || 'system'}</td>
        <td><span class="badge plain ${/override|dnc|delete/.test(r.action) ? 'needs_tps' : ''}">${r.action.replace(/_/g, ' ')}</span></td>
        <td class="mono" style="font-size:11.5px;max-width:420px;overflow-wrap:anywhere">${r.details ? JSON.stringify(r.details) : ''}</td></tr>`)}</tbody></table></div>`
      : html`<p class="muted">Nothing logged yet.</p>`, 'Overrides, consent, DNC changes, logins');
  }

  paint();
}
