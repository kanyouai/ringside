import { get, post, put, del } from '../api.js';
import { html, icon, $, openModal, toast, toastError, confirmDialog } from '../ui.js';
import { session } from '../app.js';

const copy = (value, label) => html`<label class="field">${label}<span class="row">
  <input readonly class="mono" value="${value}"><button type="button" class="btn" data-copy>${icon('copy')}Copy</button></span></label>`;

function bindCopy(el) {
  el.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    const field = b.previousElementSibling;
    try { await navigator.clipboard.writeText(field.value); toast('Copied'); }
    catch { field.select(); toast('Select Copy in your browser to finish.'); }
  });
}

export async function render(root) {
  async function draw() {
    const { servers, active, endpoint } = await get('/integrations');
    root.innerHTML = html`<div class="page">
      <div class="page-head"><div><h1>MCP connections</h1><p class="sub">Connect tools and assistants using the Model Context Protocol.</p></div></div>
      <div class="stack">
      <section class="card">
        <div class="card-head wrap"><h2 class="row">${icon('plug')}Tools for the voice agent</h2>
          <button class="btn primary" id="connect">${icon('plus')}Add server</button></div>
        <div class="card-body stack">
          <p class="ink-2">Connect a trusted Streamable HTTP server, then choose which read-only lookups your agent can use during calls.</p>
          ${session.demo ? html`<div class="notice info">${icon('info')}External servers are disabled in demo mode. You can still try the read-only dialer connection below.</div>` : ''}
          ${servers.map(s => html`<form class="server-box stack" data-id="${s.id}">
            <div class="row between wrap"><div class="grow"><h3>${s.name} · ${s.approved.length} enabled</h3><p class="mono muted ellipsis">${s.url}</p></div>
            <button type="button" class="btn sm subtle-danger" data-disconnect>Disconnect</button></div>
            ${s.tools.map(t => html`<label class="check"><input type="checkbox" name="tool" value="${t.name}" ${s.approved.includes(t.name) ? 'checked' : ''}>
              <span><b>${t.name}</b><br><span class="small ink-2">${t.description}</span>
              <br><span class="small muted">Inputs · ${Object.keys(t.parameters.properties || {}).join(', ') || 'None'}</span></span></label>`)}
            <p class="small ink-2">Enabled tools receive model-generated arguments that may contain caller data. Verify the server and its permissions before enabling a tool.</p>
            <div><button class="btn">Save tools</button></div>
          </form>`)}
        </div>
      </section>
      <section class="card">
        <div class="card-head"><h2 class="row">${icon('dashboard')}Read the dialer from an MCP client</h2>
          <span class="badge ${active ? 'ready' : ''}">${active ? 'Enabled' : 'Off'}</span></div>
        <div class="card-body stack">
          <p class="ink-2">Share call totals and campaign names, dates and statuses. Clients cannot read contacts, transcripts or keys, start calls or change settings.</p>
          ${copy(endpoint, 'Streamable HTTP server URL')}
          <p class="small ink-2">Add this URL to your client. Set the <code>Authorization</code> header to <code>Bearer</code> followed by a space and your access token.</p>
          <div class="row wrap"><button class="btn" id="issue">${icon('shield')}${active ? 'Replace token' : 'Create access token'}</button>
            ${active ? html`<button class="btn subtle-danger" id="revoke">Revoke access</button>` : ''}</div>
          <p class="muted small">Try asking “How many calls connected this week?”</p>
        </div>
      </section>
    </div></div>`;
    bindCopy(root);
    $('#connect', root).onclick = connect;
    root.querySelectorAll('.server-box').forEach(f => {
      const path = '/integrations/servers/' + f.dataset.id;
      f.onsubmit = async e => {
        e.preventDefault();
        try {
          await put(path, { approved: new FormData(f).getAll('tool') });
          await draw(); toast('Tools saved');
        } catch (err) { toastError(err); }
      };
      $('[data-disconnect]', f).onclick = async () => {
        if (!await confirmDialog({ title: 'Disconnect server?', message: 'This removes the saved token and blocks further lookups, including on live calls.', confirm: 'Disconnect', danger: true })) return;
        try { await del(path); await draw(); } catch (err) { toastError(err); }
      };
    });
    const revoke = $('#revoke', root);
    if (revoke) revoke.onclick = async () => {
      if (!await confirmDialog({ title: 'Revoke access?', message: 'All clients using this token will lose access.', confirm: 'Revoke', danger: true })) return;
      try { await del('/integrations/access'); await draw(); } catch (err) { toastError(err); }
    };
    $('#issue', root).onclick = async e => {
      if (active && !await confirmDialog({ title: 'Replace this token?', message: 'Existing clients will need the new token.', confirm: 'Replace' })) return;
      const button = e.currentTarget;
      button.disabled = true;
      try {
        const { token } = await post('/integrations/access');
        if (root.isConnected) openModal({
          title: 'Save your access token', sub: 'This is the only time you can see it. Store it securely.',
          body: copy(token, 'Read-only bearer token'), foot: html`<button class="btn primary" data-close>Done</button>`, onMount: bindCopy,
        });
        await draw();
      } catch (err) { button.disabled = false; toastError(err); }
    };
  }
  function connect() {
    openModal({
      title: 'Add MCP server', sub: 'Discovery lists compatible tools. Each tool starts disabled.',
      body: html`<form class="stack" id="server">
        <label class="field">Server name<input autofocus name="name" placeholder="Product catalog" maxlength="64" required></label>
        <label class="field">Server URL<input type="url" name="url" placeholder="https://tools.example.com/mcp" required>
          <span class="hint">For a private endpoint, add its exact URL to MCP_PRIVATE_URLS in .env and restart.</span></label>
        <label class="field">Bearer token (optional)<input type="password" autocomplete="new-password" name="token" ${session.demo ? 'disabled' : ''}></label>
        <p class="small ink-2">${session.demo ? 'Start the full app to discover external tools.' : 'Use a read-only token. It is encrypted on this server. Only simple tools marked read-only are supported.'}</p>
        <div id="connection-status" role="status"></div>
      </form>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" form="server" ${session.demo ? 'disabled' : ''}>Discover tools</button>`,
      onMount(el, close) {
        $('form', el).onsubmit = async e => {
          e.preventDefault();
          const status = $('#connection-status', el);
          e.submitter.disabled = true;
          status.textContent = 'Checking server…';
          try {
            await post('/integrations/servers', Object.fromEntries(new FormData(e.target)));
            close(); await draw(); toast('Connected. Choose tools to enable.');
          } catch (err) { status.textContent = err.message; e.submitter.disabled = false; }
        };
      },
    });
  }
  await draw();
}
