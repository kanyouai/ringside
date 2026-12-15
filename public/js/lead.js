// Lead drawer: details, call mode, AI consent, timeline. Used across pages.
import { get, post, patch } from './api.js';
import { html, icon, badge, modeBadge, outcomeTag, openModal, toast, toastError, confirmDialog, $, LEAD_STATUS, fillText } from './ui.js';
import { fmtDateTime, duration, UK } from './time.js';
import { navigate } from './app.js';

export async function openLead(id, { onChange } = {}) {
  let data = await get(`/leads/${id}`);
  const modal = openModal({ drawer: true, title: '', body: html`` });
  const body = modal.el.querySelector('.drawer-body');
  const head = modal.el.querySelector('.drawer-head .grow');
  const changed = () => onChange?.(data.lead);

  const paint = () => {
    const l = data.lead;
    const blocks = data.checks.human.blocks;
    head.innerHTML = html`<div class="crumbs">${data.list?.name || ''}</div>
      <h2 style="font-size:19px">${l.business || l.phone_national || 'Lead'}</h2>
      <div class="row wrap" style="margin-top:6px">${badge(l.badge)}${modeBadge(l.call_mode)}<span class="badge plain">${LEAD_STATUS[l.status] || l.status}</span></div>`;
    body.innerHTML = html`
      <div class="row wrap">
        <button class="btn primary" data-act="call">${icon('phone')}Call in dialer</button>
        <button class="btn" data-act="ai" ${l.consent_ai_call ? '' : 'disabled title="Needs AI consent"'}>${icon('bot')}AI call now</button>
        <button class="btn" data-act="sms">${icon('sms')}Send SMS</button>
        ${l.badge !== 'dnc' ? html`<button class="btn ghost subtle-danger" data-act="dnc">Do not call</button>` : ''}
      </div>

      ${blocks.length ? html`<div class="notice ${blocks.some((b) => !b.overridable) ? 'danger' : 'warn'}">${icon('alert')}<div>${blocks.map((b) => html`<div>${b.message}</div>`)}</div></div>` : ''}

      <section>
        <div class="section-title">Details</div>
        <form class="form-grid" id="lead-form">
          <label class="field">Business<input name="business" value="${l.business || ''}"></label>
          <label class="field">Contact name<input name="contact_name" value="${l.contact_name || ''}"></label>
          <label class="field">Phone<input name="phone" value="${l.phone_e164 || l.phone_raw || ''}"><span class="hint">${l.line_type ? l.line_type.replace(/_/g, ' ') : ''}${l.number_status !== 'valid' ? ` · ${l.number_status}` : ''}</span></label>
          <label class="field">Email<input name="email" type="email" value="${l.email || ''}"></label>
          <label class="field">Website<input name="website" value="${l.website || ''}"></label>
          <label class="field">Preview site<input name="preview_url" value="${l.preview_url || ''}"></label>
          <label class="field">City<input name="city" value="${l.city || ''}"></label>
          <label class="field">Trade / niche<input name="niche" value="${l.niche || ''}"></label>
          <label class="field">Google rating<input name="rating" type="number" step="0.1" min="0" max="5" value="${l.rating ?? ''}"></label>
          <label class="field">Reviews<input name="reviews" type="number" min="0" value="${l.reviews ?? ''}"></label>
          <label class="field full">Lead notes<textarea name="notes" rows="2">${l.notes || ''}</textarea></label>
          <div class="full row between"><span class="muted small">TPS: ${l.tps_status}${l.tps_checked_at ? ` · checked ${fmtDateTime(l.tps_checked_at)}` : ''}</span>
            <button class="btn" type="submit">Save details</button></div>
        </form>
      </section>

      <section>
        <div class="section-title">How to call</div>
        <div class="seg" style="margin-bottom:12px">
          <button data-act="mode" data-mode="human" class="${l.call_mode === 'human' ? 'active' : ''}">${icon('user')} I call</button>
          <button data-act="mode" data-mode="ai" class="${l.call_mode === 'ai' ? 'active' : ''}">${icon('bot')} AI calls</button>
        </div>
        <div class="card card-pad" style="box-shadow:none">
          <label class="check"><input type="checkbox" id="consent" ${l.consent_ai_call ? 'checked' : ''}>
            <span><b>This person agreed to an automated (AI) call</b><br>
            <span class="muted small">e.g. they replied, asked for a call-back, or opted in.</span></span></label>
          <div class="notice warn" style="margin-top:10px">${icon('shield')}<span>UK law requires specific consent for automated marketing calls. Cold leads stay on "I call".</span></div>
          <label class="field" style="margin-top:10px">How did they consent?<input id="consent-note" value="${l.consent_note || ''}" placeholder="Replied YES to SMS on 3 Nov"></label>
          ${l.consent_at ? html`<p class="muted small" style="margin-top:6px">Last changed ${fmtDateTime(l.consent_at)}</p>` : ''}
          <button class="btn sm" style="margin-top:10px" data-act="consent">Save consent</button>
        </div>
      </section>

      <section>
        <div class="section-title">Timeline</div>
        ${data.timeline.map(timelineItem)}
      </section>`;
    $('#lead-form', body).onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      try {
        data.lead = await patch(`/leads/${l.id}`, fd);
        data = await get(`/leads/${l.id}`);
        paint(); changed(); toast('Saved');
      } catch (err) { toastError(err); }
    };
  };

  body.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const l = data.lead;
    try {
      switch (el.dataset.act) {
        case 'call': modal.close(); navigate(`#/dialer?list=${l.list_id}&lead=${l.id}`); return;
        case 'ai': {
          const r = await post('/calls/ai', { leadId: l.id });
          toast(`AI call started (#${r.callId})`); modal.close(); navigate('#/campaigns'); return;
        }
        case 'sms': smsComposer(l); return;
        case 'dnc':
          if (!(await confirmDialog({ title: 'Add to Do-not-call?', message: `${l.phone_national} will never be called or texted again from this app.`, confirm: 'Add to DNC', danger: true }))) return;
          await post(`/leads/${l.id}/dnc`, { reason: 'Marked from lead page' });
          break;
        case 'mode':
          if (el.dataset.mode === 'ai' && !l.consent_ai_call) toast('Saved as AI — but no call will be placed until consent is recorded below.');
          await patch(`/leads/${l.id}`, { call_mode: el.dataset.mode });
          break;
        case 'consent':
          await post(`/leads/${l.id}/consent`, { consent: $('#consent', body).checked, note: $('#consent-note', body).value });
          toast('Consent saved and logged');
          break;
        default: return;
      }
      data = await get(`/leads/${l.id}`);
      paint(); changed();
    } catch (err) {
      if (err.body?.blocks) toastError(new Error(err.body.blocks.map((b) => b.message).join(' ')));
      else toastError(err);
    }
  });
  paint();
  return modal;
}

