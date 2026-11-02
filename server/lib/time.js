// Time-zone helpers built on Intl, so no extra dependency is needed.

const fmtCache = new Map();
function partsFormatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    }));
  }
  return fmtCache.get(tz);
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of `date` in time zone `tz`. weekday: 0 = Sunday. */
export function zonedParts(date, tz) {
  const p = {};
  for (const { type, value } of partsFormatter(tz).formatToParts(date)) p[type] = value;
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: WEEKDAYS[p.weekday],
  };
}

function offsetMs(date, tz) {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert a wall-clock string 'YYYY-MM-DDTHH:mm' in `tz` to a UTC Date. */
export function zonedToUtc(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(local || '');
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let d = new Date(guess - offsetMs(new Date(guess), tz));
  d = new Date(guess - offsetMs(d, tz)); // second pass settles DST edges
  return d;
}

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
};

/** Is `date` inside the window { days:[0-6], start:'HH:mm', end:'HH:mm' } in `tz`? */
export function inWindow(date, tz, window) {
  const p = zonedParts(date, tz);
  if (!window.days.includes(p.weekday)) return false;
  const mins = p.hour * 60 + p.minute;
  return mins >= toMinutes(window.start) && mins < toMinutes(window.end);
}

/** Start of today / week / month in `tz`, as UTC ISO strings. */
export function periodStart(period, tz, from = new Date()) {
  const p = zonedParts(from, tz);
  let { year, month, day } = p;
  if (period === 'week') {
    const back = (p.weekday + 6) % 7; // weeks start Monday
    const d = new Date(Date.UTC(year, month - 1, day - back));
    year = d.getUTCFullYear(); month = d.getUTCMonth() + 1; day = d.getUTCDate();
  } else if (period === 'month') {
    day = 1;
  }
  const pad = (n) => String(n).padStart(2, '0');
  return zonedToUtc(`${year}-${pad(month)}-${pad(day)}T00:00`, tz).toISOString();
}

export function formatIn(date, tz, opts = {}) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short', ...opts }).format(date);
}
