// AI campaign runner. Queue items are rows in `jobs` (type 'ai_call'), so a
// running campaign picks up where it left off after a restart.
//
// Single-instance design: one app process runs the campaign loop. Job claims are
// atomic in SQLite, but run only one app container against a database.
import { one, all, run, insert, update, now, tx } from './db.js';
import { config } from './config.js';
import { checkCall } from './compliance.js';
import { getSetting } from './settings.js';
import { agentHealth } from './agentLink.js';
import { broadcast } from './events.js';
import { inWindow } from './lib/time.js';
import { startAiCall, setCampaignHook, ACTIVE_STATUSES, REVIEW } from './calls.js';

export const CAMPAIGN_DEFAULTS = {
  maxConcurrent: 2,
  gapSeconds: 20,
  window: { days: [1, 2, 3, 4, 5], start: '09:00', end: '20:00' },
  timezone: config.defaultTimezone, // the calling window is checked in this time zone
  startAt: null, // ISO time; no calls before it
  maxAttempts: 1,
  retryDelayMinutes: 120,
};

const ANY_TIME = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
const settingsOf = (c) => ({ ...CAMPAIGN_DEFAULTS, ...JSON.parse(c.settings_json) });
const marks = ACTIVE_STATUSES.map(() => '?').join(',');

function validTz(tz) {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

/** Clean and bound user-supplied campaign settings. Throws a 400 error for bad input. */
export function normaliseSettings(settings = {}) {
  const s = { ...CAMPAIGN_DEFAULTS, ...settings };
  const bad = (msg) => { throw Object.assign(new Error(msg), { status: 400 }); };
  s.maxConcurrent = Math.min(Math.max(1, Number(s.maxConcurrent) || 1), 10);
  s.gapSeconds = Math.min(Math.max(0, Number(s.gapSeconds) || 0), 3600);
  s.maxAttempts = Math.min(Math.max(1, Number(s.maxAttempts) || 1), 5);
  s.retryDelayMinutes = Math.min(Math.max(10, Number(s.retryDelayMinutes) || 120), 7 * 24 * 60);
  if (!validTz(s.timezone)) bad(`"${s.timezone}" is not a valid time zone.`);
  const w = s.window || {};
  const hhmm = /^([01]\d|2[0-4]):[0-5]\d$/;
  if (!Array.isArray(w.days) || !w.days.length || w.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) bad('Pick at least one calling day.');
  if (!hhmm.test(w.start) || !hhmm.test(w.end) || w.start >= w.end) bad('The calling window needs a start time before its end time (HH:MM).');
  s.window = { days: [...new Set(w.days)].sort(), start: w.start, end: w.end };
  if (s.startAt) {
    const d = new Date(s.startAt);
    if (Number.isNaN(d.getTime())) bad('Start time is not a valid date.');
    s.startAt = d.toISOString();
  } else s.startAt = null;
  return s;
}

/**
 * Who would be called, and who is excluded and why. The time window is ignored here
 * (the runner waits for it); every other rule must pass now.
 */
export function previewCampaign({ listId, leadIds }) {
  const ids = leadIds?.length
    ? leadIds.map(Number).filter(Boolean)
    : all("SELECT id FROM leads WHERE list_id = ? AND call_mode = 'ai'", listId).map((r) => r.id);
  const eligible = [];
  const excluded = [];
  for (const id of ids) {
    const lead = one('SELECT * FROM leads WHERE id = ?', id);
    if (!lead) continue;
    const check = checkCall(lead, 'ai', { window: ANY_TIME });
    const row = { leadId: id, business: lead.business, contact: lead.contact_name, phone: lead.phone_e164 || lead.phone_raw };
    if (check.ok) eligible.push(row);
    else excluded.push({ ...row, reasons: check.blocks.map((b) => ({ code: b.code, message: b.message })) });
  }
  return { eligible, excluded };
}

export function createCampaign({ name, listId, leadIds, settings = {}, user }) {
  const s = normaliseSettings(settings);
  const { eligible, excluded } = previewCampaign({ listId, leadIds });
  const skipped = excluded.map((x) => ({ leadId: x.leadId, business: x.business, reasons: x.reasons.map((r) => r.code) }));
  if (!eligible.length) return { error: 'No contacts can be AI-called. Each needs recorded AI consent, a valid number, and no Do-not-call or TPS block.', skipped };

  let campaignId;
  tx(() => {
    campaignId = insert('campaigns', {
      name: String(name || `AI campaign ${new Date().toISOString().slice(0, 10)}`).slice(0, 120), list_id: listId ?? null,
      status: 'running', settings_json: JSON.stringify(s), created_by: user?.id ?? null, created_at: now(),
    });
    for (const { leadId } of eligible) {
      insert('jobs', { type: 'ai_call', payload_json: JSON.stringify({ campaignId, leadId }), status: 'queued', attempts: 0, run_after: s.startAt || now(), created_at: now() });
    }
  })();
  emitCampaign(campaignId);
  return { campaignId, queued: eligible.length, skipped };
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
    review: calls.filter((x) => x.status === REVIEW).length,
    active: calls.filter((x) => ACTIVE_STATUSES.includes(x.status)).length,
    outcomes,
    inWindow: inWindow(new Date(), s.timezone, s.window),
    notStartedYet: Boolean(s.startAt && new Date(s.startAt) > new Date()),
  };
}

