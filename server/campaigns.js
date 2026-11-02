// AI campaign runner. Queue items are rows in `jobs` (type 'ai_call'), so a
// running campaign picks up where it left off after a restart.
import { one, all, run, insert, update, now } from './db.js';
import { config } from './config.js';
import { checkCall } from './compliance.js';
import { agentHealth } from './agentLink.js';
import { broadcast } from './events.js';
import { inWindow } from './lib/time.js';
import { startAiCall, setCampaignHook, ACTIVE_STATUSES } from './calls.js';

export const CAMPAIGN_DEFAULTS = {
  maxConcurrent: 2,
  gapSeconds: 20,
  window: { days: [1, 2, 3, 4, 5], start: '09:00', end: '20:00' },
  maxAttempts: 1,
  retryDelayMinutes: 120,
};

const settingsOf = (c) => ({ ...CAMPAIGN_DEFAULTS, ...JSON.parse(c.settings_json) });
const jobsOf = (campaignId, status) => all(
  "SELECT * FROM jobs WHERE type = 'ai_call' AND json_extract(payload_json, '$.campaignId') = ?" + (status ? ' AND status = ?' : ''),
  ...(status ? [campaignId, status] : [campaignId]),
);

export function createCampaign({ name, listId, leadIds, settings = {}, user }) {
  const s = { ...CAMPAIGN_DEFAULTS, ...settings };
  s.maxConcurrent = Math.min(Math.max(1, Number(s.maxConcurrent) || 1), 10);
  s.gapSeconds = Math.max(0, Number(s.gapSeconds) || 0);
  s.maxAttempts = Math.min(Math.max(1, Number(s.maxAttempts) || 1), 5);

  const ids = leadIds?.length ? leadIds : all("SELECT id FROM leads WHERE list_id = ? AND call_mode = 'ai'", listId).map((r) => r.id);
  const skipped = [];
  const ok = [];
  for (const id of ids) {
    const lead = one('SELECT * FROM leads WHERE id = ?', id);
    if (!lead) continue;
    // Ignore the time window here — the runner waits for it. Everything else must pass now.
    const check = checkCall(lead, 'ai', { window: { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' } });
    if (!check.ok) skipped.push({ leadId: id, business: lead.business, reasons: check.blocks.map((b) => b.code) });
    else ok.push(id);
  }
  if (!ok.length) return { error: 'No leads can be AI-called. Each lead needs AI consent, a valid number, and no DNC/TPS block.', skipped };

  const campaignId = insert('campaigns', {
    name: name || `AI campaign ${new Date().toLocaleDateString('en-GB')}`, list_id: listId ?? null,
    status: 'running', settings_json: JSON.stringify(s), created_by: user?.id ?? null, created_at: now(),
  });
  for (const leadId of ok) {
    insert('jobs', { type: 'ai_call', payload_json: JSON.stringify({ campaignId, leadId }), status: 'queued', attempts: 0, run_after: now(), created_at: now() });
  }
  emitCampaign(campaignId);
  return { campaignId, queued: ok.length, skipped };
}

export function campaignView(c) {
  const counts = Object.fromEntries(all(
    "SELECT status, COUNT(*) AS n FROM jobs WHERE type = 'ai_call' AND json_extract(payload_json, '$.campaignId') = ? GROUP BY status", c.id,
  ).map((r) => [r.status, r.n]));
  const calls = all('SELECT status, outcome FROM calls WHERE campaign_id = ?', c.id);
  const outcomes = {};
  for (const call of calls) if (call.outcome) outcomes[call.outcome] = (outcomes[call.outcome] || 0) + 1;
  const s = settingsOf(c);
  return {
    ...c, settings: s, settings_json: undefined,
    queued: counts.queued || 0, placed: counts.done || 0, skipped: counts.skipped || 0, cancelled: counts.cancelled || 0,
    active: calls.filter((x) => ACTIVE_STATUSES.includes(x.status)).length,
    outcomes,
    inWindow: inWindow(new Date(), config.defaultTimezone, s.window),
  };
}

const emitCampaign = (id) => {
  const c = one('SELECT * FROM campaigns WHERE id = ?', id);
  if (c) broadcast('campaign', campaignView(c));
};

export function setCampaignStatus(id, status, reason = null) {
  const c = one('SELECT * FROM campaigns WHERE id = ?', id);
  if (!c) return null;
  if (status === 'stopped') run("UPDATE jobs SET status = 'cancelled' WHERE type = 'ai_call' AND status = 'queued' AND json_extract(payload_json, '$.campaignId') = ?", id);
  update('campaigns', id, { status, pause_reason: reason });
  emitCampaign(id);
  return campaignView(one('SELECT * FROM campaigns WHERE id = ?', id));
}

const busy = new Set();

async function stepCampaign(c) {
  const s = settingsOf(c);
  if (!inWindow(new Date(), config.defaultTimezone, s.window)) return;
  const active = one(`SELECT COUNT(*) AS n FROM calls WHERE campaign_id = ? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`, c.id, ...ACTIVE_STATUSES).n;
  if (active >= s.maxConcurrent) return;
  if (c.last_call_at && Date.now() - new Date(c.last_call_at) < s.gapSeconds * 1000) return;

  const job = one(
    "SELECT * FROM jobs WHERE type = 'ai_call' AND status = 'queued' AND run_after <= ? AND json_extract(payload_json, '$.campaignId') = ? ORDER BY run_after, id LIMIT 1",
    now(), c.id,
  );
  if (!job) {
    const pending = one("SELECT COUNT(*) AS n FROM jobs WHERE type = 'ai_call' AND status IN ('queued','running') AND json_extract(payload_json, '$.campaignId') = ?", c.id).n;
    if (!pending && !active) setCampaignStatus(c.id, 'completed');
    return;
  }

  // Never place a call while the agent is down.
  const health = await agentHealth({ maxAgeMs: 0 });
  if (!health.ok) {
    setCampaignStatus(c.id, 'paused', `AI agent is down (${typeof health.detail === 'string' ? health.detail : 'unhealthy'}). No calls were placed.`);
    return;
  }

  const { leadId } = JSON.parse(job.payload_json);
  const lead = one('SELECT * FROM leads WHERE id = ?', leadId);
  run("UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ?", now(), job.id);
  if (!lead) { run("UPDATE jobs SET status = 'skipped', last_error = 'lead deleted' WHERE id = ?", job.id); return; }

  const out = await startAiCall(lead, { campaignId: c.id, window: s.window });
  if (out.agentDown) {
    run("UPDATE jobs SET status = 'queued' WHERE id = ?", job.id);
    setCampaignStatus(c.id, 'paused', out.error);
    return;
  }
  if (out.error && !out.callId) {
    run("UPDATE jobs SET status = 'skipped', last_error = ?, updated_at = ? WHERE id = ?",
      out.blocks ? out.blocks.map((b) => b.code).join(',') : out.error, now(), job.id);
  } else {
    run("UPDATE jobs SET status = 'done', last_error = ?, updated_at = ? WHERE id = ?", out.error || null, now(), job.id);
  }
  update('campaigns', c.id, { last_call_at: now() });
  emitCampaign(c.id);
}

export async function campaignTick() {
  for (const c of all("SELECT * FROM campaigns WHERE status = 'running'")) {
    if (busy.has(c.id)) continue;
    busy.add(c.id);
    try { await stepCampaign(c); } catch (e) { console.error(`[campaign ${c.id}] ${e.message}`); } finally { busy.delete(c.id); }
  }
}

// Re-queue unanswered leads until maxAttempts is reached.
function onCallEnded(call) {
  const c = one('SELECT * FROM campaigns WHERE id = ?', call.campaign_id);
  if (!c) return;
  const s = settingsOf(c);
  const lead = call.lead_id && one('SELECT * FROM leads WHERE id = ?', call.lead_id);
  const retryable = ['no_answer', 'busy', 'voicemail', 'failed'].includes(call.outcome);
  if (lead && retryable && lead.attempts < s.maxAttempts && c.status !== 'stopped') {
    insert('jobs', {
      type: 'ai_call', payload_json: JSON.stringify({ campaignId: c.id, leadId: lead.id }), status: 'queued', attempts: 0,
      run_after: new Date(Date.now() + s.retryDelayMinutes * 60_000).toISOString(), created_at: now(),
    });
  }
  emitCampaign(c.id);
}

let timer = null;
export function startCampaignRunner(intervalMs = 2000) {
  setCampaignHook(onCallEnded);
  // A job left 'running' by a crash already placed (or tried to place) its call.
  run("UPDATE jobs SET status = 'done' WHERE type = 'ai_call' AND status = 'running'");
  timer = setInterval(campaignTick, intervalMs);
  timer.unref();
}
export function stopCampaignRunner() { clearInterval(timer); }
