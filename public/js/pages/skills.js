import { get, post, put, del } from '../api.js';
import { html, icon, $, openModal, toast, toastError, confirmDialog } from '../ui.js';

const examples = [
  ['Qualify interest', 'Ask what the person wants to improve and when they would like to start. Ask one question at a time. If there is no interest, thank them and end the call.'],
  ['Handle a busy caller', 'When someone is busy, ask whether a call back would help. Confirm the date, time and time zone before using book_callback. If they decline, thank them and end the call.'],
  ['Confirm an email', 'If the person offers an email for follow-up, spell it back slowly. Wait for confirmation before using record_email. Never guess an address.'],
];

export async function render(root, ctx) {
  async function draw() {
    const skills = await get('/skills');
    root.innerHTML = html`<div class="page">
      <div class="page-head"><div><h1>Skills</h1><p class="sub">Give your voice agent instructions for specific situations.</p></div>
        <div class="row wrap"><button class="btn" id="import">${icon('upload')}Import Markdown</button>
        <input type="file" hidden id="markdown" accept=".md,.txt"><button class="btn primary" id="add">${icon('plus')}New skill</button></div></div>
      <section class="card"><div class="card-head"><h2>My skills <span class="muted small"> · ${skills.filter(s => s.enabled).length} of 6 active</span></h2>
        <a class="link small" href="#/agent?preview=1">Preview instructions ${icon('arrowRight')}</a></div>
        ${skills.length ? skills.map((s, i) => html`<div class="skill-row">
          <label class="switch"><input type="checkbox" aria-label="Enable ${s.name}" data-toggle="${i}" ${s.enabled ? 'checked' : ''}></label>
          <div class="grow"><h3>${s.name}</h3><p class="muted small ellipsis">${s.instructions}</p></div>
          <button class="btn sm" data-edit="${i}">Edit</button>
          <button class="btn ghost icon" data-remove="${i}" aria-label="Delete ${s.name}">${icon('trash')}</button>
        </div>`) : html`<div class="empty"><div class="feature-icon">${icon('skills')}</div><h3>Add your first skill</h3>
          <p>Choose a starter below or write your own. Active skills apply to new AI calls.</p></div>`}
      </section>
      <h2 class="subheading">Start from an example</h2>
      <div class="grid cols-3">${examples.map(([name, text], i) => html`<section class="card card-pad stack"><h2>${name}</h2>
        <p class="ink-2 grow">${text}</p><div><button class="btn sm" data-template="${i}">${icon('plus')}Use example</button></div></section>`)}</div>
      <p class="subheading muted small">Skills work with guided and custom instructions. For external lookups, <a class="link" href="#/mcp">connect an MCP server</a>.</p>
    </div>`;
    $('#add', root).onclick = () => editor();
    $('#import', root).onclick = () => $('#markdown', root).click();
    $('#markdown', root).onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      e.target.value = '';
      try {
        if (file.size > 32768) throw new Error('Choose a Markdown or text file under 32 KB.');
        const text = (await file.text()).replace(/\r\n/g, '\n').trim();
        const header = text.match(/^---\n([\s\S]*?)\n---\s*\n/);
        const instructions = text.slice(header?.[0].length || 0).trim();
        const name = header?.[1].match(/^name:\s*(.+)$/m)?.[1] || instructions.match(/^# (.+)/)?.[1] || file.name.replace(/\.[^.]+$/, '');
        editor({ name: name.slice(0, 64), instructions, enabled: false });
      } catch (err) { toastError(err); }
    };
    root.querySelectorAll('[data-template]').forEach(b => b.onclick = () => {
      const [name, instructions] = examples[b.dataset.template];
      editor({ name, instructions });
    });
    root.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editor(skills[b.dataset.edit]));
    root.querySelectorAll('[data-toggle]').forEach(b => b.onchange = async () => {
      const { id, name, instructions } = skills[b.dataset.toggle];
      b.disabled = true;
      try {
        await put('/skills/' + id, { name, instructions, enabled: b.checked });
        await draw();
      } catch (e) { b.checked = !b.checked; b.disabled = false; toastError(e); }
    });
    root.querySelectorAll('[data-remove]').forEach(b => b.onclick = async () => {
      const s = skills[b.dataset.remove];
      if (!await confirmDialog({ title: 'Delete ' + s.name + '?', message: 'Existing calls keep their saved instructions.', confirm: 'Delete', danger: true })) return;
      try { await del('/skills/' + s.id); await draw(); } catch (e) { toastError(e); }
    });
  }

  function editor(s = {}) {
    openModal({
      title: s.id ? 'Edit skill' : 'New skill',
      sub: 'Write plain instructions. Review imported text before enabling it. Scripts and linked files never run.',
      body: html`<form id="skill" class="stack">
        <label class="field">Skill name<input autofocus name="name" maxlength="64" required value="${s.name || ''}" placeholder="Handle a pricing question"></label>
        <label class="field">Instructions<textarea rows="8" name="instructions" required maxlength="3000" placeholder="When a caller asks about pricing…">${s.instructions || ''}</textarea><span id="length" class="hint"></span></label>
        <label class="switch"><input type="checkbox" name="enabled" ${s.enabled !== false ? 'checked' : ''}>Enable for new calls</label>
        <p class="ink-2 small">The model receives active skills. Each call keeps a copy. Leave out credentials and private data.</p>
      </form>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" form="skill">Save skill</button>`,
      onMount(el, close) {
        const form = $('form', el);
        const input = $('textarea', form);
        input.oninput = () => {
          $('#length', el).textContent = input.value.length + ' / 3000 characters';
          input.setCustomValidity(input.value.length > 3000 ? 'Shorten the instructions to 3000 characters.' : '');
        };
        input.oninput();
        form.onsubmit = async e => {
          e.preventDefault();
          const data = Object.fromEntries(new FormData(form));
          data.enabled = !!data.enabled;
          e.submitter.disabled = true;
          try {
            if (s.id) await put('/skills/' + s.id, data); else await post('/skills', data);
            close(); toast('Skill saved'); await draw();
          } catch (err) { e.submitter.disabled = false; toastError(err); }
        };
      },
    });
  }
  await draw();
  if (ctx.query.new && root.isConnected) editor();
}
