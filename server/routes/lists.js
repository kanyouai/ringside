import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import Papa from 'papaparse';
import { one, all, run, insert, update, tx, now } from '../db.js';
import { getSetting } from '../settings.js';
import { audit } from '../audit.js';
import { FIELDS, parseFile, detectMapping, buildLeads } from '../lib/importer.js';
import { normalisePhone } from '../lib/phone.js';
import { decorate, listProgress, queueLookups, recheckList } from '../leads.js';
import { interpretScreenedRows } from '../tps/index.js';
import { isDnc } from '../compliance.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// Parsed uploads waiting for the user to confirm the column mapping.
const pending = new Map();
setInterval(() => {
  for (const [id, p] of pending) if (Date.now() - p.at > 30 * 60_000) pending.delete(id);
}, 60_000).unref();

const BADGES = ['ready', 'needs_tps', 'invalid', 'dnc', 'called', 'interested', 'checking'];

function listSummary(list) {
  const leads = all('SELECT * FROM leads WHERE list_id = ?', list.id).map(decorate);
  const badges = Object.fromEntries(BADGES.map((b) => [b, 0]));
  for (const l of leads) badges[l.badge]++;
  return { ...list, lead_count: leads.length, badges, progress: listProgress(list.id) };
}

router.get('/lists', (req, res) => {
  const archived = req.query.archived === '1' ? 1 : 0;
  res.json(all('SELECT * FROM lists WHERE archived = ? ORDER BY id DESC', archived).map(listSummary));
});

