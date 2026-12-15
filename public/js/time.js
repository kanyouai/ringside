// Time-zone helpers (same algorithm as server/lib/time.js).
// The contacts' time zone (DEFAULT_TIMEZONE) and the user's own (MY_TIMEZONE).
// Names kept for compatibility; set from the server at start-up via setZones().
export let UK = 'Europe/London';
export let MY = 'Europe/London';
export function setZones(contacts, mine) { if (contacts) UK = contacts; if (mine) MY = mine; }
/** 'Europe/London' → 'London' */
export const tzLabel = (tz) => String(tz).split('/').pop().replace(/_/g, ' ');

const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export function parts(date, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
  const p = {};
  for (const { type, value } of f.formatToParts(date)) p[type] = value;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second, weekday: WD[p.weekday] };
}

function offset(date, tz) {
  const p = parts(date, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

/** 'YYYY-MM-DDTHH:mm' wall-clock in tz → Date */
export function zonedToUtc(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local || '');
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let d = new Date(guess - offset(new Date(guess), tz));
  return new Date(guess - offset(d, tz));
}

/** Date → 'YYYY-MM-DDTHH:mm' wall-clock in tz (for datetime-local inputs). */
export function toLocalInput(date, tz) {
  const p = parts(date, tz);
  const z = (n) => String(n).padStart(2, '0');
  return `${p.year}-${z(p.month)}-${z(p.day)}T${z(p.hour)}:${z(p.minute)}`;
}

export const fmtTime = (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export const fmtDay = (d, tz) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(d));
export const fmtDateTime = (d, tz = UK) => (d ? `${fmtDay(d, tz)}, ${fmtTime(d, tz)}` : '—');

export function relative(d) {
  if (!d) return '';
  const diff = (new Date(d) - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en-GB', { numeric: 'auto' });
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}

export function duration(sec) {
  if (sec == null) return '—';
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Is it inside the calling window in the contacts' time zone? Returns null or a warning string. */
export function ukCallingWarning(window, at = new Date()) {
  const p = parts(at, UK);
  const mins = p.hour * 60 + p.minute;
  const [sh, sm] = window.start.split(':').map(Number);
  const [eh, em] = window.end.split(':').map(Number);
  if (!window.days.includes(p.weekday)) return 'Today is outside your calling days.';
  if (mins < sh * 60 + sm || mins >= eh * 60 + em) return `It's outside ${window.start}–${window.end} (${tzLabel(UK)} time).`;
  return null;
}
