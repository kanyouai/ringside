// SQLite access. All SQL is parameterised. Timestamps are ISO-8601 UTC strings
// and booleans are 0/1 integers, so the schema ports to Postgres with few changes.
import Database from 'better-sqlite3';
import { config } from './config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'caller',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  default_country TEXT NOT NULL DEFAULT 'GB',
  paid_checks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  business TEXT, contact_name TEXT,
  phone_e164 TEXT, phone_raw TEXT,
  email TEXT, website TEXT, preview_url TEXT,
  city TEXT, niche TEXT,
  rating REAL, reviews INTEGER,
  notes TEXT,
  extra_json TEXT,
  number_status TEXT NOT NULL DEFAULT 'pending',
  line_type TEXT,
  lookup_json TEXT,
  tps_status TEXT NOT NULL DEFAULT 'unchecked',
  tps_checked_at TEXT,
  call_mode TEXT NOT NULL DEFAULT 'human',
  consent_ai_call INTEGER NOT NULL DEFAULT 0,
  consent_note TEXT, consent_at TEXT, consent_by INTEGER,
  priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new',
  next_callback_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_called_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leads_list ON leads(list_id);
CREATE INDEX IF NOT EXISTS idx_leads_phone ON leads(phone_e164);
CREATE INDEX IF NOT EXISTS idx_leads_callback ON leads(next_callback_at);

CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  campaign_id INTEGER,
  mode TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'outbound',
  twilio_call_sid TEXT,
  child_call_sid TEXT,
  ai_agent_session_id TEXT,
  from_number TEXT, to_number TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  answered_by TEXT,
  started_at TEXT, answered_at TEXT, ended_at TEXT,
  duration_sec INTEGER,
  outcome TEXT,
  notes TEXT,
  recording_sid TEXT,
  recording_path TEXT,
  recording_url_remote TEXT,
  recording_duration_sec INTEGER,
  transcript TEXT,
  summary TEXT,
  ai_analysis_json TEXT,
  cost_estimate REAL,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calls_lead ON calls(lead_id);
CREATE INDEX IF NOT EXISTS idx_calls_sid ON calls(twilio_call_sid);
CREATE INDEX IF NOT EXISTS idx_calls_created ON calls(created_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  call_id INTEGER,
  direction TEXT NOT NULL DEFAULT 'outbound',
  to_number TEXT, from_number TEXT,
  body TEXT,
  twilio_sid TEXT,
  status TEXT,
  sent_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dnc (
  phone_e164 TEXT PRIMARY KEY,
  reason TEXT,
  added_at TEXT NOT NULL,
  added_by TEXT
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  list_id INTEGER,
  status TEXT NOT NULL DEFAULT 'running',
  settings_json TEXT NOT NULL,
  pause_reason TEXT,
  last_call_at TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  run_after TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_pick ON jobs(status, type, run_after);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  details_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS secrets (
  key TEXT PRIMARY KEY,
  value_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

// Numbered, additive migrations. PRAGMA user_version records the last one applied,
// so upgrading is just starting the new version against the old database.
const MIGRATIONS = [
  // 1: call lifecycle, outcome provenance and per-call agent snapshot
  (d) => {
    addColumn(d, 'calls', 'finalized_at TEXT');
    addColumn(d, 'calls', 'outcome_source TEXT'); // human | ai | system
    addColumn(d, 'calls', 'error TEXT');
    addColumn(d, 'calls', 'agent_snapshot_json TEXT');
    addColumn(d, 'calls', 'result_at TEXT');
    addColumn(d, 'calls', 'sms_count INTEGER NOT NULL DEFAULT 0');
    d.exec(`CREATE TABLE IF NOT EXISTS agent_nonces (sig TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`);
    d.exec('CREATE INDEX IF NOT EXISTS idx_calls_campaign ON calls(campaign_id, status)');
  },
  // 2: extensions are managed separately from the general settings API.
  (d) => d.exec(`
    CREATE TABLE skills (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE COLLATE NOCASE NOT NULL,
      instructions TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE mcp_servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT UNIQUE NOT NULL,
      token_enc TEXT, tools TEXT NOT NULL, approved TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE mcp_access (id INTEGER PRIMARY KEY CHECK(id = 1), digest TEXT NOT NULL);
    ALTER TABLE calls ADD COLUMN mcp_count INTEGER NOT NULL DEFAULT 0;
  `),
];

function addColumn(d, table, def) {
  const name = def.split(' ')[0];
  if (!d.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) {
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
  }
}

export function openDb(file = config.dbPath) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  const version = db.pragma('user_version', { simple: true });
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => { MIGRATIONS[i](db); db.pragma(`user_version = ${i + 1}`); })();
  }
  return db;
}

export const SCHEMA_VERSION = MIGRATIONS.length;

export let db = openDb(process.env.NODE_ENV === 'test' || config.localDemo ? ':memory:' : config.dbPath);

export const now = () => new Date().toISOString();

export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);
export const tx = (fn) => db.transaction(fn);

// Insert a row from a plain object. Column names come from code, never user input.
export function insert(table, obj) {
  const keys = Object.keys(obj);
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  return db.prepare(sql).run(...keys.map((k) => obj[k])).lastInsertRowid;
}

export function update(table, id, obj, idCol = 'id') {
  const keys = Object.keys(obj);
  if (!keys.length) return;
  const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idCol} = ?`;
  db.prepare(sql).run(...keys.map((k) => obj[k]), id);
}
