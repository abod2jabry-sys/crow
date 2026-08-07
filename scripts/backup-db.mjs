#!/usr/bin/env node
// نسخة احتياطية آمنة لقاعدة بيانات العملاء (data/app.db).
//
// يستخدم VACUUM INTO — نسخ متّسق على مستوى المعاملات **بينما السيرفر شغّال**
// (بخلاف cp الذي قد يلتقط ملفاً نصف مكتوب مع WAL). الناتج ملف واحد مضغوط
// المساحة، جاهز للاستعادة بنسخه فوق data/app.db.
//
// التشغيل:  node scripts/backup-db.mjs
// يومياً:   0 3 * * *  cd <المشروع> && node scripts/backup-db.mjs
//
// الاستعادة: أوقف السيرفر، ثم:
//   cp data/backups/app-<التاريخ>.db data/app.db  (واحذف app.db-wal و app.db-shm)

import Database from "better-sqlite3";
import { mkdirSync, readdirSync, statSync, unlinkSync, existsSync } from "fs";
import { join } from "path";

const ROOT = process.cwd();
const DB_PATH = join(ROOT, "data", "app.db");
const BACKUP_DIR = join(ROOT, "data", "backups");
const KEEP = 14; // نحتفظ بآخر ١٤ نسخة

if (!existsSync(DB_PATH)) {
  console.error("لا توجد قاعدة بيانات في", DB_PATH);
  process.exit(1);
}

mkdirSync(BACKUP_DIR, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(BACKUP_DIR, `app-${stamp}.db`);

const db = new Database(DB_PATH, { readonly: true });
try {
  // VACUUM INTO يرفض الكتابة فوق ملف موجود — الطابع الزمني يضمن التفرّد.
  db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

// تحقّق: النسخة تُفتح ويُقرأ منها فعلاً (نسخة لا تُقرأ ليست نسخة).
const check = new Database(out, { readonly: true });
const users = check.prepare("SELECT COUNT(*) AS n FROM users").get().n;
const integrity = check.pragma("integrity_check", { simple: true });
check.close();
if (integrity !== "ok") {
  console.error("فحص السلامة فشل:", integrity);
  process.exit(1);
}

const sizeKb = Math.round(statSync(out).size / 1024);
console.log(`✓ نسخة احتياطية: ${out} (${sizeKb}KB، ${users} مستخدم، السلامة ok)`);

// تدوير: نحذف الأقدم فوق الحد.
const files = readdirSync(BACKUP_DIR)
  .filter((f) => f.startsWith("app-") && f.endsWith(".db"))
  .sort();
for (const f of files.slice(0, Math.max(0, files.length - KEEP))) {
  unlinkSync(join(BACKUP_DIR, f));
  console.log("  حُذفت نسخة قديمة:", f);
}
