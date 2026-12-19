// 江岸集事 · SQLite 存储（Node 22 内置 node:sqlite，零外部依赖）
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { nowCN } from './util.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT DEFAULT '',
  activity_type TEXT DEFAULT '',
  date TEXT DEFAULT '',
  start_time TEXT DEFAULT '',
  end_time TEXT DEFAULT '',
  venue TEXT DEFAULT '',
  address TEXT DEFAULT '',
  capacity INTEGER DEFAULT 30,
  budget_total REAL DEFAULT 0,
  audience TEXT DEFAULT '',
  organizer TEXT DEFAULT '',
  host TEXT DEFAULT '',
  contact TEXT DEFAULT '',
  fee TEXT DEFAULT '免费参加',
  status TEXT DEFAULT 'draft',
  plan_json TEXT DEFAULT '',
  copy_json TEXT DEFAULT '',
  wrap_json TEXT DEFAULT '',
  sim_now TEXT DEFAULT '',
  published_at TEXT DEFAULT '',
  purged_at TEXT DEFAULT '',
  created_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS budget_items (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  category TEXT DEFAULT '',
  item TEXT DEFAULT '',
  spec TEXT DEFAULT '',
  qty REAL DEFAULT 0,
  unit TEXT DEFAULT '项',
  unit_price REAL DEFAULT 0,
  note TEXT DEFAULT '',
  sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS registrations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  name TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  people INTEGER DEFAULT 1,
  channel TEXT DEFAULT '公众号',
  note TEXT DEFAULT '',
  consent INTEGER DEFAULT 0,
  consent_at TEXT DEFAULT '',
  ticket TEXT DEFAULT '',
  status TEXT DEFAULT 'confirmed',
  created_at TEXT DEFAULT '',
  checked_in_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  rule TEXT DEFAULT '',
  label TEXT DEFAULT '',
  due_at TEXT DEFAULT '',
  status TEXT DEFAULT 'scheduled',
  sent_at TEXT DEFAULT '',
  sent_count INTEGER DEFAULT 0,
  body TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  reminder_id TEXT DEFAULT '',
  rule TEXT DEFAULT '',
  to_name TEXT DEFAULT '',
  to_phone_mask TEXT DEFAULT '',
  channel TEXT DEFAULT '本地模拟短信',
  body TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  event_id TEXT DEFAULT '',
  action TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_reg_event ON registrations(event_id);
CREATE INDEX IF NOT EXISTS idx_rem_event ON reminders(event_id);
CREATE INDEX IF NOT EXISTS idx_out_event ON outbox(event_id);
CREATE INDEX IF NOT EXISTS idx_bud_event ON budget_items(event_id);
`;

export function openDb(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function getEvent(db, id) {
  return db.prepare('SELECT * FROM events WHERE id = ?').get(id) || null;
}

export function getEventBySlug(db, slug) {
  return db.prepare('SELECT * FROM events WHERE slug = ?').get(slug) || null;
}

export function listEvents(db) {
  return db.prepare('SELECT * FROM events ORDER BY created_at DESC').all();
}

export function audit(db, eventId, action, detail, at) {
  db.prepare('INSERT INTO audit (id, event_id, action, detail, created_at) VALUES (?,?,?,?,?)')
    .run(`aud_${Math.random().toString(16).slice(2, 10)}${Date.now().toString(16)}`, eventId, action, detail, at || nowCN());
}

const EVENT_COLUMNS = [
  'slug', 'title', 'subtitle', 'activity_type', 'date', 'start_time', 'end_time', 'venue', 'address',
  'capacity', 'budget_total', 'audience', 'organizer', 'host', 'contact', 'fee', 'status',
  'plan_json', 'copy_json', 'wrap_json', 'sim_now', 'published_at', 'purged_at', 'updated_at',
];

export function updateEvent(db, id, patch) {
  const keys = Object.keys(patch).filter((k) => EVENT_COLUMNS.includes(k));
  if (!keys.length) return;
  const sql = `UPDATE events SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
  db.prepare(sql).run(...keys.map((k) => patch[k]), id);
}

export function parseJson(s, fallback) {
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}