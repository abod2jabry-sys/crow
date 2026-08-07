// نظام المصادقة — جلسات كوكي httpOnly فوق SQLite.
// التوكن الخام يذهب للمتصفح فقط؛ القاعدة تخزّن sha256 له، فتسريب
// القاعدة لا يسرّب جلسات صالحة.
import { createHash, randomBytes, randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { getDb } from "./db.js";

export const SESSION_COOKIE = "ve_session";
const SESSION_DAYS = 30;
const RESET_MINUTES = 60;
const BCRYPT_COST = 11;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// ---------- المستخدمون ----------

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function findUserByEmail(email) {
  return getDb()
    .prepare("SELECT * FROM users WHERE email = ?")
    .get(normalizeEmail(email));
}

export function findUserById(id) {
  return getDb().prepare("SELECT * FROM users WHERE id = ?").get(id);
}

export function createUser({ email, password, name }) {
  const db = getDb();
  const user = {
    id: randomUUID(),
    email: normalizeEmail(email),
    password_hash: bcrypt.hashSync(password, BCRYPT_COST),
    name: String(name || "").trim(),
    // أول حساب في الموقع = أدمن (صاحب الموقع يسجّل أولاً).
    role: db.prepare("SELECT COUNT(*) AS n FROM users").get().n === 0 ? "admin" : "user",
    created_at: Date.now(),
  };
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, role, created_at)
     VALUES (@id, @email, @password_hash, @name, @role, @created_at)`
  ).run(user);
  return user;
}

export function verifyPassword(user, password) {
  return bcrypt.compareSync(String(password || ""), user.password_hash);
}

export function setPassword(userId, password) {
  getDb()
    .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
    .run(bcrypt.hashSync(password, BCRYPT_COST), userId);
}

export function updateName(userId, name) {
  getDb().prepare("UPDATE users SET name = ? WHERE id = ?").run(String(name).trim().slice(0, 100), userId);
}

// تغيير كلمة المرور من داخل الحساب: يقتل كل الجلسات الأخرى ويبقي الحالية.
export function changePassword(userId, newPassword, keepToken) {
  setPassword(userId, newPassword);
  getDb()
    .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
    .run(userId, keepToken ? sha256(keepToken) : "");
}

// ---------- الجلسات ----------

export function createSession(userId, userAgent = "") {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const db = getDb();
  maybeCleanup(); // كنس الجلسات/التوكنات المنتهية (مرة كل ساعة كحد أقصى)
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`
  ).run(sha256(token), userId, now, now + SESSION_DAYS * 86400_000, String(userAgent).slice(0, 300));
  db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now, userId);
  return token;
}

// يرجع المستخدم لو التوكن صالح، مع تمديد منزلق للجلسات القريبة من الانتهاء.
export function getUserBySessionToken(token) {
  if (!token) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at, s.token_hash AS session_token_hash
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  if (row.session_expires_at < Date.now()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(row.session_token_hash);
    return null;
  }
  // تمديد منزلق: لو باقي أقل من نص المدة، جدّد.
  if (row.session_expires_at - Date.now() < (SESSION_DAYS / 2) * 86400_000) {
    db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(
      Date.now() + SESSION_DAYS * 86400_000,
      row.session_token_hash
    );
  }
  const { session_expires_at, session_token_hash, password_hash, ...user } = row;
  return user;
}

export function destroySession(token) {
  if (!token) return;
  getDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

// قراءة المستخدم من Request (App Router route handlers).
export function getSessionUser(request) {
  const token = request.cookies?.get?.(SESSION_COOKIE)?.value;
  return getUserBySessionToken(token);
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  };
}

// ---------- استعادة كلمة المرور ----------

export function createPasswordReset(userId) {
  const token = randomBytes(32).toString("base64url");
  getDb()
    .prepare(
      "INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)"
    )
    .run(sha256(token), userId, Date.now() + RESET_MINUTES * 60_000);
  return token;
}

// يستهلك التوكن (مرة واحدة). يرجع user_id أو null.
export function consumePasswordReset(token) {
  if (!token) return null;
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM password_resets WHERE token_hash = ?")
    .get(sha256(token));
  if (!row || row.used || row.expires_at < Date.now()) return null;
  db.prepare("UPDATE password_resets SET used = 1 WHERE token_hash = ?").run(row.token_hash);
  // عند تغيير كلمة المرور تُقتل كل الجلسات القائمة احتياطاً.
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.user_id);
  return row.user_id;
}

// ---------- تنظيف دوري ----------

export function cleanupExpired() {
  const db = getDb();
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  db.prepare("DELETE FROM password_resets WHERE expires_at < ?").run(Date.now());
}

// حارس معدّل: الكنس يُستدعى من createSession (كل تسجيل دخول) — بلا هذا
// الحارس يمسح مع كل دخول بلا داعٍ. مرة كل ساعة كافية: الصفوف المنتهية
// لا تُقبل أصلاً في getUserBySessionToken/consumePasswordReset، فالتنظيف
// لتحرير المساحة لا للأمان.
const CLEANUP_EVERY_MS = 3600_000;
function maybeCleanup() {
  const now = Date.now();
  if (globalThis.__lastAuthCleanup && now - globalThis.__lastAuthCleanup < CLEANUP_EVERY_MS) return;
  globalThis.__lastAuthCleanup = now;
  try { cleanupExpired(); } catch (e) { console.error("[auth cleanup]", e.message); }
}
