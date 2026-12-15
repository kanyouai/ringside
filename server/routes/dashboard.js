import express from 'express';
import { all, one } from '../db.js';
import { config } from '../config.js';
import { getSetting } from '../settings.js';
import { publicCall, REVIEW } from '../calls.js';
import { campaignView } from '../campaigns.js';
import { periodStart, zonedParts, zonedToUtc } from '../lib/time.js';
import { decorate } from '../leads.js';

const router = express.Router();

export function stats(fromIso) {
  const counts = one(`SELECT
    COUNT(*) FILTER (WHERE direction = 'outbound') AS dials,
    COUNT(*) FILTER (WHERE direction = 'outbound' AND answered_at IS NOT NULL AND COALESCE(answered_by,'') NOT LIKE 'machine%') AS connected,
    COUNT(*) FILTER (WHERE duration_sec >= 30) AS conversations,
    COUNT(*) FILTER (WHERE outcome IN ('interested','meeting_booked','meeting_requested')) AS interested,
    COUNT(*) FILTER (WHERE outcome = 'meeting_booked') AS meetings,
    COUNT(*) FILTER (WHERE outcome = 'meeting_requested') AS meetingsRequested,
    COUNT(*) FILTER (WHERE outcome_source = 'ai') AS aiInferred,
    COUNT(*) FILTER (WHERE direction = 'outbound' AND mode = 'ai') AS ai,
    COUNT(*) FILTER (WHERE direction = 'outbound' AND mode = 'human') AS human,
    COUNT(*) FILTER (WHERE direction = 'inbound') AS inbound,
    COALESCE(SUM(CAST((duration_sec + 59) / 60 AS INTEGER)),0) AS minutes,
    ROUND(COALESCE(SUM(cost_estimate),0),2) AS cost
    FROM calls WHERE created_at >= ? AND status != 'prepared' AND is_test = 0`, fromIso);
  return counts;
}

