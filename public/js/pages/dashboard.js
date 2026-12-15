import { get } from '../api.js';
import { html, icon, int, money, pct, outcomeLabel, statusTag } from '../ui.js';
import { session } from '../app.js';
import { tzLabel, duration, fmtTime, fmtDay, fmtDateTime, relative } from '../time.js';

let period = 'last7';

export async function render(root, ctx) {
  root.innerHTML = html`<div class="page"><div class="empty" aria-busy="true">Loading…</div></div>`;
  let data;
  let setup;
  const paint = () => {
    root.innerHTML = view(data, setup);
    root.querySelector('#period').onchange = e => { period = e.target.value; paint(); root.querySelector('#period').focus(); };
  };
  const draw = async () => {
    [data, setup] = await Promise.all([get('/dashboard'), get('/setup/status').catch(() => null)]);
    paint();
  };
  await draw();
  let t;
  ctx.onCleanup(() => clearTimeout(t));
  ctx.on('call_update', () => { clearTimeout(t); t = setTimeout(draw, 1500); });
  ctx.on('campaign', () => { clearTimeout(t); t = setTimeout(draw, 1500); });
}

function setupCard(setup) {
  if (!setup || setup.complete || setup.demo || session.user.role !== 'admin') return '';
  const next = setup.steps.find(s => !s.done);
  const done = setup.steps.filter(s => s.done).length;
  return html`<section class="card card-pad row wrap setup-summary">
    <div class="grow"><h2>${next.title}</h2><p class="muted small">${done} of ${setup.steps.length} setup tasks complete</p></div>
    <a class="btn primary" href="#/setup">Continue setup ${icon('arrowRight')}</a>
  </section>`;
}

function attentionCard(items) {
  if (!items.length) return '';
  return html`<div class="card" style="margin-bottom:16px"><div class="card-head"><h2 class="row">${icon('alert')} Needs your attention</h2></div>
    <div class="card-body" style="padding-top:4px;padding-bottom:4px">${items.map((a) => html`<div class="list-item">
      <span class="dot ${a.level === 'danger' ? 'bad' : 'warn'}" aria-hidden="true"></span><div class="grow">${a.text}</div>
      <a class="btn sm" href="${a.href}">${a.action}</a></div>`)}</div></div>`;
}

