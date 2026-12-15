import { get, post, put } from '../api.js';
import { html, icon, toast, toastError, $ } from '../ui.js';
import { session } from '../app.js';

const STATUS = {
  ok: ['ok', 'OK'], warn: ['warn', 'Check'], missing: ['bad', 'Missing'], invalid: ['bad', 'Invalid'],
  unreachable: ['bad', 'Unreachable'], not_checked: ['', 'Not checked yet'],
};
const AI_KEYS = [
  { key: 'LLM_API_KEY', label: 'OpenRouter API key', hint: 'openrouter.ai → Keys. Runs the language model.', test: 'llm' },
  { key: 'STT_API_KEY', label: 'Deepgram API key', hint: 'console.deepgram.com → API keys. Turns speech into text.', test: 'stt' },
  { key: 'TTS_API_KEY', label: 'ElevenLabs API key', hint: 'elevenlabs.io → Profile → API key. The agent\'s voice.', test: 'tts' },
  { key: 'TTS_VOICE_ID', label: 'ElevenLabs voice ID', hint: 'Voice library → pick a voice → copy its ID.' },
];

export async function render(root) {
  if (session.user.role !== 'admin') {
    root.innerHTML = html`<div class="page"><div class="notice info">${icon('info')}<span>Setup is done by an administrator.</span></div></div>`;
    return;
  }
  let status = await get('/setup/status');
  if (status.demo) {
    root.innerHTML = html`<div class="page"><div class="page-head"><div><h1>Setup guide</h1>
      <p class="sub">Explore the demo or set up a workspace for real calls.</p></div></div>
      <div class="grid cols-2"><section class="card"><div class="card-head"><h2>Try a simulated call</h2><span class="badge ready">Ready</span></div>
        <div class="card-body stack"><p>Use fictional contacts and a scripted conversation. No keys or phone number needed.</p>
          <a class="btn primary" href="#/agent?test=1">${icon('phone')}Simulate call</a>
          <a class="btn" href="#/skills">${icon('skills')}Add a skill</a>
          <a class="btn" href="#/mcp">${icon('plug')}Try MCP access</a>
        </div></section>
        <section class="card"><div class="card-head"><h2>Go live on your own server</h2></div><div class="card-body stack">
          <p>Start a separate workspace with your own database. Demo data stays in the simulator.</p>
          <ol class="stack"><li>Point app and agent domains at your server.</li><li>Run <code>npm run setup</code> in the project folder.</li>
          <li>Run <code>docker compose up -d --build</code> and find the one-time code with <code>docker compose logs app</code>.</li>
          <li>Open your app domain, create an administrator account and follow the provider checklist.</li></ol>
        </div></section></div></div>`;
    return;
  }
  let secrets = await get('/secrets');
  let readiness = null;
  const step = (id) => status.steps.find((s) => s.id === id);

  const head = (id, n, title) => {
    const s = step(id);
    return html`<div class="card-head" data-step="${id}"><h2 class="row"><span class="step-n ${s?.done ? 'done' : ''}" aria-hidden="true">${s?.done ? icon('check') : n}</span>${title}</h2>
      <span class="badge ${s?.done ? 'ready' : 'needs_tps'}">${s?.done ? 'Done' : 'To do'}</span></div>`;
  };

  function paint() {
    const done = status.steps.filter(s => s.done).length;
    const next = status.steps.find(s => !s.done);
    const sec = (k) => secrets.find((x) => x.key === k);
    root.innerHTML = html`<div class="page">
      <div class="page-head"><div><h1>Set up</h1><p class="sub">Connect your providers, describe your agent, test it on your own phone, then launch a campaign.</p></div>
        <a class="btn" href="#/">${icon('dashboard')}Overview</a></div>
      <div class="card card-pad setup-summary stack"><div class="row between wrap"><h2>${next?.title || 'Setup complete'}</h2>
        <span class="muted small">${done} of ${status.steps.length} tasks complete</span></div><progress max="${status.steps.length}" value="${done}" aria-label="Setup progress"></progress></div>

      <div class="stack" style="gap:16px">
        <section class="card">${head('admin', 1, 'Administrator account')}
          <div class="card-body"><p class="ink-2">Signed in as <b>${session.user.email}</b>. Add teammates later under Settings → Team.</p></div></section>

        <section class="card">${head('app_url', 2, 'Public app address')}
          <div class="card-body stack">
            <p class="ink-2">Twilio sends call events to <span class="mono">${step('app_url').detail}</span></p>
            ${step('app_url').done ? '' : html`<div class="notice warn">${icon('alert')}<span>You can configure skills and MCP locally. For live calls, set <code>APP_URL</code> in <code>.env</code> to your public HTTPS address and restart the app.</span></div>`}
          </div></section>

        <section class="card">${head('twilio', 3, 'Twilio: account and phone number')}
          <div class="card-body stack" id="twilio-step">${twilioBody(sec)}</div></section>

        <section class="card">${head('ai', 4, 'AI provider keys')}
          <div class="card-body stack">
            <p class="ink-2">Supported default: OpenRouter (language model) + Deepgram (speech-to-text) + ElevenLabs (voice). Keys are encrypted on your server and never shown again.</p>
            ${status.demo ? html`<p class="ink-2">Simulated in demo mode. No AI provider is contacted.</p>` : html`<form id="ai-form" class="form-grid" autocomplete="off">${AI_KEYS.map((k) => {
              const s = sec(k.key);
              return html`<label class="field">${k.label}<span class="hint">${k.hint}${s?.set ? html` · <b>saved</b>${s.masked ? ` (${s.masked})` : ''}${s.source === 'env' ? ' from .env' : ''}` : ''}</span>
                <span class="row"><input name="${k.key}" type="${k.key === 'TTS_VOICE_ID' ? 'text' : 'password'}" autocomplete="${k.key === 'TTS_VOICE_ID' ? 'off' : 'new-password'}" data-1p-ignore data-lpignore="true" spellcheck="false" placeholder="${s?.set ? 'Leave empty to keep the saved value' : ''}" value="${k.key === 'TTS_VOICE_ID' ? s?.value || '' : ''}">
                ${k.test ? html`<button type="button" class="btn sm" data-test="${k.test}">Test</button>` : ''}</span>
                <span class="small" data-result="${k.test || ''}" aria-live="polite"></span></label>`;
            })}
              <div class="full row"><button class="btn primary" type="submit">${icon('check')}Save keys</button>
                <span class="muted small">Using other providers (Cartesia, Whisper, Piper, Kokoro)? Set them in Settings → API keys.</span></div></form>`}
          </div></section>

        <section class="card">${head('agent', 5, 'Describe your agent')}
          <div class="card-body"><p class="ink-2">Business name, goal of the call, approved offer, and what the agent must never say.</p>
            <a class="btn ${step('agent').done ? '' : 'primary'}" href="#/agent">${icon('bot')}${step('agent').done ? 'Edit agent' : 'Set up the agent'}</a>
            <div class="row wrap" style="margin-top:12px"><a class="link" href="#/skills">Add skills</a> · <a class="link" href="#/mcp">Connect MCP</a> <span class="muted small">(optional)</span></div></div></section>

        <section class="card"><div class="card-head"><h2 class="row">${icon('shield')}Readiness checks</h2>
            <button class="btn sm" id="run-checks">${icon('refresh')}Run checks</button></div>
          <div class="card-body" id="checks">${readiness ? checksBody() : html`<p class="muted">Checks configuration, credentials, the agent service and the public addresses. Nothing is called or charged.</p>`}</div></section>

        <section class="card">${head('test_call', 6, 'Test call to your own phone')}
          <div class="card-body"><p class="ink-2">The only check that proves the whole path works: Twilio reaches this app, the agent answers, and the call is recorded.</p>
            <a class="btn ${step('test_call').done ? '' : 'primary'}" href="#/agent?test=1">${icon('phone')}Go to the test call</a>
            ${step('test_call').detail ? html`<p class="muted small" style="margin-top:8px">Last test call: ${step('test_call').detail}</p>` : ''}</div></section>
      </div></div>`;
    const sections = root.querySelectorAll('section.card');
    sections.forEach(section => {
      const s = step(section.querySelector('.card-head').dataset.step);
      if (!s?.done) return;
      const body = section.querySelector('.card-body');
      const button = document.createElement('button');
      button.className = 'btn sm ghost';
      button.textContent = 'Review';
      body.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      section.querySelector('.card-head').append(button);
      button.onclick = () => {
        body.hidden = !body.hidden;
        button.setAttribute('aria-expanded', String(!body.hidden));
        button.textContent = body.hidden ? 'Review' : 'Hide';
      };
    });
    wire();
  }

  function twilioBody(sec) {
    if (status.demo) return html`<p class="ink-2">Simulated in demo mode.</p>`;
    const connected = sec('TWILIO_ACCOUNT_SID')?.set && sec('TWILIO_AUTH_TOKEN')?.set;
    return html`
      <p class="ink-2">Paste the Account SID and Auth Token from the <a class="link" href="https://console.twilio.com" target="_blank" rel="noopener">Twilio console</a> home page. You also need a Twilio phone number with voice${' '}(buy one in the console; some countries need an approved regulatory bundle).</p>
      <form id="tw-cred" class="form-grid">
        <label class="field">Account SID<input name="accountSid" autocomplete="off" spellcheck="false" placeholder="AC…" value="${sec('TWILIO_ACCOUNT_SID')?.value || ''}" required></label>
        <label class="field">Auth Token<span class="hint">${connected ? 'saved; enter again only to change it' : ''}</span><input name="authToken" type="password" autocomplete="new-password" data-1p-ignore data-lpignore="true" required></label>
        <div class="full"><button class="btn ${connected ? '' : 'primary'}" type="submit">${connected ? 'Update credentials' : 'Connect Twilio'}</button></div></form>
      ${connected ? html`<div><button class="btn" id="tw-numbers">${icon('phone')}Choose a phone number</button></div><div id="tw-plan"></div>` : ''}`;
  }

  function checksBody() {
    const groups = [...new Set(readiness.checks.map((c) => c.group))];
    return html`<div class="notice ${readiness.ready ? 'ok' : 'warn'}">${icon(readiness.ready ? 'check' : 'alert')}<span>${readiness.ready ? 'Nothing is missing. Make a test call to confirm the full path.' : 'Some items need attention before calls can work.'}</span></div>
      ${groups.map((g) => html`<div class="section-title" style="margin-top:14px">${g}</div>
        <ul class="checks">${readiness.checks.filter((c) => c.group === g).map((c) => {
          const [dot, label] = STATUS[c.status] || ['', c.status];
          return html`<li><span class="dot ${dot}" aria-hidden="true"></span><div class="grow"><b>${c.label}</b> <span class="muted small">${label}</span><div class="ink-2 small">${c.message}</div>
            ${c.detail ? html`<details class="diag"><summary>Technical details</summary><span class="mono small">${c.detail}</span></details>` : ''}</div></li>`;
        })}</ul>`)}`;
  }

  function wire() {
    $('#tw-cred', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const b = e.target.querySelector('button');
      b.disabled = true;
      try {
        const r = await post('/setup/twilio/credentials', { accountSid: fd.get('accountSid'), authToken: fd.get('authToken') });
        toast(`Connected to Twilio account "${r.account}".`);
        await refresh();
      } catch (err) { toastError(err); b.disabled = false; }
    });
    $('#tw-numbers', root)?.addEventListener('click', async () => {
      const out = $('#tw-plan', root);
      out.innerHTML = html`<p class="muted">Loading your numbers…</p>`;
      try {
        const nums = await get('/setup/twilio/numbers');
        if (!nums.length) { out.innerHTML = html`<div class="notice warn">${icon('alert')}<span>This Twilio account has no phone numbers. Buy one with voice in the Twilio console, then try again.</span></div>`; return; }
        out.innerHTML = html`<fieldset class="numbers"><legend class="section-title">Phone number to call from</legend>
          ${nums.map((n, i) => html`<label class="check"><input type="radio" name="num" value="${n.sid}" ${i === 0 ? 'checked' : ''}><span><b class="tnum">${n.phoneNumber}</b> ${n.friendlyName !== n.phoneNumber ? n.friendlyName : ''}
            <span class="muted small">${n.voiceUrl ? `incoming calls currently go to ${n.voiceUrl}` : 'no incoming-call webhook yet'}</span></span></label>`)}</fieldset>
          <button class="btn" id="tw-preview">${icon('search')}Preview changes</button><div id="tw-changes"></div>`;
        $('#tw-preview', root).onclick = previewTwilio;
      } catch (err) { out.innerHTML = html`<div class="notice danger">${icon('alert')}<span>${err.message}</span></div>`; }
    });
    $('#ai-form', root)?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {};
      for (const [k, v] of new FormData(e.target)) if (String(v).trim()) body[k] = String(v).trim();
      if (!Object.keys(body).length) return toast('Nothing to save: all fields are empty.');
      try { secrets = await put('/secrets', body); toast('Keys saved and encrypted.'); await refresh(); } catch (err) { toastError(err); }
    });
    root.querySelectorAll('[data-test]').forEach((b) => {
      b.onclick = async () => {
        const out = root.querySelector(`[data-result="${b.dataset.test}"]`);
        if (b.closest('label').querySelector('input').value.trim()) { out.textContent = 'Save keys before testing changes.'; return; }
        out.textContent = 'Testing…';
        try {
          const r = await post('/secrets/test', { service: b.dataset.test });
          out.innerHTML = html`<span style="color:${r.ok ? 'var(--accent)' : 'var(--danger)'}">${r.ok ? '✓' : '✗'} ${r.detail}</span>`;
        } catch (err) { out.textContent = err.message; }
      };
    });
    $('#run-checks', root).onclick = async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      $('#checks', root).innerHTML = html`<p class="muted" aria-busy="true">Running checks…</p>`;
      try { readiness = await get('/setup/readiness'); $('#checks', root).innerHTML = checksBody(); } catch (err) { $('#checks', root).textContent = err.message; } finally { button.disabled = false; }
    };
  }

  async function previewTwilio() {
    const sid = root.querySelector('input[name=num]:checked')?.value;
    const out = $('#tw-changes', root);
    try {
      const p = await post('/setup/twilio/plan', { numberSid: sid });
      out.innerHTML = html`
        ${p.publicUrlWarning ? html`<div class="notice warn" style="margin-top:12px">${icon('alert')}<span>${p.publicUrlWarning}</span></div>` : ''}
        ${p.changes.length ? html`<div class="section-title" style="margin-top:12px">These changes will be made in your Twilio account</div>
          <div class="table-wrap"><table class="table"><thead><tr><th>Item</th><th>Setting</th><th>Now</th><th>Will be</th></tr></thead>
          <tbody>${p.changes.map((c) => html`<tr><td>${c.thing}</td><td>${c.field}</td><td class="mono small">${c.from}</td><td class="mono small">${c.to}</td></tr>`)}</tbody></table></div>
          <label class="check" style="margin-top:10px"><input type="checkbox" id="tw-ok"><span>Replace the current settings shown above.</span></label>
          <button class="btn primary" id="tw-apply" disabled style="margin-top:8px">Apply changes</button>`
          : html`<div class="notice ok" style="margin-top:12px">${icon('check')}<span>Everything already points at this app.</span></div>`}`;
      const ok = $('#tw-ok', root);
      if (ok) {
        ok.onchange = () => { $('#tw-apply', root).disabled = !ok.checked; };
        $('#tw-apply', root).onclick = async (e) => {
          e.target.disabled = true;
          try {
            const r = await post('/setup/twilio/apply', { numberSid: sid, confirm: true });
            toast(`Twilio is set up: ${r.done.join('; ')}.`, { ms: 7000 });
            await refresh();
          } catch (err) { toastError(err); e.target.disabled = false; }
        };
      }
    } catch (err) { out.innerHTML = html`<div class="notice danger">${icon('alert')}<span>${err.message}</span></div>`; }
  }

  async function refresh() {
    [status, secrets] = await Promise.all([get('/setup/status'), get('/secrets')]);
    paint();
  }

  paint();
}
