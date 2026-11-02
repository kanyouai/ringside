// Lead helpers: status badges, number lookups, dialer queue.
import { one, all, run, update } from './db.js';
import { isDnc, tpsState } from './compliance.js';
import { registerJob, enqueue, PermanentError } from './jobs.js';
import { tw } from './twilio.js';
import { twilioConfigured } from './config.js';
import { broadcast } from './events.js';
import { formatNational } from './lib/phone.js';

export const FINAL_STATUSES = ['not_interested', 'wrong_number', 'meeting', 'dnc'];

/** One badge per lead: ready | needs_tps | invalid | dnc | called | interested | checking */
export function badgeFor(lead) {
  if (lead.status === 'dnc' || isDnc(lead.phone_e164)) return 'dnc';
  if (lead.number_status === 'invalid' || lead.number_status === 'inactive') return 'invalid';
  if (lead.number_status === 'pending') return 'checking';
  if (lead.status === 'interested' || lead.status === 'meeting') return 'interested';
  if (lead.attempts > 0 || lead.status !== 'new') return 'called';
  if (['registered', 'unchecked', 'stale'].includes(tpsState(lead))) return 'needs_tps';
  return 'ready';
}

export function decorate(lead) {
  if (!lead) return lead;
  return {
    ...lead,
    badge: badgeFor(lead),
    tps_state: tpsState(lead),
    phone_national: formatNational(lead.phone_e164),
    extra: lead.extra_json ? JSON.parse(lead.extra_json) : {},
    lookup: lead.lookup_json ? JSON.parse(lead.lookup_json) : null,
  };
}

export const getLead = (id) => decorate(one('SELECT * FROM leads WHERE id = ?', id));

export function listProgress(listId) {
  const r = one(`SELECT COUNT(*) AS total, SUM(number_status != 'pending') AS done FROM leads WHERE list_id = ?`, listId);
  return { listId: Number(listId), total: r.total, done: r.done || 0 };
}

/**
 * Leads to show in the dialer queue for a list.
 * filter: 'ready' (default) | 'retry' (no answer / voicemail / busy) | 'callbacks'
 */
export function dialerQueue(listId, filter = 'ready') {
  const leads = all('SELECT * FROM leads WHERE list_id = ? ORDER BY priority DESC, id', listId).map(decorate);
  const nowIso = new Date().toISOString();
  const due = (l) => l.status === 'callback' && l.next_callback_at && l.next_callback_at <= nowIso;
  const callable = (l) => !['dnc', 'invalid', 'checking'].includes(l.badge) && !FINAL_STATUSES.includes(l.status);
  let out;
  if (filter === 'callbacks') out = leads.filter((l) => callable(l) && l.status === 'callback');
  else if (filter === 'retry') out = leads.filter((l) => callable(l) && l.status === 'called');
  else out = leads.filter((l) => l.badge === 'ready' || (callable(l) && due(l)));
  return out.sort((a, b) => (due(b) - due(a)) || (b.priority - a.priority) || (a.id - b.id));
}

// ── Number lookup worker ────────────────────────────────────────────────
async function lookupLead({ leadId }) {
  const lead = one('SELECT l.*, li.paid_checks FROM leads l JOIN lists li ON li.id = l.list_id WHERE l.id = ?', leadId);
  if (!lead) return;
  if (!lead.phone_e164) {
    update('leads', leadId, { number_status: 'invalid' });
  } else if (!twilioConfigured()) {
    // Local format check already passed at import; Twilio not set up yet.
    update('leads', leadId, { number_status: 'valid', lookup_json: JSON.stringify({ skipped: 'Twilio not configured' }) });
  } else {
    const fields = lead.paid_checks ? 'line_type_intelligence,line_status' : undefined;
    let res;
    try {
      res = await tw().lookups.v2.phoneNumbers(lead.phone_e164).fetch(fields ? { fields } : {});
    } catch (err) {
      if (err.status === 404) {
        update('leads', leadId, { number_status: 'invalid', lookup_json: JSON.stringify({ error: 'not found' }) });
        return emitProgress(lead.list_id);
      }
      if (err.status === 401 || err.status === 403) throw new PermanentError(`Twilio auth failed: ${err.message}`);
      throw err;
    }
    const data = {
      valid: res.valid,
      validation_errors: res.validationErrors,
      national_format: res.nationalFormat,
      country_code: res.countryCode,
      line_type_intelligence: res.lineTypeIntelligence || undefined,
      line_status: res.lineStatus || undefined,
    };
    let status = res.valid ? 'valid' : 'invalid';
    const ls = res.lineStatus?.status;
    if (ls === 'inactive' || ls === 'unreachable') status = 'inactive';
    const lineType = res.lineTypeIntelligence?.type
      ? String(res.lineTypeIntelligence.type).replace('nonFixedVoip', 'voip').replace('fixedVoip', 'voip').replace('tollFree', 'toll_free')
      : lead.line_type;
    update('leads', leadId, { number_status: status, line_type: lineType, lookup_json: JSON.stringify(data) });
  }
  emitProgress(lead.list_id);
}

const progressTimers = new Map();
function emitProgress(listId) {
  // Throttle: at most ~3 progress events per second per list.
  if (progressTimers.has(listId)) return;
  progressTimers.set(listId, setTimeout(() => {
    progressTimers.delete(listId);
    broadcast('lookup_progress', listProgress(listId));
  }, 300));
}

export function registerLookupJobs() {
  registerJob('lookup', lookupLead, { concurrency: 5, maxAttempts: 4, backoffMs: 3000 });
}

export function queueLookups(leadIds) {
  for (const id of leadIds) enqueue('lookup', { leadId: id });
}

export function recheckList(listId) {
  run("UPDATE leads SET number_status = 'pending' WHERE list_id = ? AND phone_e164 IS NOT NULL", listId);
  queueLookups(all('SELECT id FROM leads WHERE list_id = ? AND phone_e164 IS NOT NULL', listId).map((r) => r.id));
}
