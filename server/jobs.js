// Persistent background job queue stored in SQLite, so work survives restarts.
import { all, insert, run, now } from './db.js';

const handlers = new Map(); // type -> { fn, concurrency, maxAttempts, backoffMs }
const running = new Map();  // type -> count of in-flight jobs
let timer = null;

export function registerJob(type, fn, { concurrency = 1, maxAttempts = 3, backoffMs = 5000 } = {}) {
  handlers.set(type, { fn, concurrency, maxAttempts, backoffMs });
  running.set(type, 0);
}

export function enqueue(type, payload, runAfter = new Date()) {
  return insert('jobs', {
    type, payload_json: JSON.stringify(payload), status: 'queued', attempts: 0,
    run_after: runAfter.toISOString(), created_at: now(),
  });
}

async function runJob(job, h) {
  running.set(job.type, running.get(job.type) + 1);
  try {
    await h.fn(JSON.parse(job.payload_json), job);
    run("UPDATE jobs SET status = 'done', updated_at = ? WHERE id = ?", now(), job.id);
  } catch (err) {
    const attempts = job.attempts + 1;
    const retry = attempts < h.maxAttempts && !err.permanent;
    const next = new Date(Date.now() + h.backoffMs * 2 ** (attempts - 1)).toISOString();
    run('UPDATE jobs SET status = ?, attempts = ?, run_after = ?, last_error = ?, updated_at = ? WHERE id = ?',
      retry ? 'queued' : 'failed', attempts, next, String(err.message || err).slice(0, 500), now(), job.id);
    if (!retry) console.warn(`[jobs] ${job.type} #${job.id} failed: ${err.message}`);
  } finally {
    running.set(job.type, running.get(job.type) - 1);
  }
}

export function tick() {
  const ts = now();
  for (const [type, h] of handlers) {
    const free = h.concurrency - running.get(type);
    if (free <= 0) continue;
    const jobs = all("SELECT * FROM jobs WHERE status = 'queued' AND type = ? AND run_after <= ? ORDER BY id LIMIT ?", type, ts, free);
    for (const job of jobs) {
      // Claim atomically: only the worker whose UPDATE changes the row runs the job.
      if (!claimJob(job.id, ts)) continue;
      runJob(job, h);
    }
  }
}

/** Move a queued job to running. Returns false if another worker got there first. */
export function claimJob(id, ts = now()) {
  return run("UPDATE jobs SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'", ts, id).changes === 1;
}

export function startJobs(intervalMs = 500) {
  // Jobs that were mid-flight when the server stopped go back in the queue — only the
  // types handled here. ('ai_call' jobs belong to the campaign runner and must never be redialed.)
  for (const type of handlers.keys()) run("UPDATE jobs SET status = 'queued' WHERE status = 'running' AND type = ?", type);
  run("DELETE FROM jobs WHERE status IN ('done','cancelled') AND created_at < ?", new Date(Date.now() - 7 * 86400_000).toISOString());
  timer = setInterval(tick, intervalMs);
  timer.unref();
}

export function stopJobs() { clearInterval(timer); }

export class PermanentError extends Error {
  constructor(msg) { super(msg); this.permanent = true; }
}