function view(d, setup) {
  const s = d.periods[period];
  const tz = d.timezones.uk;
  const labels = { today: 'Today', last7: 'Last 7 days', last30: 'Last 30 days' };
  const hourMax = Math.max(0.0001, ...d.bestHours.map(h => h.rate));
  const best = [...d.bestHours].filter(h => h.dials >= 3).sort((a, b) => b.rate - a.rate)[0];
  const noCalls = !d.recent.length;

  return html`<div class="page overview">
    <div class="page-head">
      <div><h1>Overview</h1><p class="sub">${fmtDay(new Date(), tz)} · ${fmtTime(new Date(), tz)} ${tzLabel(tz)}${d.timezones.mine !== tz ? ' · ' + fmtTime(new Date(), d.timezones.mine) + ' ' + tzLabel(d.timezones.mine) : ''}</p></div>
      <div class="row wrap">
        <label class="period-picker">${icon('calendar')}<select aria-label="Report period" id="period">${Object.entries(labels).map(([k, v]) => html`<option value="${k}" ${k === period ? 'selected' : ''}>${v}</option>`)}</select></label>
        <a href="#/agent?test=1" class="btn primary">${icon('phone')}${session.demo ? 'Simulate call' : 'Test call'}</a>
      </div>
    </div>

    ${setupCard(setup)}
    ${attentionCard(d.attention)}

    ${d.missed.length ? html`<div class="card" style="margin-bottom:16px">
      <div class="card-head"><h2 class="row" style="color:var(--danger)">${icon('incoming')} Missed calls to return (${d.missed.length})</h2><span class="muted small">Inbound calls nobody answered</span></div>
      <div class="card-body" style="padding-top:4px;padding-bottom:4px">${d.missed.map((c) => html`
        <div class="list-item"><div class="grow"><div class="cell-title">${c.business || c.from_number}</div>
        <div class="cell-sub">${c.from_number} · ${relative(c.created_at)}${c.recording_path ? ' · left a voicemail' : ''}</div></div>
        <a class="btn sm" href="#/calls/${c.id}">Open</a></div>`)}</div></div>` : ''}

    ${noCalls ? html`<div class="card empty"><h3>No calls yet</h3><p>Start with your own number to check the connection.</p>
        <a class="btn" href="#/agent?test=1">${icon('bot')}Make a test call</a></div>` : html`
    <div class="metrics">
      ${kpi('phone', 'Outbound calls', int(s.dials), s.ai + ' AI · ' + s.human + ' human')}
      ${kpi('headset', 'Connected', int(s.connected), s.dials ? pct(s.connected, s.dials) + ' connect rate' : 'No outbound calls')}
      ${kpi('star', 'Interested', int(s.interested), s.meetings + ' booked · ' + s.meetingsRequested + ' requested')}
      ${kpi('clock', 'Call minutes', int(s.minutes), money(s.cost, /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'USD') + ' estimated cost')}
    </div>
    <div class="report-grid">
      ${activityChart(s.bins)}
      ${outcomeChart(s)}
    </div>
    <div class="report-grid recent-grid">
    <div class="card recent"><div class="card-head"><h2>Recent calls</h2><a class="link small" href="#/calls">View all ${icon('arrowRight')}</a></div>
      ${d.recent.map(c => {
        const name = c.business || (c.is_test ? 'Test call' : c.direction === 'inbound' ? c.from_number : c.to_number) || 'Unknown';
        return html`<a class="call-row" href="#/calls/${c.id}">
        <span class="call-icon">${icon(c.mode === 'ai' ? 'bot' : 'phone')}</span>
        <div class="grow"><div class="cell-title ellipsis">${name}</div>
        <div class="cell-sub ellipsis">${fmtDateTime(c.started_at || c.created_at, tz)}${c.outcome_source === 'ai' ? ' · AI-inferred' : ''}</div></div>
        <span class="tnum muted small hide-sm">${duration(c.duration_sec)}</span>
        ${c.outcome ? html`<span class="badge plain ${({ interested: 'ready', callback: 'needs_tps', meeting_requested: 'called', meeting_booked: 'ready' })[c.outcome] || ''}">${({ interested: 'Interested', callback: 'Call back', meeting_requested: 'Meeting request' })[c.outcome] || outcomeLabel(c.outcome)}</span>` : statusTag(c.status)}
        </a>`;
      })}
    </div>
    <div class="stack">
      <section class="card shortcuts"><div class="card-head"><h2>Quick actions</h2></div>
        ${[['users','Import contacts','#/lists?import=1'], ['campaign','New campaign','#/campaigns?new=1'], ['bot','Edit voice agent','#/agent'], ...(session.user.role === 'admin' ? [['skills','Add a skill','#/skills?new=1'], ['plug','Connect MCP','#/mcp']] : [])].map(([i, name, href]) => html`<a href="${href}">${icon(i)}<span class="grow">${name}</span>${icon('arrowRight')}</a>`)}
      </section>
      <div class="card"><div class="card-head"><h2>Campaigns</h2><a class="link small" href="#/campaigns">Manage</a></div>
        <div class="card-body" style="padding-top:4px;padding-bottom:4px">${d.campaigns.length ? d.campaigns.map((c) => html`<div class="list-item">
          <div class="grow"><div class="cell-title">${c.name}</div><div class="cell-sub tnum">${int(c.placed)} called · ${int(c.queued)} waiting${c.active ? ` · ${c.active} live` : ''}</div></div>
          <span class="badge ${{ running: 'ready', paused: 'needs_tps' }[c.status]}">${c.status}</span></div>`)
          : html`<div class="empty" style="padding:24px 10px">No running campaigns.</div>`}</div></div>
    </div></div>
    <div class="grid cols-2" style="margin-top:16px">
      <div class="card"><div class="card-head"><h2>Call details</h2><span class="muted small">${labels[period]}</span></div>
      <div class="card-body">${[['Conversations (30 seconds or more)',s.conversations],['Inbound calls',s.inbound],['AI-inferred outcomes',s.aiInferred],['Meetings booked',s.meetings]].map(([name,n]) => html`<div class="list-item"><span class="grow">${name}</span><b>${n}</b></div>`)}</div></div>
      <div class="card"><div class="card-head"><h2>Call-backs due today</h2></div>
        <div class="card-body" style="padding-top:4px;padding-bottom:4px">
          ${d.callbacks.length ? d.callbacks.map((l) => html`<div class="list-item">
            <div class="grow"><div class="cell-title ellipsis">${l.business || l.phone_national}</div>
              <div class="cell-sub">${l.contact_name || ''}${l.contact_name ? ' · ' : ''}${l.list_name}</div></div>
            <div style="text-align:right" class="tnum"><div class="cell-title">${fmtTime(l.next_callback_at, tz)}</div>
              <div class="cell-sub">${fmtDay(l.next_callback_at, tz)}${new Date(l.next_callback_at) < new Date() ? ' · overdue' : ''}</div></div>
            <a class="btn sm" href="#/dialer?list=${l.list_id}&lead=${l.id}" aria-label="Call ${l.business || 'contact'} in the dialer">${icon('phone')}</a></div>`)
            : html`<div class="empty" style="padding:28px 10px">No call-backs due today.</div>`}
        </div></div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head"><h2>When people answer</h2><span class="muted small">Connect rate by hour (${tz}) · last 90 days${best ? html` · best: <b class="tnum">${best.hour}:00</b>` : ''}</span></div>
      <div class="card-body">
        ${d.bestHours.some((h) => h.dials) ? html`<div class="hours">${d.bestHours.map((h) => html`<div class="hour">
            <div class="tip tnum">${h.hour}:00 · ${pct(h.connected, h.dials)} connected (${h.connected}/${h.dials})</div>
            <div class="bar ${h.dials ? '' : 'zero'}" style="height:${h.dials ? Math.max(3, (h.rate / hourMax) * 100) : 2}%"></div>
            <span class="lab">${h.hour}</span></div>`)}</div><div class="hours-axis"></div>`
          : html`<div class="empty" style="padding:28px 10px">Shown once there are enough calls.</div>`}
      </div>
    </div>`}
  </div>`;
}

