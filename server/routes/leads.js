import express from 'express';
import { one, all, run, update, tx, now } from '../db.js';
import { audit } from '../audit.js';
import { checkCall } from '../compliance.js';
import { decorate, getLead, dialerQueue } from '../leads.js';
import { addDnc, publicCall } from '../calls.js';
import { normalisePhone } from '../lib/phone.js';

const router = express.Router();

router.get('/leads', (req, res) => {
  const { listId, badge, q, mode } = req.query;
  const where = [];
  const params = [];
  if (listId) { where.push('list_id = ?'); params.push(listId); }
  if (mode === 'ai' || mode === 'human') { where.push('call_mode = ?'); params.push(mode); }
  if (q) {
    where.push('(business LIKE ? OR contact_name LIKE ? OR phone_e164 LIKE ? OR city LIKE ? OR email LIKE ?)');
    const like = `%${String(q).slice(0, 100)}%`;
    params.push(like, like, like, like, like);
  }
  let leads = all(`SELECT * FROM leads ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY priority DESC, id LIMIT 5000`, ...params).map(decorate);
  if (badge) leads = leads.filter((l) => l.badge === badge);
  res.json(leads);
});

router.get('/leads/:id', (req, res) => {
  const lead = getLead(req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const calls = all('SELECT * FROM calls WHERE lead_id = ? ORDER BY id DESC', lead.id).map(publicCall);
  const messages = all('SELECT * FROM messages WHERE lead_id = ? ORDER BY id DESC', lead.id);
  const timeline = [
    ...calls.map((c) => ({ kind: 'call', at: c.started_at || c.created_at, item: c })),
    ...messages.map((m) => ({ kind: 'sms', at: m.created_at, item: m })),
    ...(lead.consent_at ? [{ kind: 'consent', at: lead.consent_at, item: { consent: lead.consent_ai_call, note: lead.consent_note } }] : []),
    { kind: 'created', at: lead.created_at, item: {} },
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const list = one('SELECT id, name FROM lists WHERE id = ?', lead.list_id);
  res.json({ lead, list, timeline, checks: { human: checkCall(lead, 'human'), ai: checkCall(lead, 'ai') } });
});

const EDITABLE = ['business', 'contact_name', 'email', 'website', 'preview_url', 'city', 'niche', 'notes', 'priority', 'call_mode', 'rating', 'reviews'];

router.patch('/leads/:id', (req, res) => {
  const lead = one('SELECT * FROM leads WHERE id = ?', req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const patch = {};
  for (const k of EDITABLE) if (req.body[k] !== undefined) patch[k] = req.body[k] === '' ? null : req.body[k];
  if (patch.call_mode && !['human', 'ai'].includes(patch.call_mode)) return res.status(400).json({ error: 'call_mode must be human or ai' });
  if (patch.priority !== undefined) patch.priority = Number(patch.priority) || 0;
  if (req.body.phone !== undefined) {
    const list = one('SELECT default_country FROM lists WHERE id = ?', lead.list_id);
    const p = normalisePhone(req.body.phone, list?.default_country || 'GB');
    patch.phone_raw = req.body.phone;
    patch.phone_e164 = p.valid ? p.e164 : null;
    patch.number_status = p.valid ? 'valid' : 'invalid';
    patch.line_type = p.lineType;
    if (p.e164 !== lead.phone_e164) { patch.tps_status = 'unchecked'; patch.tps_checked_at = null; }
  }
  update('leads', lead.id, patch);
  res.json(getLead(lead.id));
});

router.post('/leads/:id/consent', (req, res) => {
  const lead = one('SELECT * FROM leads WHERE id = ?', req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  const consent = Boolean(req.body.consent);
  const note = String(req.body.note || '').slice(0, 500);
  if (consent && !note) return res.status(400).json({ error: 'Say how they consented (e.g. "replied to SMS asking for a call").' });
  update('leads', lead.id, {
    consent_ai_call: consent ? 1 : 0, consent_note: note || null, consent_at: now(), consent_by: req.user.id,
    ...(consent ? {} : { call_mode: 'human' }),
  });
  audit(req.user.id, consent ? 'ai_consent_given' : 'ai_consent_removed', { leadId: lead.id, note });
  res.json(getLead(lead.id));
});

router.post('/leads/:id/dnc', (req, res) => {
  const lead = one('SELECT * FROM leads WHERE id = ?', req.params.id);
  if (!lead?.phone_e164) return res.status(404).json({ error: 'Lead has no valid number' });
  addDnc(lead.phone_e164, req.body.reason || 'Marked from lead page', req.user.email);
  audit(req.user.id, 'dnc_added', { leadId: lead.id, phone: lead.phone_e164 });
  res.json(getLead(lead.id));
});

router.get('/leads/:id/check', (req, res) => {
  const lead = one('SELECT * FROM leads WHERE id = ?', req.params.id);
  if (!lead) return res.status(404).json({ error: 'Lead not found' });
  res.json(checkCall(lead, req.query.mode === 'ai' ? 'ai' : 'human'));
});

// Bulk actions on selected leads, or every lead in a list.
router.post('/leads/bulk', (req, res) => {
  const { ids, listId, action, value } = req.body || {};
  let targetIds = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
  if (!targetIds.length && listId) targetIds = all('SELECT id FROM leads WHERE list_id = ?', listId).map((r) => r.id);
  if (!targetIds.length) return res.status(400).json({ error: 'No leads selected.' });
  const marks = targetIds.map(() => '?').join(',');
  let changed = 0;
  let skippedNoConsent = 0;

  tx(() => {
    switch (action) {
      case 'mode_human':
        changed = run(`UPDATE leads SET call_mode = 'human' WHERE id IN (${marks})`, ...targetIds).changes;
        break;
      case 'mode_ai':
        // Allowed without consent (the campaign won't call them), but tell the user.
        changed = run(`UPDATE leads SET call_mode = 'ai' WHERE id IN (${marks})`, ...targetIds).changes;
        skippedNoConsent = one(`SELECT COUNT(*) AS n FROM leads WHERE id IN (${marks}) AND consent_ai_call = 0`, ...targetIds).n;
        break;
      case 'tps_clear':
      case 'tps_registered': {
        const at = value ? new Date(value).toISOString() : now();
        changed = run(`UPDATE leads SET tps_status = ?, tps_checked_at = ? WHERE id IN (${marks})`,
          action === 'tps_clear' ? 'clear' : 'registered', at, ...targetIds).changes;
        audit(req.user.id, 'tps_manual_mark', { status: action, checkedAt: at, count: changed });
        break;
      }
      case 'priority':
        changed = run(`UPDATE leads SET priority = ? WHERE id IN (${marks})`, Number(value) || 0, ...targetIds).changes;
        break;
      case 'reset_status':
        changed = run(`UPDATE leads SET status = 'new', next_callback_at = NULL WHERE id IN (${marks}) AND status != 'dnc'`, ...targetIds).changes;
        break;
      case 'dnc':
        for (const l of all(`SELECT phone_e164 FROM leads WHERE id IN (${marks}) AND phone_e164 IS NOT NULL`, ...targetIds)) {
          addDnc(l.phone_e164, 'Bulk marked', req.user.email);
          changed++;
        }
        audit(req.user.id, 'dnc_bulk', { count: changed });
        break;
      case 'delete':
        changed = run(`DELETE FROM leads WHERE id IN (${marks})`, ...targetIds).changes;
        audit(req.user.id, 'leads_deleted', { count: changed });
        break;
      default:
        throw Object.assign(new Error('Unknown action'), { status: 400 });
    }
  })();
  res.json({ changed, skippedNoConsent });
});

router.get('/queue', (req, res) => {
  if (!req.query.listId) return res.status(400).json({ error: 'listId is required' });
  res.json(dialerQueue(req.query.listId, req.query.filter));
});

export default router;
