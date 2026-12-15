import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { startServer, client, importCsv, wait } from './helpers.js';
import { parseFile, detectMapping, buildLeads } from '../server/lib/importer.js';
import { normalisePhone } from '../server/lib/phone.js';
import { tick } from '../server/jobs.js';

const srv = await startServer();
after(() => srv.close());

const MESSY_CSV = `﻿Exported from Maps scraper,,,,
Company Name , Tel. ,E-mail Address,Town/City,Main Category,Total Score,User Ratings Total,random col
Northern Quarter Plumbing,0161 496 0123,dave@nq.example,Manchester,Plumber,4.8,57,x
Didsbury Roofs,(0161) 496-0789,,Manchester,Roofer,4.9,112,y
Leeds Locksmith,1134960321,,Leeds,Locksmith,4.7,88,
Dup of NQ,+44 161 496 0123,,Manchester,Plumber,4.1,3,
Broken number,12345,,Leeds,Cleaner,,,
`;

test('E.164 normalisation handles UK formats and Excel-stripped zeros', () => {
  assert.equal(normalisePhone('0161 496 0123').e164, '+441614960123');
  assert.equal(normalisePhone('07700 900123').valid, false); // Ofcom fictional mobile range
  assert.equal(normalisePhone('1134960321').e164, '+441134960321');
  assert.equal(normalisePhone('7400123456').e164, '+447400123456');
  assert.equal(normalisePhone('0044 161 496 0789').e164, '+441614960789');
  assert.equal(normalisePhone('(0161) 496-0789').lineType, 'landline');
  assert.equal(normalisePhone('07400 123456').lineType, 'mobile');
  assert.equal(normalisePhone('0412 345 678', 'AU').e164, '+61412345678');
  assert.equal(normalisePhone('12345').valid, false);
});

test('messy CSV: header row found, columns auto-detected', () => {
  const { headers, rows } = parseFile(Buffer.from(MESSY_CSV), 'x.csv');
  assert.equal(headers[0].trim(), 'Company Name');
  assert.equal(rows.length, 5);
  const m = detectMapping(headers, rows);
  assert.equal(m.business, 0);
  assert.equal(m.phone, 1);
  assert.equal(m.email, 2);
  assert.equal(m.city, 3);
  assert.equal(m.niche, 4);
  assert.equal(m.rating, 5);
  assert.equal(m.reviews, 6);
});

test('dedupe within file and against existing numbers; invalid kept as invalid', () => {
  const { headers, rows } = parseFile(Buffer.from(MESSY_CSV), 'x.csv');
  const m = detectMapping(headers, rows);
  const { leads, stats } = buildLeads(headers, rows, m, { existingPhones: new Set(['+441614960789']) });
  assert.equal(stats.dupInFile, 1);
  assert.equal(stats.dupExisting, 1);
  assert.equal(stats.invalid, 1);
  assert.equal(leads.length, 3);
  assert.equal(leads.find((l) => l.business === 'Broken number').number_status, 'invalid');
  assert.deepEqual(JSON.parse(leads[0].extra_json), { 'random col': 'x' });
});

test('XLSX upload parses with numbers stored as numbers', () => {
  const ws = XLSX.utils.aoa_to_sheet([
    ['Business', 'Mobile', 'Website'],
    ['Salford Spark', 1614960456, 'salfordspark.example'],
    ['Camden Clean', '020 7946 0654', ''],
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Leads');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const { headers, rows } = parseFile(buf, 'leads.xlsx');
  const m = detectMapping(headers, rows);
  assert.equal(m.phone, 1);
  assert.equal(m.website, 2);
  const { leads } = buildLeads(headers, rows, m);
  assert.equal(leads[0].phone_e164, '+441614960456');
  assert.equal(leads[0].website, 'https://salfordspark.example');
  assert.equal(leads[1].phone_e164, '+442079460654');
});

test('API import → lookups → duplicate across lists skipped', async () => {
  const c = client(srv.base);
  assert.equal((await c.login()).status, 200);
  const first = await importCsv(c, MESSY_CSV, { name: 'Manchester – Nov' });
  assert.equal(first.status, 200);
  assert.equal(first.commit.stats.imported, 4);
  assert.equal(first.commit.stats.duplicates, 1);

  for (let i = 0; i < 10; i++) { tick(); await wait(30); }
  const leads = (await c.get(`/api/leads?listId=${first.commit.listId}`)).json;
  assert.equal(leads.filter((l) => l.number_status === 'valid').length, 3);
  assert.equal(leads.find((l) => l.business === 'Broken number').badge, 'invalid');
  // UK numbers need a TPS check before they become Ready.
  assert.ok(leads.filter((l) => l.number_status === 'valid').every((l) => l.badge === 'needs_tps'));

  const second = await importCsv(c, MESSY_CSV, { name: 'Again' });
  assert.equal(second.commit.stats.imported, 1); // only the invalid row (no number to dedupe on)
  assert.equal(second.commit.stats.dupExisting, 4);
});

test('rejects unsupported files and requires a phone column', async () => {
  const c = client(srv.base);
  await c.login();
  const form = new FormData();
  form.append('file', new Blob(['hello']), 'notes.pdf');
  assert.equal((await c.post('/api/import/preview', undefined, { form })).status, 400);
  const r = await importCsv(c, 'Name,City\nA,B\n', { mapping: { business: 0 } }).catch((e) => e);
  assert.equal(r.status, 400);
});

test('check step: row-level problems, explicit country, DNC flag, and nothing saved until commit', async () => {
  const c = client(srv.base);
  await c.login();
  const csv = 'Business,Phone\nGood Ltd,0113 496 0301\nDup Ltd,0113 496 0301\nBad Ltd,12345\nUS Co,202 555 0101\n,\nForeign,+1 202 555 0102\n';
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'check.csv');
  const prev = await c.post('/api/import/preview', undefined, { form });
  assert.equal(prev.status, 200, prev.text);
  const leadsBefore = (await c.get('/api/leads')).json.length;

  const noCountry = await c.post('/api/import/check', { uploadId: prev.json.uploadId, mapping: prev.json.mapping, defaultCountry: '' });
  assert.equal(noCountry.status, 400, 'a country must be chosen for numbers without a country code');

  const gb = await c.post('/api/import/check', { uploadId: prev.json.uploadId, mapping: prev.json.mapping, defaultCountry: 'GB' });
  assert.equal(gb.status, 200, gb.text);
  const byRow = Object.fromEntries(gb.json.issues.map((i) => [i.row, i]));
  assert.equal(byRow[3].type, 'duplicate');
  assert.match(byRow[3].message, /row 2/);
  assert.equal(byRow[4].type, 'invalid');
  assert.match(byRow[5].message, /not a valid GB number.*country code/);
  assert.equal(byRow[6], undefined, 'blank lines are ignored, and row numbers still match the file');
  assert.equal(byRow[7], undefined, 'a number with its own country code is fine');
  assert.equal((await c.get('/api/leads')).json.length, leadsBefore, 'checking saves nothing');

  const us = await c.post('/api/import/check', { uploadId: prev.json.uploadId, mapping: prev.json.mapping, defaultCountry: 'US' });
  assert.equal(us.json.issues.find((i) => i.row === 5), undefined, 'with US chosen, the US number is valid');

  const commit = await c.post('/api/import/commit', { uploadId: prev.json.uploadId, mapping: prev.json.mapping, defaultCountry: 'GB', name: 'Checked' });
  assert.equal(commit.status, 200, commit.text);
  assert.equal(commit.json.stats.dupInFile, 1);
});