const emitCampaign = (id) => {
  const c = one('SELECT * FROM campaigns WHERE id = ?', id);
  if (c) broadcast('campaign', campaignView(c));
};

/**
 * paused  = no new calls; calls already in progress continue.
 * stopped = no new calls ever; queued contacts are cancelled. In-progress calls continue
 *           (end them separately with endActiveAiCalls).
 */
export function setCampaignStatus(id, status, reason = null) {
  const c = one('SELECT * FROM campaigns WHERE id = ?', id);
  if (!c) return null;
  if (status === 'stopped') run("UPDATE jobs SET status = 'cancelled' WHERE type = 'ai_call' AND status = 'queued' AND json_extract(payload_json, '$.campaignId') = ?", id);
  update('campaigns', id, { status, pause_reason: reason });
  emitCampaign(id);
  return campaignView(one('SELECT * FROM campaigns WHERE id = ?', id));
}

/** Live AI calls across the whole app, for the global limit. */
const liveAiCalls = () => one(`SELECT COUNT(*) AS n FROM calls WHERE mode = 'ai' AND status IN (${marks})`, ...ACTIVE_STATUSES).n;

const busy = new Set();

async function stepCampaign(c) {
  if (getSetting('ai_calls_stopped')) return;
  const s = settingsOf(c);
  if (s.startAt && new Date(s.startAt) > new Date()) return;
  if (!inWindow(new Date(), s.timezone, s.window)) return;
  const active = one(`SELECT COUNT(*) AS n FROM calls WHERE campaign_id = ? AND status IN (${marks})`, c.id, ...ACTIVE_STATUSES).n;
  if (active >= s.maxConcurrent) return;
  if (liveAiCalls() >= Math.max(1, Number(getSetting('max_concurrent_ai_calls')) || 1)) return;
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
    setCampaignStatus(c.id, 'paused', `AI agent is unavailable (${typeof health.detail === 'string' ? health.detail : 'unhealthy'}). No calls were placed.`);
    return;
  }
  // The campaign may have been paused while we waited for the health check.
  if (one('SELECT status FROM campaigns WHERE id = ?', c.id)?.status !== 'running') return;

  // Claim the job atomically so it can never be dialed twice.
  if (run("UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'", now(), job.id).changes !== 1) return;
  const { leadId } = JSON.parse(job.payload_json);
  const lead = one('SELECT * FROM leads WHERE id = ?', leadId);
  if (!lead) { run("UPDATE jobs SET status = 'skipped', last_error = 'contact deleted' WHERE id = ?", job.id); return; }

  update('campaigns', c.id, { last_call_at: now() });
  const out = await startAiCall(lead, { campaignId: c.id, window: s.window, tz: s.timezone });
  if (out.agentDown || out.stopped) {
    run("UPDATE jobs SET status = 'queued' WHERE id = ?", job.id);
    if (out.agentDown) setCampaignStatus(c.id, 'paused', out.error);
    return;
  }
  if (out.ambiguous) {
    run("UPDATE jobs SET status = 'review', last_error = ?, updated_at = ? WHERE id = ?", out.error, now(), job.id);
  } else if (out.error && !out.callId) {
    run("UPDATE jobs SET status = 'skipped', last_error = ?, updated_at = ? WHERE id = ?",
      out.blocks ? out.blocks.map((b) => b.code).join(',') : out.error, now(), job.id);
  } else {
    run("UPDATE jobs SET status = 'done', last_error = ?, updated_at = ? WHERE id = ?", out.error || null, now(), job.id);
  }
  emitCampaign(c.id);
}

export async function campaignTick() {
  for (const c of all("SELECT * FROM campaigns WHERE status = 'running'")) {
    if (busy.has(c.id)) continue;
    busy.add(c.id);
    try { await stepCampaign(c); } catch (e) { console.error(`[campaign ${c.id}] ${e.message}`); } finally { busy.delete(c.id); }
  }
}

// Re-queue unanswered contacts until maxAttempts is reached. Called once per finished call.
function onCallEnded(call) {
  const c = one('SELECT * FROM campaigns WHERE id = ?', call.campaign_id);
  if (!c) return;
  const s = settingsOf(c);
  const lead = call.lead_id && one('SELECT * FROM leads WHERE id = ?', call.lead_id);
  const retryable = ['no_answer', 'busy', 'voicemail'].includes(call.outcome);
  const attempts = lead ? one('SELECT COUNT(*) AS n FROM calls WHERE campaign_id = ? AND lead_id = ? AND is_test = 0', c.id, lead.id).n : 0;
  const alreadyQueued = lead && one(
    "SELECT 1 FROM jobs WHERE type = 'ai_call' AND status IN ('queued','running') AND json_extract(payload_json, '$.campaignId') = ? AND json_extract(payload_json, '$.leadId') = ?",
    c.id, lead.id,
  );
  if (lead && retryable && attempts < s.maxAttempts && !alreadyQueued && !['stopped', 'completed'].includes(c.status)) {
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
  // A job left 'running' by a crash may already have placed its call: send it to review, never redial.
  run("UPDATE jobs SET status = 'review', last_error = 'Server restarted during this call attempt' WHERE type = 'ai_call' AND status = 'running'");
  timer = setInterval(campaignTick, intervalMs);
  timer.unref();
}
export function stopCampaignRunner() { clearInterval(timer); }
