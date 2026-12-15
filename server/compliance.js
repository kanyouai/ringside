// Server-side call guardrails. The UI shows the same reasons, but this is the
// only place that decides whether a call may be placed.
import { one } from './db.js';
import { getSetting } from './settings.js';
import { config } from './config.js';
import { inWindow } from './lib/time.js';
import { isUk } from './lib/phone.js';

export function isDnc(e164) {
  return Boolean(e164 && one('SELECT 1 FROM dnc WHERE phone_e164 = ?', e164));
}

export function tpsState(lead, at = new Date()) {
  if (!isUk(lead.phone_e164) || !getSetting('tps_block')) return 'not_required';
  if (lead.tps_status === 'registered') return 'registered';
  if (lead.tps_status !== 'clear' || !lead.tps_checked_at) return 'unchecked';
  const maxAge = Number(getSetting('tps_max_age_days')) * 86400_000;
  return at - new Date(lead.tps_checked_at) > maxAge ? 'stale' : 'clear';
}

/**
 * Check every rule for calling `lead` in `mode` ('human' | 'ai').
 * Returns { ok, blocks: [{ code, message, overridable }] }.
 * Hard blocks (DNC, invalid number, AI without consent) can never be overridden.
 * `override` lifts overridable blocks for human calls only — the caller must audit it.
 */
export function checkCall(lead, mode, { override = false, at = new Date(), window, tz = config.defaultTimezone } = {}) {
  const blocks = [];
  const add = (code, message, overridable = false) => blocks.push({ code, message, overridable });

  if (!lead.phone_e164 || lead.number_status === 'invalid') add('invalid', 'This number is invalid.');
  if (isDnc(lead.phone_e164) || lead.status === 'dnc') add('dnc', 'This number is on your Do-not-call list.');

  if (mode === 'ai' && !lead.consent_ai_call) {
    add('no_consent', 'AI calls need recorded consent. UK law requires specific consent for automated marketing calls.');
  }

  const tps = tpsState(lead, at);
  if (tps === 'registered') add('tps_registered', 'This UK number is registered with TPS/CTPS.', mode === 'human');
  if (tps === 'unchecked') add('tps_unchecked', 'This UK number has not been screened against TPS.', mode === 'human');
  if (tps === 'stale') add('tps_stale', `TPS check is older than ${getSetting('tps_max_age_days')} days.`, mode === 'human');

  const win = window || getSetting('calling_window');
  if (!inWindow(at, tz, win)) {
    add('outside_window', `Outside the calling window (${win.start}–${win.end}, ${tz}).`, mode === 'human');
  }

  const active = override ? blocks.filter((b) => !b.overridable) : blocks;
  return { ok: active.length === 0, blocks, overridden: override ? blocks.filter((b) => b.overridable) : [] };
}
