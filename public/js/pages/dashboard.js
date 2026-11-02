import { get } from '../api.js';
import { html, icon, int, money, pct } from '../ui.js';
import { UK, MY, fmtTime, fmtDay, relative } from '../time.js';

let period = 'today';

export async function render(root, ctx) {
  root.innerHTML = html`<div class="page"><div class="empty">Loading…</div></div>`;
  let data;
  const paint = () => {
    root.innerHTML = view(data);
    root.querySelectorAll('[data-period]').forEach((b) => { b.onclick = () => { period = b.dataset.period; paint(); }; });
  };
  const draw = async () => { data = await get('/dashboard'); paint(); };
  await draw();
  let t;
  ctx.on('call_update', () => { clearTimeout(t); t = setTimeout(draw, 1500); });
}

function view(d) {
  const s = d.periods[period];
  const labels = { today: 'Today', week: 'This week', month: 'This month' };
  const funnel = [
    ['Dials', s.dials], ['Connected', s.connected], ['Interested', s.interested], ['Meetings', s.meetings],
  ];
  const max = Math.max(1, s.dials);
  const hourMax = Math.max(0.0001, ...d.bestHours.map((h) => h.rate));
  const best = [...d.bestHours].filter((h) => h.dials >= 3).sort((a, b) => b.rate - a.rate)[0];

  return html`<div class="page">
    <div class="page-head">
      <div><h1>Dashboard</h1><p class="sub">UK ${fmtTime(new Date(), UK)} · Malaysia ${fmtTime(new Date(), MY)}</p></div>
      <div class="seg">${['today', 'week', 'month'].map((p) => html`<button data-period="${p}" class="${period === p ? 'active' : ''}">${labels[p]}</button>`)}</div>
    </div>

    ${d.missed.length ? html`<div class="card" style="margin-bottom:16px;border-color:color-mix(in srgb,var(--danger) 35%,var(--border))">
      <div class="card-head"><h2 class="row" style="color:var(--danger)">${icon('incoming')} Missed call-backs (${d.missed.length})</h2><span class="muted small">Inbound calls nobody answered</span></div>
      <div class="card-body" style="padding-top:4px;padding-bottom:4px">${d.missed.map((c) => html`
        <div class="list-item"><div class="grow"><div class="cell-title">${c.business || c.from_number}</div>
        <div class="cell-sub">${c.from_number} · ${relative(c.created_at)}${c.recording_path ? ' · left a voicemail' : ''}</div></div>
        <a class="btn sm" href="#/calls/${c.id}">Open</a></div>`)}</div></div>` : ''}

    <div class="kpis">
      ${kpi('Dials', int(s.dials), `${s.human} human · ${s.ai} AI`)}
      ${kpi('Connected', int(s.connected), `${pct(s.connected, s.dials)} connect rate`)}
      ${kpi('Conversations', int(s.conversations), 'calls over 30 seconds')}
      ${kpi('Interested', int(s.interested), `${pct(s.interested, s.connected)} of connected`)}
      ${kpi('Meetings booked', int(s.meetings), '')}
      ${kpi('Minutes', int(s.minutes), `est. ${money(s.cost)} incl. agent`)}
    </div>

    <div class="grid cols-2" style="margin-top:16px">
      <div class="card">
        <div class="card-head"><h2>Funnel · ${labels[period]}</h2></div>
        <div class="card-body"><div class="funnel" role="table" aria-label="Call funnel">
          ${funnel.map(([label, v], i) => html`<div class="funnel-row" role="row">
            <span role="cell">${label}</span>
            <div class="funnel-track" role="cell" title="${label}: ${int(v)}"><div class="funnel-bar" style="width:${(v / max) * 100}%"></div></div>
            <span class="v" role="cell">${int(v)}${i ? html`<small>${pct(v, funnel[i - 1][1])}</small>` : ''}</span></div>`)}
        </div></div>
      </div>

      <div class="card">
        <div class="card-head"><h2>Call-backs due today</h2><span class="muted small">UK time · your time</span></div>
        <div class="card-body" style="padding-top:4px;padding-bottom:4px">
          ${d.callbacks.length ? d.callbacks.map((l) => html`<div class="list-item">
            <div class="grow"><div class="cell-title ellipsis">${l.business || l.phone_national}</div>
              <div class="cell-sub">${l.contact_name || ''}${l.contact_name ? ' · ' : ''}${l.list_name}</div></div>
            <div style="text-align:right" class="tnum"><div class="cell-title">${fmtTime(l.next_callback_at, UK)} <span class="muted small">UK</span></div>
              <div class="cell-sub">${fmtDay(l.next_callback_at, MY)} ${fmtTime(l.next_callback_at, MY)} MY${new Date(l.next_callback_at) < new Date() ? ' · overdue' : ''}</div></div>
            <a class="btn sm" href="#/dialer?list=${l.list_id}&lead=${l.id}" title="Open in dialer">${icon('phone')}</a></div>`)
            : html`<div class="empty" style="padding:28px 10px">No call-backs due today.</div>`}
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>Best hour to call</h2><span class="muted small">Connect rate by UK hour · last 90 days${best ? html` · best: <b class="tnum">${best.hour}:00</b>` : ''}</span></div>
      <div class="card-body">
        ${d.bestHours.some((h) => h.dials) ? html`<div class="hours">${d.bestHours.map((h) => html`<div class="hour">
            <div class="tip tnum">${h.hour}:00 · ${pct(h.connected, h.dials)} connected (${h.connected}/${h.dials})</div>
            <div class="bar ${h.dials ? '' : 'zero'}" style="height:${h.dials ? Math.max(3, (h.rate / hourMax) * 100) : 2}%"></div>
            <span class="lab">${h.hour}</span></div>`)}</div><div class="hours-axis"></div>`
          : html`<div class="empty" style="padding:28px 10px">Make some calls and this will show when people pick up most.</div>`}
      </div>
    </div>
  </div>`;
}

const kpi = (label, value, meta) => html`<div class="card kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="meta">${meta}</div></div>`;