const kpi = (i, label, value, meta) => html`<div class="card kpi">
  <div class="row between"><span class="label">${label}</span><span class="metric-icon">${icon(i)}</span></div>
  <div class="value">${value}</div><div class="meta">${meta}</div></div>`;

function activityChart(bins) {
  const step = Math.max(1, Math.ceil(Math.max(...bins.map(b => b.dials)) / 4));
  const x = i => i * 600 / (bins.length - 1);
  const y = n => 168 - n * 42 / step;
  function line(key) {
    let d = 'M0 ' + y(bins[0][key]);
    bins.slice(1).forEach((b, i) => {
      const mid = (x(i) + x(i+1)) / 2;
      d += ' C ' + [mid, y(bins[i][key]), mid, y(b[key]), x(i+1), y(b[key])].join(' ');
    });
    return html`<path d="${d} L600 168 H0 Z" fill="url(#fill-${key})"/>
      <path d="${d}" stroke="var(--${key})" fill="none" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`;
  }
  return html`<section class="card chart-panel">
    <div class="row between wrap"><h2>Call activity</h2><div class="legend row"><span>Dials</span><span>Connected</span></div></div>
    <div class="plot">
      ${[0,1,2,3,4].map(i => html`<div class="gridline" style="bottom:${i*25}%"><span>${step*i}</span></div>`)}
      <svg viewBox="0 0 600 168" preserveAspectRatio="none" aria-hidden="true">
        <defs>${['dials','connected'].map(key => html`<linearGradient id="fill-${key}" x1="0" x2="0" y1="0" y2="1">
          <stop stop-color="var(--${key})" stop-opacity=".18"/><stop offset="1" stop-color="var(--${key})" stop-opacity=".01"/></linearGradient>`)}</defs>
        ${line('dials')}${line('connected')}
      </svg>
      ${bins.map((b, i) => html`<div class="point" tabindex="0" style="left:${i*100/(bins.length-1)}%;width:${95/bins.length}%" aria-label="${b.label}, ${b.dials} dials, ${b.connected} connected">
        <div class="plot-tip" style="--offset:${i*100/(bins.length-1)}%">${b.label}<br>${b.dials} dials · ${b.connected} connected</div>
        ${['dials', 'connected'].map(k => html`<i style="top:${y(b[k])/1.68}%;background:var(--${k})"></i>`)}
        ${i % Math.ceil(bins.length / 7) === 0 ? html`<span>${b.label}</span>` : ''}
      </div>`)}
    </div></section>`;
}

function outcomeChart(s) {
  const colors = ['var(--dials)', 'var(--connected)', '#f3b354', '#70afe9', 'var(--border-strong)'];
  let offset = 0;
  const entries = Object.entries(s.outcomes);
  const slices = entries.map(([, n], i) => {
    const start = offset;
    offset += n * 100 / (s.dials || 1);
    return html`<circle cx="60" cy="60" r="51" pathLength="100" stroke="${colors[i]}" stroke-dasharray="${Math.max(0, offset - start - (n === s.dials ? 0 : .55))} 100" stroke-dashoffset="${-start}"/>`;
  });
  return html`<section class="card chart-panel">
    <h2>Outbound outcomes</h2>
    <div class="breakdown">
      <div class="ring"><svg viewBox="0 0 120 120" fill="none" stroke-width="15" aria-hidden="true">
      <circle cx="60" cy="60" r="51" stroke="var(--sunken)"/>${slices}</svg>
      <div><b>${int(s.dials)}</b><span>Calls</span></div></div>
      <div class="key">${entries.map(([name, n], i) => html`<div class="row"><i style="background:${colors[i]}"></i><span class="grow">${name}</span><b>${int(n)}</b></div>`)}</div>
    </div></section>`;
}