router.get('/lists/:id', (req, res) => {
  const list = one('SELECT * FROM lists WHERE id = ?', req.params.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  res.json(listSummary(list));
});

router.patch('/lists/:id', (req, res) => {
  const list = one('SELECT * FROM lists WHERE id = ?', req.params.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  const patch = {};
  if (typeof req.body.name === 'string' && req.body.name.trim()) patch.name = req.body.name.trim().slice(0, 120);
  if (req.body.archived !== undefined) patch.archived = req.body.archived ? 1 : 0;
  if (req.body.paid_checks !== undefined) patch.paid_checks = req.body.paid_checks ? 1 : 0;
  update('lists', list.id, patch);
  res.json(listSummary(one('SELECT * FROM lists WHERE id = ?', list.id)));
});

router.delete('/lists/:id', (req, res) => {
  const list = one('SELECT * FROM lists WHERE id = ?', req.params.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  tx(() => {
    run("UPDATE jobs SET status = 'cancelled' WHERE status = 'queued' AND type = 'lookup' AND json_extract(payload_json, '$.leadId') IN (SELECT id FROM leads WHERE list_id = ?)", list.id);
    run('DELETE FROM leads WHERE list_id = ?', list.id);
    run('DELETE FROM lists WHERE id = ?', list.id);
  })();
  audit(req.user.id, 'list_deleted', { listId: list.id, name: list.name });
  res.json({ ok: true });
});

// Re-run number checks (e.g. after turning on paid checks).
router.post('/lists/:id/recheck', (req, res) => {
  const list = one('SELECT * FROM lists WHERE id = ?', req.params.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  recheckList(list.id);
  res.json(listProgress(list.id));
});

router.get('/lists/:id/estimate', (req, res) => {
  const n = one('SELECT COUNT(*) AS n FROM leads WHERE list_id = ? AND phone_e164 IS NOT NULL', req.params.id).n;
  const per = Number(getSetting('lookup_lti_cost')) + Number(getSetting('lookup_line_status_cost'));
  res.json({ numbers: n, perLookup: per, total: Math.round(n * per * 100) / 100, currency: getSetting('currency') });
});

// ── Import: step 1, parse + detect columns ─────────────────────────────
router.post('/import/preview', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file to upload.' });
  let parsed;
  try { parsed = parseFile(req.file.buffer, req.file.originalname); } catch (e) { return res.status(400).json({ error: e.message }); }
  const mapping = detectMapping(parsed.headers, parsed.rows);
  const uploadId = crypto.randomUUID();
  pending.set(uploadId, { ...parsed, filename: req.file.originalname, at: Date.now(), userId: req.user.id });
  const base = req.file.originalname.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
  res.json({
    uploadId, filename: req.file.originalname, headers: parsed.headers, rowCount: parsed.rows.length,
    preview: parsed.rows.slice(0, 10), mapping, fields: FIELDS,
    suggestedName: `${base} – ${new Date().toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}`,
    defaultCountry: getSetting('default_country'),
  });
});

/** Shared by check + commit: validate the mapping and build contacts without saving. */
function prepareImport(req) {
  const { uploadId, mapping, defaultCountry = 'GB' } = req.body || {};
  const p = pending.get(uploadId);
  if (!p || p.userId !== req.user.id) return { status: 410, error: 'Upload expired. Please upload the file again.' };
  if (mapping?.phone === undefined || mapping.phone === null || mapping.phone === '') {
    return { status: 400, error: 'Choose which column holds the phone number.' };
  }
  const country = String(defaultCountry || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return { status: 400, error: 'Choose the country for numbers that have no country code.' };
  const cleanMapping = {};
  for (const { key } of FIELDS) {
    const v = mapping[key];
    if (v !== undefined && v !== null && v !== '' && Number(v) >= 0 && Number(v) < p.headers.length) cleanMapping[key] = Number(v);
  }
  const existingPhones = new Set(all('SELECT phone_e164 FROM leads WHERE phone_e164 IS NOT NULL').map((r) => r.phone_e164));
  const built = buildLeads(p.headers, p.rows, cleanMapping, { defaultCountry: country, existingPhones, rowNumbers: p.rowNumbers });
  // Numbers already on the Do-not-call list are imported, but flagged so nobody is surprised.
  const dnc = built.leads.filter((l) => l.phone_e164 && isDnc(l.phone_e164)).length;
  return { p, country, ...built, stats: { ...built.stats, onDnc: dnc } };
}

// ── Import: step 2, check (nothing is saved) ───────────────────────────
router.post('/import/check', (req, res) => {
  const out = prepareImport(req);
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({
    stats: out.stats, issues: out.issues.slice(0, 200), moreIssues: Math.max(0, out.issues.length - 200),
    sample: out.leads.slice(0, 5).map((l) => ({ business: l.business, contact_name: l.contact_name, phone: l.phone_e164 || l.phone_raw, valid: Boolean(l.phone_e164) })),
  });
});

// ── Import: step 3, confirm mapping + create the list ──────────────────
router.post('/import/commit', (req, res) => {
  const { uploadId, name, paidChecks = false } = req.body || {};
  const out = prepareImport(req);
  if (out.error) return res.status(out.status).json({ error: out.error });
  const { p, leads, stats, country: defaultCountry } = out;

  let listId;
  const ids = [];
  tx(() => {
    listId = insert('lists', {
      name: String(name || p.filename).trim().slice(0, 120), default_country: String(defaultCountry).slice(0, 2).toUpperCase(),
      paid_checks: paidChecks ? 1 : 0, created_at: now(), archived: 0,
    });
    const ts = now();
    for (const l of leads) ids.push(insert('leads', { ...l, list_id: listId, created_at: ts }));
  })();
  pending.delete(uploadId);
  queueLookups(ids.filter((_, i) => leads[i].phone_e164));
  audit(req.user.id, 'list_imported', { listId, ...stats, paidChecks: Boolean(paidChecks) });
  res.json({ listId, stats });
});

// ── TPS: import a screened file back ───────────────────────────────────
router.post('/lists/:id/tps-import', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose the screened file.' });
  let parsed;
  try { parsed = parseFile(req.file.buffer, req.file.originalname); } catch (e) { return res.status(400).json({ error: e.message }); }
  const assume = req.body.assume === 'registered' ? 'registered' : 'clear';
  const checkedAt = req.body.checkedAt ? new Date(req.body.checkedAt).toISOString() : now();
  const rows = interpretScreenedRows(parsed.headers, parsed.rows, assume);
  // If the file has no header row, the first row is data too.
  if (/^[+\d\s()-]{7,}$/.test(parsed.headers[0] || '')) rows.unshift(...interpretScreenedRows(['phone'], [parsed.headers], assume));
  const scope = req.params.id === 'all' ? null : Number(req.params.id);
  let clear = 0, registered = 0, unmatched = 0;
  tx(() => {
    for (const r of rows) {
      const { e164 } = normalisePhone(r.phone, 'GB');
      if (!e164) { unmatched++; continue; }
      const result = scope
        ? run('UPDATE leads SET tps_status = ?, tps_checked_at = ? WHERE phone_e164 = ? AND list_id = ?', r.status, checkedAt, e164, scope)
        : run('UPDATE leads SET tps_status = ?, tps_checked_at = ? WHERE phone_e164 = ?', r.status, checkedAt, e164);
      if (!result.changes) unmatched++;
      else if (r.status === 'registered') registered++;
      else clear++;
    }
  })();
  audit(req.user.id, 'tps_import', { listId: scope, clear, registered, unmatched, file: req.file.originalname });
  res.json({ clear, registered, unmatched });
});

// ── Export ─────────────────────────────────────────────────────────────
router.get('/lists/:id/export.csv', (req, res) => {
  const list = one('SELECT * FROM lists WHERE id = ?', req.params.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  const rows = all(`
    SELECT l.*, (SELECT outcome FROM calls c WHERE c.lead_id = l.id AND c.outcome IS NOT NULL ORDER BY c.id DESC LIMIT 1) AS last_outcome,
           (SELECT notes FROM calls c WHERE c.lead_id = l.id AND c.notes IS NOT NULL ORDER BY c.id DESC LIMIT 1) AS last_call_notes,
           (SELECT id FROM calls c WHERE c.lead_id = l.id AND c.recording_path IS NOT NULL ORDER BY c.id DESC LIMIT 1) AS last_recording_call
    FROM leads l WHERE list_id = ? ORDER BY id`, list.id).map(decorate);
  const base = process.env.APP_URL || '';
  const csv = Papa.unparse(rows.map((l) => ({
    business: l.business, contact_name: l.contact_name, phone: l.phone_e164 || l.phone_raw, email: l.email,
    website: l.website, preview_url: l.preview_url, city: l.city, niche: l.niche, rating: l.rating, reviews: l.reviews,
    badge: l.badge, status: l.status, number_status: l.number_status, line_type: l.line_type,
    tps_status: l.tps_status, tps_checked_at: l.tps_checked_at, call_mode: l.call_mode,
    consent_ai_call: l.consent_ai_call ? 'yes' : 'no', attempts: l.attempts, next_callback_at: l.next_callback_at,
    last_outcome: l.last_outcome, notes: [l.notes, l.last_call_notes].filter(Boolean).join(' | '),
    recording_link: l.last_recording_call ? `${base}/#/calls/${l.last_recording_call}` : '',
  })));
  res.attachment(`${list.name.replace(/[^\w -]+/g, '')}.csv`).type('text/csv').send(csv);
});

export default router;
