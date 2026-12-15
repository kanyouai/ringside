import { get, post, put } from '../api.js';
import { html, icon, toast, toastError, debounce, confirmDialog, $ } from '../ui.js';
import { session } from '../app.js';

// Models with tool calling on OpenRouter (prices per 1M tokens in / out, as listed Nov 2026).
const LLM_MODELS = [
  { id: 'openai/gpt-6-luna', label: 'OpenAI GPT-6 Luna', price: '$0.10 / $0.50' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Anthropic Claude Haiku 5.5', price: '$0.10 / $0.50' },
  { id: 'openai/gpt-4.1-nano', label: 'OpenAI GPT-4.1 nano', price: '$0.10 / $0.40' },
];

export async function render(root, ctx) {
  const [st, health] = await Promise.all([get('/settings'), get('/agent-status').catch((e) => ({ ok: false, detail: e.message }))]);
  const settings = st.settings;
  const p = { ...settings.agent_profile, faqs: [...(settings.agent_profile?.faqs || [])] };
  const isAdmin = session.user.role === 'admin';
  let dirty = false;

  const field = (name, label, hint, { rows = 0, placeholder = '' } = {}) => html`<label class="field">${label}${hint ? html`<span class="hint">${hint}</span>` : ''}
    ${rows ? html`<textarea name="${name}" rows="${rows}" placeholder="${placeholder}">${p[name] || ''}</textarea>` : html`<input name="${name}" value="${p[name] || ''}" placeholder="${placeholder}">`}</label>`;

  const faqRows = () => html`${p.faqs.map((f, i) => html`<div class="faq-row" data-i="${i}">
      <label class="field">Question<input data-faq="q" value="${f.q}" aria-label="Question ${i + 1}"></label>
      <label class="field">Approved answer<textarea data-faq="a" rows="2" aria-label="Answer ${i + 1}">${f.a}</textarea></label>
      <button type="button" class="btn ghost icon sm" data-faq-del="${i}" aria-label="Remove question ${i + 1}">${icon('trash')}</button></div>`)}
    ${!p.faqs.length ? html`<p class="muted small">No questions yet. Add the ones people ask most, with the answer you approve.</p>` : ''}`;

  root.innerHTML = html`<div class="page">
    <div class="page-head"><div><h1>Voice agent</h1><p class="sub">Set the goal, opening line and limits for each conversation.</p></div>
      <span class="phone-status" title="${typeof health.detail === 'string' ? health.detail : ''}"><span class="dot ${health.ok ? 'ok' : 'bad'}"></span>Agent ${health.ok ? 'ready' : 'unavailable'}</span></div>
    ${!isAdmin ? html`<div class="notice info" style="margin-bottom:16px">${icon('info')}<span>Only an administrator can change the agent.</span></div>` : ''}
    <div class="row wrap agent-links">
      <button id="jump-test" class="btn primary">${icon('phone')}${session.demo ? 'Simulate call' : 'Test call'}</button>
      <button id="jump-preview" class="btn">Preview instructions</button>
      ${isAdmin ? html`<a class="btn" href="#/skills">${icon('skills')}Skills</a><a class="btn" href="#/mcp">${icon('plug')}MCP connections</a>` : ''}
    </div>
    <form id="agent-form" class="stack" style="gap:16px">
      <div class="card"><div class="card-head"><h2>Your business</h2></div><div class="card-body form-grid">
        ${field('businessName', 'Business name', 'Said at the start of every call.', { placeholder: 'Brightside Plumbing' })}
        ${field('humanName', 'Who follows up', 'The person or team the agent hands over to.', { placeholder: 'Sam, our office manager' })}
        <div class="full">${field('description', 'What the business does', '', { rows: 2, placeholder: 'Family-run plumbing company serving Leeds since 2009.' })}</div>
      </div></div>

      <div class="card"><div class="card-head"><h2>The call</h2></div><div class="card-body stack">
        ${field('objective', 'Goal of the call', 'One sentence. What counts as success?', { rows: 2, placeholder: 'Find out if they want a free boiler check, and arrange a call-back.' })}
        ${field('opener', 'Opening line after the introduction', 'The agent always starts with: "Hi, is that {name}? I\'m an AI assistant calling for <business>."', { placeholder: 'Have you got a minute?' })}
        ${field('offer', 'Approved offer and pricing', 'The only prices and terms the agent may mention. Leave empty to forbid any pricing.', { rows: 3, placeholder: 'Free 20-minute boiler check. Repairs are quoted after the visit.' })}
        ${field('questions', 'Questions to ask', 'One per line, asked one at a time.', { rows: 3, placeholder: 'When was your boiler last serviced?\nIs the property yours or rented?' })}
      </div></div>

      <div class="card"><div class="card-head"><h2>Frequently asked questions</h2><button type="button" class="btn sm" id="faq-add">${icon('check')}Add question</button></div>
        <div class="card-body stack" id="faqs">${faqRows()}</div></div>

      <div class="card"><div class="card-head"><h2>Limits</h2></div><div class="card-body stack">
        ${field('mustNot', 'The agent must never…', 'One per line. Added to built-in rules (never claim to be human, never promise anything not listed).', { rows: 3, placeholder: 'Offer discounts\nGive technical advice' })}
        ${field('escalation', 'Stop or hand over to a person when…', 'One per line. Opt-out requests always end the call.', { rows: 3, placeholder: 'They mention a gas leak or emergency\nThey ask about an existing job' })}
        <label class="field" style="max-width:280px">Language<input name="language" value="${p.language || 'English'}"></label>
      </div></div>

      <div class="card" id="preview-card"><div class="card-head"><h2>Instructions the agent will use</h2><span class="muted small" id="mode-label"></span></div>
        <div class="card-body"><pre class="prompt-preview" id="preview" aria-live="polite"></pre></div></div>

      <details class="card advanced" ${settings.agent_prompt_mode === 'custom' ? 'open' : ''}>
        <summary class="card-head"><h2>Advanced</h2><span class="muted small">Write your own instructions, voice, model and limits</span></summary>
        <div class="card-body stack">
          <label class="switch"><input type="checkbox" name="custom_mode" ${settings.agent_prompt_mode === 'custom' ? 'checked' : ''}><span><b>Write my own instructions</b>: ignore the fields above and use the text below.</span></label>
          <label class="field">System instructions<span class="hint">Placeholders: {name} {business} {city} {niche} {preview}</span><textarea name="agent_system_prompt" rows="10" class="mono">${settings.agent_system_prompt}</textarea></label>
          <label class="field">First message<textarea name="agent_first_message" rows="2">${settings.agent_first_message}</textarea></label>
          <label class="field">Rules<textarea name="agent_rules" rows="4">${settings.agent_rules}</textarea></label>
          <div class="form-grid">
            <label class="field">Voice ID<span class="hint">Empty = the voice set in Settings → API keys</span><input name="agent_voice" value="${settings.agent_voice}"></label>
            <label class="field">Language model<span class="hint">If it fails, the fallback model takes over.</span>
              <select name="agent_model">${[['', 'Default from Settings → API keys'], ...LLM_MODELS.map((m) => [m.id, `${m.label} · ${m.price}`])].map(([v, l]) => html`<option value="${v}" ${settings.agent_model === v ? 'selected' : ''}>${l}</option>`)}
                ${settings.agent_model && !LLM_MODELS.some((m) => m.id === settings.agent_model) ? html`<option value="${settings.agent_model}" selected>${settings.agent_model}</option>` : ''}</select></label>
            <label class="field">Maximum call length (seconds)<span class="hint">The phone line is also cut 30 s after this.</span><input name="agent_max_seconds" type="number" min="30" max="1800" value="${settings.agent_max_seconds}"></label>
            <label class="field">Answering machine<select name="voicemail_action">
              <option value="hangup" ${settings.voicemail_action === 'hangup' ? 'selected' : ''}>Hang up and log "Voicemail"</option>
              <option value="leave_message" ${settings.voicemail_action === 'leave_message' ? 'selected' : ''}>Leave the message below</option></select></label>
            <label class="field full">Voicemail message<textarea name="voicemail_message" rows="2">${settings.voicemail_message}</textarea></label>
          </div>
        </div>
      </details>

      ${isAdmin ? html`<div class="savebar"><span class="muted small" id="save-state">Changes apply to the next call. Each call keeps a copy of the instructions it used.</span>
        <button class="btn primary" type="submit">${icon('check')}Save agent</button></div>` : ''}
    </form>

    <div class="card" style="margin-top:16px" id="test-card"><div class="card-head"><h2>Test call</h2></div>
      <div class="card-body stack">
        <p class="ink-2">The agent calls a number you choose, so you hear exactly what contacts will hear. ${session.demo ? 'In demo mode the call is simulated.' : 'Twilio charges apply.'}</p>
        <div class="form-grid">
          <label class="field">Your phone number<span class="hint">Include the country code, e.g. +44 20 7946 0123.</span><input id="t-num" inputmode="tel" value="${settings.test_number || ''}" autocomplete="tel"></label>
        </div>
        <label class="check"><input type="checkbox" id="t-ok"><span>This is my own number and I agree to receive this AI test call.</span></label>
        <div><button class="btn" id="t-go" disabled>${icon('bot')}Call me with the agent</button></div>
        <p class="muted small" id="t-status" aria-live="polite">Test calls skip the calling window and consent checks, still respect the Do-not-call list, and are written to the audit log.</p>
      </div></div>
  </div>`;

  const form = $('#agent-form', root);
  if (!isAdmin) form.querySelectorAll('input, textarea, select').forEach((x) => { x.disabled = true; });

  function readForm() {
    const fd = new FormData(form);
    for (const k of ['businessName', 'humanName', 'description', 'objective', 'opener', 'offer', 'questions', 'mustNot', 'escalation', 'language']) p[k] = fd.get(k) ?? '';
    p.faqs = [...form.querySelectorAll('.faq-row')].map((row) => ({ q: row.querySelector('[data-faq=q]').value, a: row.querySelector('[data-faq=a]').value }));
    return fd;
  }

  const refreshPreview = debounce(async () => {
    const custom = form.querySelector('[name=custom_mode]').checked;
    $('#mode-label', root).textContent = custom ? 'Using your own instructions (Advanced)' : 'Built from the fields above';
    const draft = custom ? { custom: form.elements.agent_system_prompt.value, firstMessage: form.elements.agent_first_message.value, rules: form.elements.agent_rules.value } : {};
    try {
      const r = await post('/agent-instructions/preview', { profile: p, ...draft });
      $('#preview', root).textContent = `First message:\n${r.firstMessage}\n\n${r.systemPrompt}\n\n${r.rules || ''}`;
    } catch (e) { $('#preview', root).textContent = `Preview unavailable: ${e.message}`; }
  }, 300);

  form.addEventListener('input', () => {
    readForm(); dirty = true; refreshPreview();
    $('#save-state', root).textContent = 'Unsaved changes';
  });
  $('#faq-add', root).onclick = () => { readForm(); p.faqs.push({ q: '', a: '' }); $('#faqs', root).innerHTML = faqRows(); $('#faqs', root).querySelector('.faq-row:last-child input')?.focus(); };
  $('#faqs', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-faq-del]');
    if (!b) return;
    readForm(); p.faqs.splice(Number(b.dataset.faqDel), 1); $('#faqs', root).innerHTML = faqRows(); dirty = true; refreshPreview();
  });

  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = readForm();
    try {
      const r = await put('/settings', {
        agent_profile: p,
        agent_prompt_mode: fd.get('custom_mode') ? 'custom' : 'guided',
        agent_system_prompt: fd.get('agent_system_prompt'), agent_first_message: fd.get('agent_first_message'), agent_rules: fd.get('agent_rules'),
        agent_voice: fd.get('agent_voice'), agent_model: fd.get('agent_model'), agent_max_seconds: Number(fd.get('agent_max_seconds')),
        voicemail_action: fd.get('voicemail_action'), voicemail_message: fd.get('voicemail_message'),
      });
      Object.assign(settings, r.settings);
      dirty = false;
      $('#save-state', root).textContent = 'Saved for new calls';
      toast('Agent saved. The next call uses it.');
    } catch (err) { toastError(err); }
  };

  const tOk = $('#t-ok', root);
  if (session.demo) {
    $('#t-num', root).value = '+442079460123';
    $('#t-num', root).closest('.form-grid').hidden = true;
    tOk.checked = true;
    tOk.closest('label').hidden = true;
    $('#test-card .ink-2', root).textContent = 'Run a scripted six-second call with a fictional number. No provider is contacted. Preview your skills above. A live provider is required to test model replies.';
    $('#t-status', root).textContent = '';
    $('#t-go', root).disabled = false;
    $('#t-go', root).textContent = 'Start simulation';
  }
  const tGo = $('#t-go', root);
  tOk.onchange = () => { tGo.disabled = !tOk.checked; };
  tGo.onclick = async () => {
    const to = $('#t-num', root).value.trim();
    if (!to) return toastError(new Error('Enter the number to call.'));
    if (dirty && !(await confirmDialog({ title: 'Unsaved changes', message: 'The test call uses the saved agent, not your unsaved edits. Call anyway?', confirm: 'Call anyway' }))) return;
    tGo.disabled = true;
    $('#t-status', root).textContent = 'Placing the call…';
    try {
      if (!session.demo && isAdmin && to !== settings.test_number) await put('/settings', { test_number: to }).catch(() => {});
      const r = await post('/calls/test-ai', { to, confirm: true });
      if (session.demo) { location.hash = '#/campaigns'; return; }
      $('#t-status', root).innerHTML = html`Calling now. Follow it live on <a class="link" href="#/campaigns">Campaigns</a>; the transcript and outcome appear under <a class="link" href="#/calls/${r.callId}">Calls</a>.`;
    } catch (err) {
      $('#t-status', root).textContent = err.body?.blocks?.length ? err.body.blocks.map((b) => b.message).join(' ') : err.message;
      toastError(err);
    } finally { tGo.disabled = !tOk.checked; }
  };

  const jump = name => $('#' + name + '-card', root).scrollIntoView({ block: 'start' });
  $('#jump-test', root).onclick = () => jump('test');
  $('#jump-preview', root).onclick = () => jump('preview');
  if (ctx.query.test || ctx.query.preview) jump(ctx.query.test ? 'test' : 'preview');
  if (isAdmin) readForm();
  else form.querySelectorAll('button').forEach(b => { b.disabled = true; });
  refreshPreview();
}
