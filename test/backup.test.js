// Backup, restore and upgrade, against disposable database files (never data/dialer.db).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import './helpers.js';
import { openDb, SCHEMA_VERSION } from '../server/db.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanyou-backup-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('an online backup restores to an identical, usable database', async () => {
  const live = openDb(path.join(dir, 'live.db'));
  live.prepare("INSERT INTO lists (name, created_at) VALUES ('Backup list', '2026-01-01T00:00:00Z')").run();
  const listId = live.prepare('SELECT id FROM lists').get().id;
  for (let i = 0; i < 50; i++) {
    live.prepare("INSERT INTO leads (list_id, business, phone_e164, created_at) VALUES (?, ?, ?, '2026-01-01T00:00:00Z')").run(listId, `Biz ${i}`, `+44113496${String(i).padStart(4, '0')}`);
  }
  live.prepare("INSERT INTO calls (lead_id, mode, status, transcript, outcome, outcome_source, created_at) VALUES (1, 'ai', 'completed', 'Agent: hi', 'interested', 'ai', '2026-01-01T00:00:00Z')").run();

  // Same call the backup script makes (server/backup.js), while the database is open.
  const backupFile = path.join(dir, 'dialer-latest.db');
  await live.backup(backupFile);
  live.prepare("INSERT INTO leads (list_id, business, created_at) VALUES (?, 'after backup', '2026-01-02T00:00:00Z')").run(listId);
  live.close();

  // Restore = copy the backup over dialer.db while the app is stopped, then start it.
  const restoredFile = path.join(dir, 'restored.db');
  fs.copyFileSync(backupFile, restoredFile);
  const restored = openDb(restoredFile);
  assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 50, 'rows written after the backup are not in it');
  assert.equal(restored.prepare('SELECT outcome_source FROM calls').get().outcome_source, 'ai');
  assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal(restored.pragma('user_version', { simple: true }), SCHEMA_VERSION);
  restored.close();
});

test('upgrading a database from before the migrations keeps all data and adds the new columns', () => {
  const file = path.join(dir, 'old.db');
  const old = new Database(file);
  // The calls table as it was in the first release (no lifecycle/provenance columns).
  old.exec(`CREATE TABLE calls (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER, campaign_id INTEGER, mode TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT 'outbound', twilio_call_sid TEXT, child_call_sid TEXT, ai_agent_session_id TEXT, from_number TEXT,
    to_number TEXT, status TEXT NOT NULL DEFAULT 'queued', answered_by TEXT, started_at TEXT, answered_at TEXT, ended_at TEXT,
    duration_sec INTEGER, outcome TEXT, notes TEXT, recording_sid TEXT, recording_path TEXT, recording_url_remote TEXT,
    recording_duration_sec INTEGER, transcript TEXT, summary TEXT, ai_analysis_json TEXT, cost_estimate REAL,
    is_test INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL)`);
  old.prepare("INSERT INTO calls (mode, status, outcome, created_at) VALUES ('human', 'completed', 'interested', '2025-06-01T00:00:00Z')").run();
  old.close();

  const db = openDb(file);
  const cols = db.prepare('PRAGMA table_info(calls)').all().map((c) => c.name);
  for (const c of ['finalized_at', 'outcome_source', 'error', 'agent_snapshot_json', 'result_at', 'sms_count']) assert.ok(cols.includes(c), c);
  assert.equal(db.prepare('SELECT outcome FROM calls').get().outcome, 'interested');
  assert.equal(db.pragma('user_version', { simple: true }), SCHEMA_VERSION);
  db.close();
  // Opening again is a no-op.
  openDb(file).close();
});
