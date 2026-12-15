// Parse CSV / XLSX / XLS uploads and auto-detect which column is which.
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { normalisePhone } from './phone.js';

export const FIELDS = [
  { key: 'business', label: 'Business name' },
  { key: 'contact_name', label: 'Contact name' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'website', label: 'Website' },
  { key: 'preview_url', label: 'Preview site' },
  { key: 'city', label: 'City' },
  { key: 'niche', label: 'Trade / niche' },
  { key: 'rating', label: 'Google rating' },
  { key: 'reviews', label: 'Reviews' },
  { key: 'notes', label: 'Notes' },
];

const SYNONYMS = {
  business: ['business', 'businessname', 'company', 'companyname', 'organisation', 'organization', 'tradingname', 'placename', 'title', 'name', 'shop', 'firm'],
  contact_name: ['contact', 'contactname', 'owner', 'ownername', 'firstname', 'fullname', 'person', 'decisionmaker', 'contactperson', 'manager'],
  phone: ['phone', 'phonenumber', 'telephone', 'tel', 'mobile', 'mobilenumber', 'number', 'contactnumber', 'phone1', 'cell', 'internationalphone', 'phoneno'],
  email: ['email', 'emailaddress', 'mail', 'email1'],
  website: ['website', 'url', 'site', 'web', 'domain', 'websiteurl', 'homepage'],
  preview_url: ['preview', 'previewurl', 'previewsite', 'previewlink', 'demo', 'demourl', 'mockup', 'newsite'],
  city: ['city', 'town', 'location', 'area', 'locality', 'region', 'county'],
  niche: ['niche', 'trade', 'category', 'industry', 'sector', 'type', 'keyword', 'service', 'maincategory'],
  rating: ['rating', 'stars', 'googlerating', 'avgrating', 'averagerating', 'score', 'totalscore'],
  reviews: ['reviews', 'reviewcount', 'numreviews', 'totalreviews', 'reviewscount', 'userratingstotal', 'noofreviews', 'reviewstotal'],
  notes: ['notes', 'note', 'comments', 'comment', 'description', 'remarks'],
};

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Parse a file buffer into { headers, rows } where rows are arrays of strings. */
export function parseFile(buffer, filename) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  let table;
  if (ext === 'csv' || ext === 'txt') {
    const text = buffer.toString('utf8').replace(/^﻿/, '');
    table = Papa.parse(text, { skipEmptyLines: false }).data; // blank lines are dropped below, keeping line numbers
  } else if (ext === 'xlsx' || ext === 'xls') {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    table = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
  } else {
    throw new Error('Unsupported file type. Upload a .csv, .xlsx or .xls file.');
  }
  // Keep each row's line number in the file, so problems can point at the right row.
  const numbered = table.map((r, i) => ({ cells: r.map((c) => String(c ?? '').trim()), line: i + 1 })).filter((r) => r.cells.some(Boolean));
  if (!numbered.length) throw new Error('The file is empty.');

  // Header = first row that has at least two non-empty cells.
  let headerIdx = numbered.findIndex((r) => r.cells.filter(Boolean).length >= 2);
  if (headerIdx < 0) headerIdx = 0;
  const headerRow = numbered[headerIdx].cells;
  const width = Math.max(...numbered.map((r) => r.cells.length));
  const headers = Array.from({ length: width }, (_, i) => headerRow[i] || `Column ${i + 1}`);
  const body = numbered.slice(headerIdx + 1);
  const rows = body.map((r) => headers.map((_, i) => r.cells[i] ?? ''));
  return { headers, rows, rowNumbers: body.map((r) => r.line) };
}

/** Score how well a header (and its sample values) matches each field. */
function scoreColumn(header, values, field) {
  const h = norm(header);
  let score = 0;
  for (const syn of SYNONYMS[field]) {
    if (h === syn) score = Math.max(score, 10);
    else if (syn.length > 3 && h.includes(syn)) score = Math.max(score, 6);
  }
  const sample = values.filter(Boolean).slice(0, 25);
  if (sample.length) {
    const ratio = (fn) => sample.filter(fn).length / sample.length;
    if (field === 'phone') score += 6 * ratio((v) => /^[+\d][\d\s().-]{6,}$/.test(v) && v.replace(/\D/g, '').length >= 9);
    if (field === 'email') score += 6 * ratio((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v));
    if (field === 'website' || field === 'preview_url') score += 3 * ratio((v) => /^(https?:\/\/|www\.)|\.(co\.uk|com|uk|net|org|io)(\/|$)/i.test(v));
    if (field === 'rating') score += 2 * ratio((v) => /^[0-5](\.\d)?$/.test(v));
    if (field === 'reviews') score += 1 * ratio((v) => /^\d{1,5}$/.test(v));
  }
  return score;
}