function timelineItem(t) {
  if (t.kind === 'call') {
    const c = t.item;
    return html`<div class="history-item"><div class="row between">
      <span class="row">${icon(c.mode === 'ai' ? 'bot' : c.direction === 'inbound' ? 'incoming' : 'phone')}<b>${c.direction === 'inbound' ? 'Inbound' : c.mode === 'ai' ? 'AI call' : 'Call'}</b>${outcomeTag(c.outcome)}</span>
      <span class="muted small tnum">${fmtDateTime(t.at, UK)} · ${duration(c.duration_sec)}</span></div>
      ${c.notes ? html`<p class="ink-2" style="margin-top:4px">${c.notes}</p>` : ''}
      ${c.summary && c.summary !== c.notes ? html`<p class="ink-2" style="margin-top:4px">${c.summary}</p>` : ''}
      ${c.has_recording ? html`<a class="link small" href="#/calls/${c.id}">▶ Recording${c.transcript ? ' & transcript' : ''}</a>` : ''}</div>`;
  }
  if (t.kind === 'sms') {
    const m = t.item;
    return html`<div class="history-item"><div class="row between"><span class="row">${icon('sms')}<b>${m.direction === 'inbound' ? 'SMS received' : 'SMS sent'}</b></span>
      <span class="muted small">${fmtDateTime(t.at, UK)}</span></div><p class="ink-2" style="margin-top:4px">${m.body}</p></div>`;
  }
  if (t.kind === 'consent') return html`<div class="history-item muted">${icon('shield')} AI consent ${t.item.consent ? 'recorded' : 'removed'}${t.item.note ? ` — ${t.item.note}` : ''} · ${fmtDateTime(t.at, UK)}</div>`;
  return html`<div class="history-item muted">Imported · ${fmtDateTime(t.at, UK)}</div>`;
}

/** SMS composer with templates. Resolves true when sent. */
export async function smsComposer(lead, { callId } = {}) {
  const { settings } = await get('/settings');
  const templates = settings.sms_templates;
  const first = templates.find((t) => t.id === settings.default_sms_template) || templates[0];
  const textOf = (t) => fillText(t?.body || '', lead);
  return new Promise((resolve) => {
    let sent = false;
    openModal({
      title: `Text ${lead.contact_name || lead.business || ''}`.trim(),
      sub: `To ${lead.phone_national || lead.phone_e164} from your Twilio number`,
      body: html`<div class="stack">
        <label class="field">Template<select id="sms-t">${templates.map((t) => html`<option value="${t.id}" ${t.id === first?.id ? 'selected' : ''}>${t.name}</option>`)}</select></label>
        <label class="field">Message<textarea id="sms-body" rows="5">${textOf(first)}</textarea><span class="hint" id="sms-len"></span></label>
        ${!lead.preview_url ? html`<div class="notice warn">${icon('alert')}<span>This lead has no preview link yet.</span></div>` : ''}</div>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" id="sms-send">${icon('sms')}Send SMS</button>`,
      onMount: (el, close) => {
        const ta = $('#sms-body', el);
        const len = () => { $('#sms-len', el).textContent = `${ta.value.length} characters · ${Math.ceil(ta.value.length / 153) || 1} SMS`; };
        len(); ta.oninput = len;
        $('#sms-t', el).onchange = (e) => { ta.value = textOf(templates.find((t) => t.id === e.target.value)); len(); };
        $('#sms-send', el).onclick = async (e) => {
          e.target.disabled = true;
          try { await post(`/leads/${lead.id}/sms`, { body: ta.value, callId }); sent = true; toast('SMS sent'); close(); } catch (err) { e.target.disabled = false; toastError(err); }
        };
      },
      onClose: () => resolve(sent),
    });
  });
}
