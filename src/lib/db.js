// قاعدة بيانات الموقع — SQLite على قرص السيرفر (data/app.db).
// طبقة العزل الوحيدة للاستعلامات: أي جدول جديد يُعرَّف هنا حصراً،
// والانتقال المستقبلي لـ Postgres يمس هذا الملف فقط.
import Database from "better-sqlite3";
import { mkdirSync } from "fs";
import { join } from "path";

const DATA_DIR = join(process.cwd(), "data");
const DB_PATH = join(DATA_DIR, "app.db");

function open() {
  mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_PATH);
  // WAL: قراءات متوازية بلا قفل + كتابات سريعة — مطلوب لـ 100+ متزامن.
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            TEXT PRIMARY KEY,
      email         TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name          TEXT NOT NULL DEFAULT '',
      role          TEXT NOT NULL DEFAULT 'user',
      email_verified INTEGER NOT NULL DEFAULT 0,
      created_at    INTEGER NOT NULL,
      last_login_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      user_agent TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      used       INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      plan            TEXT NOT NULL DEFAULT 'trial',
      status          TEXT NOT NULL DEFAULT 'active',
      videos_quota    INTEGER NOT NULL DEFAULT 0,
      videos_used     INTEGER NOT NULL DEFAULT 0,
      credits_quota   INTEGER NOT NULL DEFAULT 0,
      credits_balance INTEGER NOT NULL DEFAULT 0,
      period_start    INTEGER NOT NULL,
      period_end      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS credit_ledger (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ts         INTEGER NOT NULL,
      action     TEXT NOT NULL,
      amount     INTEGER NOT NULL,
      balance    INTEGER NOT NULL,
      project_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_user ON credit_ledger(user_id, ts);
    CREATE TABLE IF NOT EXISTS tickets (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subject    TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS ticket_messages (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      sender    TEXT NOT NULL,
      body      TEXT NOT NULL,
      ts        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tmsg_ticket ON ticket_messages(ticket_id, ts);
  `);
  // أعمدة أُضيفت بعد أول إصدار — ALTER آمن (يتجاهل الموجود).
  const userCols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!userCols.includes("banned")) {
    db.exec("ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0");
  }
}

// Singleton عبر globalThis — hot-reload في dev يعيد تحميل الموديولات،
// وبدون هذا نفتح اتصالات بلا حد.
export function getDb() {
  if (!globalThis.__appDb) globalThis.__appDb = open();
  return globalThis.__appDb;
}
