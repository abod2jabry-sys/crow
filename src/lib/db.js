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

  migrateV1Constraints(db);
}

// ───────────────────────────────────────────────────────────────────────────
// هجرة ١: قيود سلامة على مستوى القاعدة (CHECK + COLLATE NOCASE للإيميل).
//
// القاعدة: الصحة تسكن في القاعدة لا في التطبيق — أي كاتب مستقبلي (سكربت
// إدارة، هجرة يدوية، خدمة جديدة) لا يستطيع إدخال حالة غير قانونية:
//   role/plan/status/sender  → قيمة من مجموعة معروفة فقط
//   الأرصدة والحصص          → لا تنزل تحت الصفر أبداً
//   الإيميل                  → فريد بلا حساسية لحالة الأحرف (COLLATE NOCASE)
//                              فـ Ali@x.com و ali@x.com حساب واحد على مستوى
//                              القاعدة، لا اعتماداً على التطبيع بالتطبيق.
//
// SQLite لا يدعم ADD CONSTRAINT، فالأسلوب الرسمي: إعادة بناء الجدول داخل
// معاملة (إنشاء جديد → نسخ → DROP → RENAME → إعادة الفهارس) مع إطفاء
// foreign_keys أثناءها وفحص foreign_key_check قبل الإتمام.
// يُنفَّذ مرة واحدة ويُختم بـ user_version = 1.
function migrateV1Constraints(db) {
  if (db.pragma("user_version", { simple: true }) >= 1) return;

  // البيانات القائمة قد تخالف القيود الجديدة (بيانات ما قبل الهجرة) —
  // نطبّعها أولاً وإلا فشل النسخ وأُلغيت الهجرة كلها.
  db.exec(`
    UPDATE users SET role = 'user' WHERE role NOT IN ('user','admin');
    UPDATE users SET banned = 0 WHERE banned NOT IN (0,1);
    UPDATE users SET email_verified = 0 WHERE email_verified NOT IN (0,1);
    UPDATE subscriptions SET status = 'expired' WHERE status NOT IN ('active','expired','canceled');
    UPDATE subscriptions SET plan = 'none' WHERE plan NOT IN ('trial','basic','pro','none');
    UPDATE subscriptions SET credits_balance = 0 WHERE credits_balance < 0;
    UPDATE subscriptions SET videos_used = 0 WHERE videos_used < 0;
    UPDATE subscriptions SET credits_quota = 0 WHERE credits_quota < 0;
    UPDATE subscriptions SET videos_quota = 0 WHERE videos_quota < 0;
    UPDATE tickets SET status = 'open' WHERE status NOT IN ('open','closed');
    UPDATE ticket_messages SET sender = 'user' WHERE sender NOT IN ('user','admin');
    UPDATE credit_ledger SET balance = 0 WHERE balance < 0;
    UPDATE password_resets SET used = 0 WHERE used NOT IN (0,1);
  `);

  // إيميلات مكرّرة بلا حساسية حالة أحرف تمنع UNIQUE ... COLLATE NOCASE.
  // نُبقي الأقدم (الحساب الأصلي) ونُميّز الأحدث بلاحقة حتى لا يفشل النسخ
  // ولا يُفقد صف — والمالك يقرّر الدمج لاحقاً.
  const dups = db
    .prepare(
      `SELECT lower(email) AS e FROM users GROUP BY lower(email) HAVING COUNT(*) > 1`
    )
    .all();
  for (const { e } of dups) {
    const rows = db
      .prepare("SELECT id, email FROM users WHERE lower(email) = ? ORDER BY created_at ASC")
      .all(e);
    rows.slice(1).forEach((r, i) => {
      db.prepare("UPDATE users SET email = ? WHERE id = ?").run(`dup${i + 1}+${r.email}`, r.id);
    });
  }

  db.pragma("foreign_keys = OFF"); // لا يجوز تغييرها داخل معاملة
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE users_v1 (
          id            TEXT PRIMARY KEY,
          email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          name          TEXT NOT NULL DEFAULT '',
          role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
          email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0,1)),
          created_at    INTEGER NOT NULL,
          last_login_at INTEGER,
          banned        INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0,1))
        );
        INSERT INTO users_v1 (id, email, password_hash, name, role, email_verified, created_at, last_login_at, banned)
          SELECT id, email, password_hash, name, role, email_verified, created_at, last_login_at, banned FROM users;
        DROP TABLE users;
        ALTER TABLE users_v1 RENAME TO users;

        CREATE TABLE subscriptions_v1 (
          user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          plan            TEXT NOT NULL DEFAULT 'trial' CHECK (plan IN ('trial','basic','pro','none')),
          status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','canceled')),
          videos_quota    INTEGER NOT NULL DEFAULT 0 CHECK (videos_quota >= 0),
          videos_used     INTEGER NOT NULL DEFAULT 0 CHECK (videos_used >= 0),
          credits_quota   INTEGER NOT NULL DEFAULT 0 CHECK (credits_quota >= 0),
          credits_balance INTEGER NOT NULL DEFAULT 0 CHECK (credits_balance >= 0),
          period_start    INTEGER NOT NULL,
          period_end      INTEGER NOT NULL CHECK (period_end > period_start),
          updated_at      INTEGER NOT NULL
        );
        INSERT INTO subscriptions_v1 SELECT user_id, plan, status, videos_quota, videos_used,
          credits_quota, credits_balance, period_start, period_end, updated_at FROM subscriptions;
        DROP TABLE subscriptions;
        ALTER TABLE subscriptions_v1 RENAME TO subscriptions;

        CREATE TABLE credit_ledger_v1 (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ts         INTEGER NOT NULL,
          action     TEXT NOT NULL,
          amount     INTEGER NOT NULL,
          balance    INTEGER NOT NULL CHECK (balance >= 0),
          project_id TEXT
        );
        INSERT INTO credit_ledger_v1 (id, user_id, ts, action, amount, balance, project_id)
          SELECT id, user_id, ts, action, amount, balance, project_id FROM credit_ledger;
        DROP TABLE credit_ledger;
        ALTER TABLE credit_ledger_v1 RENAME TO credit_ledger;
        CREATE INDEX idx_ledger_user ON credit_ledger(user_id, ts);

        CREATE TABLE tickets_v1 (
          id         TEXT PRIMARY KEY,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          subject    TEXT NOT NULL,
          status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO tickets_v1 SELECT id, user_id, subject, status, created_at, updated_at FROM tickets;
        DROP TABLE tickets;
        ALTER TABLE tickets_v1 RENAME TO tickets;
        CREATE INDEX idx_tickets_user ON tickets(user_id, updated_at);

        CREATE TABLE ticket_messages_v1 (
          id        INTEGER PRIMARY KEY AUTOINCREMENT,
          ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
          sender    TEXT NOT NULL CHECK (sender IN ('user','admin')),
          body      TEXT NOT NULL,
          ts        INTEGER NOT NULL
        );
        INSERT INTO ticket_messages_v1 (id, ticket_id, sender, body, ts)
          SELECT id, ticket_id, sender, body, ts FROM ticket_messages;
        DROP TABLE ticket_messages;
        ALTER TABLE ticket_messages_v1 RENAME TO ticket_messages;
        CREATE INDEX idx_tmsg_ticket ON ticket_messages(ticket_id, ts);

        CREATE TABLE password_resets_v1 (
          token_hash TEXT PRIMARY KEY,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL,
          used       INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1))
        );
        INSERT INTO password_resets_v1 SELECT token_hash, user_id, expires_at, used FROM password_resets;
        DROP TABLE password_resets;
        ALTER TABLE password_resets_v1 RENAME TO password_resets;
      `);
      // الجلسات لم تُعد بناءها (بلا قيود جديدة) لكن FK فيها يشير لـ users
      // الذي أُعيد بناؤه — نتأكد أن كل المراجع ما زالت صالحة قبل الإتمام.
      const broken = db.pragma("foreign_key_check");
      if (broken.length) throw new Error("foreign_key_check فشل: " + JSON.stringify(broken.slice(0, 3)));
      db.pragma("user_version = 1");
    })();
    console.log("[db] هجرة القيود (v1) تمّت.");
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// Singleton عبر globalThis — hot-reload في dev يعيد تحميل الموديولات،
// وبدون هذا نفتح اتصالات بلا حد.
export function getDb() {
  if (!globalThis.__appDb) globalThis.__appDb = open();
  return globalThis.__appDb;
}
