import express from 'express';
import { all } from '../db.js';
import { config } from '../config.js';
import { periodStart, zonedParts, zonedToUtc } from '../lib/time.js';
import { decorate } from '../leads.js';

const router = express.Router();

function stats(fromIso) {
  const calls = all("SELECT * FROM calls WHERE created_at >= ? AND status != 'prepared' AND is_test = 0", fromIso);
  const out = calls.filter((c) => c.direction === 'outbound');
  const connected = out.filter((c) => c.answered_at && !String(c.answered_by || '').startsWith('machine'));
  const minutes = calls.reduce((s, c) => s + Math.ceil((c.duration_sec || 0) / 60), 0);
  return {
    dials: out.length,
    connected: connected.length,
    conversations: calls.filter((c) => (c.duration_sec || 0) >= 30).length,
    interested: calls.filter((c) => c.outcome === 'interested' || c.outcome === 'meeting_booked').length,
    meetings: calls.filter((c) => c.outcome === 'meeting_booked').length,
    ai: out.filter((c) => c.mode === 'ai').length,
    human: out.filter((c) => c.mode === 'human').length,
    inbound: calls.filter((c) => c.direction === 'inbound').length,
    minutes,
    cost: Math.round(calls.reduce((s, c) => s + (c.cost_estimate || 0), 0) * 100) / 100,
  };
}

router.get('/dashboard', (req, res) => {
  const tz = config.defaultTimezone;
  const periods = {
    today: stats(periodStart('day', tz)),
    week: stats(periodStart('week', tz)),
    month: stats(periodStart('month', tz)),
  };

  // Call-backs due by the end of today (UK), including overdue ones.
  const p = zonedParts(new Date(), tz);
  const pad = (n) => String(n).padStart(2, '0');
  const endOfToday = new Date(zonedToUtc(`${p.year}-${pad(p.month)}-${pad(p.day)}T00:00`, tz).getTime() + 86400_000).toISOString();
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

  res.json({ periods, callbacks, missed, bestHours, timezones: { uk: tz, mine: config.myTimezone } });
});

export default router;