/** Returns { field: columnIndex } using the best non-conflicting matches. */
export function detectMapping(headers, rows) {
  const candidates = [];
  headers.forEach((header, col) => {
    const values = rows.map((r) => r[col]);
    for (const { key } of FIELDS) {
      const s = scoreColumn(header, values, key);
      if (s >= 5) candidates.push({ field: key, col, s });
    }
  });
  candidates.sort((a, b) => b.s - a.s);
  const mapping = {};
  const usedCols = new Set();
  for (const c of candidates) {
    if (mapping[c.field] !== undefined || usedCols.has(c.col)) continue;
    mapping[c.field] = c.col;
    usedCols.add(c.col);
  }
  return mapping;
}

const toNumber = (v) => {
  const n = parseFloat(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/**
 * Turn raw rows into lead objects. Removes duplicates within the file and
 * against `existingPhones` (a Set of E.164 numbers already in the database).
 */
export function buildLeads(headers, rows, mapping, { defaultCountry = 'GB', existingPhones = new Set(), rowNumbers = null } = {}) {
  const get = (row, field) => (mapping[field] !== undefined && mapping[field] !== null && mapping[field] !== '' ? row[mapping[field]] ?? '' : '');
  const mappedCols = new Set(Object.values(mapping).map(Number));
  const seen = new Map(); // e164 -> first row number
  const leads = [];
  const issues = []; // { row, type: 'invalid'|'duplicate'|'empty', message } — row is the spreadsheet row number
  let dupInFile = 0, dupExisting = 0, invalid = 0, empty = 0;

  rows.forEach((row, i) => {
    const rowNo = rowNumbers?.[i] ?? i + 2; // the row number as shown in a spreadsheet
    const phoneRaw = get(row, 'phone');
    const business = get(row, 'business');
    if (!phoneRaw && !business) { empty++; issues.push({ row: rowNo, type: 'empty', message: 'No phone number or business name: skipped.' }); return; }
    const phone = normalisePhone(phoneRaw, defaultCountry);
    if (phone.e164 && phone.valid) {
      if (seen.has(phone.e164)) { dupInFile++; issues.push({ row: rowNo, type: 'duplicate', message: `Same number as row ${seen.get(phone.e164)}: skipped.` }); return; }
      if (existingPhones.has(phone.e164)) { dupExisting++; issues.push({ row: rowNo, type: 'duplicate', message: 'This number is already in another list: skipped.' }); return; }
      seen.set(phone.e164, rowNo);
    } else {
      invalid++;
      const hasCountry = /^\s*(\+|00)/.test(phoneRaw);
      issues.push({
        row: rowNo, type: 'invalid',
        message: !phoneRaw ? 'No phone number: imported, but cannot be called.'
          : hasCountry ? `"${String(phoneRaw).slice(0, 30)}" is not a valid phone number: imported, but cannot be called.`
            : `"${String(phoneRaw).slice(0, 30)}" is not a valid ${defaultCountry} number. If it belongs to another country, add its country code (e.g. +1…). Imported, but cannot be called.`,
      });
    }
    const extra = {};
    headers.forEach((h, i) => { if (!mappedCols.has(i) && row[i]) extra[h] = row[i]; });
    let website = get(row, 'website');
    if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
    let preview = get(row, 'preview_url');
    if (preview && !/^https?:\/\//i.test(preview)) preview = `https://${preview}`;
    const reviews = toNumber(get(row, 'reviews'));
    leads.push({
      business: business || null,
      contact_name: get(row, 'contact_name') || null,
      phone_raw: phoneRaw || null,
      phone_e164: phone.e164 && phone.valid ? phone.e164 : null,
      email: get(row, 'email') || null,
      website: website || null,
      preview_url: preview || null,
      city: get(row, 'city') || null,
      niche: get(row, 'niche') || null,
      rating: toNumber(get(row, 'rating')),
      reviews: reviews === null ? null : Math.round(reviews),
      notes: get(row, 'notes') || null,
      extra_json: Object.keys(extra).length ? JSON.stringify(extra) : null,
      number_status: phone.e164 && phone.valid ? 'pending' : 'invalid',
      line_type: phone.lineType,
    });
  });
  return { leads, issues, stats: { total: rows.length, imported: leads.length, dupInFile, dupExisting, duplicates: dupInFile + dupExisting, invalid, empty } };
}