// Calendar days use the contact time zone, including 23/25-hour days.
function activity(days, tz) {
  const { year, month, day } = zonedParts(new Date(), tz);
  const date = offset => new Date(Date.UTC(year, month - 1, day + offset));
  const dateKey = d => d.toISOString().slice(0, 10);
  const since = zonedToUtc(dateKey(date(1 - days)) + 'T00:00', tz).toISOString();
  const bins = Array.from({ length: days === 1 ? 12 : days }, (_, i) => ({
    label: days === 1 ? (i * 2) + ':00' : date(i + 1 - days).toLocaleDateString('en-GB', {
      timeZone: 'UTC', ...(days === 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' }),
    }),
    dials: 0, connected: 0,
  }));
  const outcomes = { Interested: 0, 'Call back': 0, Voicemail: 0, 'No answer': 0, Other: 0 };
  const rows = all("SELECT created_at, answered_at, answered_by, outcome FROM calls WHERE direction = 'outbound' AND is_test = 0 AND status != 'prepared' AND created_at >= ?", since);
  for (const c of rows) {
    const p = zonedParts(new Date(c.created_at), tz);
    const index = days === 1 ? Math.floor(p.hour / 2) : (Date.UTC(p.year, p.month - 1, p.day) - date(1 - days)) / 86400000;
    const bin = bins[index];
    if (!bin) continue;
    bin.dials++;
    if (c.answered_at && !String(c.answered_by || '').startsWith('machine')) bin.connected++;
    const category = ['interested', 'meeting_booked', 'meeting_requested'].includes(c.outcome) ? 'Interested'
      : c.outcome === 'callback' ? 'Call back' : c.outcome === 'voicemail' ? 'Voicemail' : c.outcome === 'no_answer' ? 'No answer' : 'Other';
    outcomes[category]++;
  }
  return { ...stats(since), bins, outcomes };
}

router.get('/dashboard', (req, res) => {
  const tz = config.defaultTimezone;
  const periods = {
    today: activity(1, tz),
    last7: activity(7, tz),
    last30: activity(30, tz),
    week: stats(periodStart('week', tz)),
    month: stats(periodStart('month', tz)),
  };

  // Call-backs due by the end of today (UK), including overdue ones.
  const p = zonedParts(new Date(), tz);
  const tomorrow = new Date(Date.UTC(p.year, p.month - 1, p.day + 1)).toISOString().slice(0, 10);
  const endOfToday = zonedToUtc(tomorrow + 'T00:00', tz).toISOString();
  const callbacks = all(`SELECT l.*, li.name AS list_name FROM leads l JOIN lists li ON li.id = l.list_id
    WHERE l.status = 'callback' AND l.next_callback_at IS NOT NULL AND l.next_callback_at < ? ORDER BY l.next_callback_at LIMIT 50`, endOfToday)
    .map((l) => ({ ...decorate(l), list_name: l.list_name }));

  // Inbound calls nobody answered, with no outbound call back since.
  const missed = all(`SELECT c.*, l.business, l.contact_name FROM calls c LEFT JOIN leads l ON l.id = c.lead_id
    WHERE c.direction = 'inbound' AND c.outcome = 'missed' AND c.created_at >= ?
      AND NOT EXISTS (SELECT 1 FROM calls o WHERE o.direction = 'outbound' AND o.to_number = c.from_number AND o.created_at > c.created_at)
    ORDER BY c.id DESC LIMIT 20`, new Date(Date.now() - 14 * 86400_000).toISOString());

  // Connect rate by UK hour over the last 90 days.
  const recent = all("SELECT created_at, answered_at, answered_by FROM calls WHERE direction = 'outbound' AND status != 'prepared' AND is_test = 0 AND created_at >= ?",
    new Date(Date.now() - 90 * 86400_000).toISOString());
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, dials: 0, connected: 0 }));
  for (const c of recent) {
    const h = zonedParts(new Date(c.created_at), tz).hour;
    hours[h].dials++;
    if (c.answered_at && !String(c.answered_by || '').startsWith('machine')) hours[h].connected++;
  }
  const bestHours = hours.filter((h) => h.hour >= 8 && h.hour <= 20).map((h) => ({ ...h, rate: h.dials ? h.connected / h.dials : 0 }));

  // Problems that need a person.
  const attention = [];
  if (getSetting('ai_calls_stopped')) attention.push({ level: 'danger', text: 'AI calling is stopped for the whole app.', href: '#/campaigns', action: 'Open Campaigns' });
  const review = one(`SELECT COUNT(*) AS n FROM calls WHERE status = ?`, REVIEW).n;
  if (review) attention.push({ level: 'warn', text: `${review} call${review === 1 ? '' : 's'} need review: Twilio did not confirm whether ${review === 1 ? 'it was' : 'they were'} placed. Check before calling again.`, href: '#/calls?status=needs_review', action: 'Review' });
  for (const c of all("SELECT id, name, pause_reason FROM campaigns WHERE status = 'paused' AND pause_reason IS NOT NULL ORDER BY id DESC LIMIT 5")) {
    attention.push({ level: 'warn', text: `Campaign "${c.name}" paused: ${c.pause_reason}`, href: '#/campaigns', action: 'Open' });
  }
  const failedJobs = one("SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed' AND type = 'recording' AND updated_at >= ?", new Date(Date.now() - 7 * 86400_000).toISOString()).n;
  if (failedJobs) attention.push({ level: 'warn', text: `${failedJobs} recording download${failedJobs === 1 ? '' : 's'} failed this week. See the server log.`, href: '#/calls', action: 'Calls' });

  const recentCalls = all(`SELECT c.*, l.business, l.contact_name FROM calls c LEFT JOIN leads l ON l.id = c.lead_id
    WHERE c.status != 'prepared' ORDER BY c.id DESC LIMIT 8`).map(publicCall);
  const campaigns = all("SELECT * FROM campaigns WHERE status IN ('running','paused') ORDER BY id DESC LIMIT 5").map(campaignView);

  res.json({ currency: getSetting('currency'), periods, callbacks, missed: missed.map(publicCall), bestHours, attention, recent: recentCalls, campaigns, timezones: { uk: tz, mine: config.myTimezone } });
});

export default router;
