// مفتاح الاستدعاءات الداخلية (سيرفر → سيرفر عبر HTTP).
// الـ middleware يحمي كل /api/* بالجلسات؛ استدعاءات البايبلاين الداخلية
// (مثل process → build-motion-template) ما معها كوكي مستخدم، فتمرّ بهذا
// المفتاح. يتولّد تلقائياً أول تشغيل ويُخزَّن في data/internal-key —
// بلا أي إعداد يدوي على السيرفر.
import { randomBytes, createHmac } from "crypto";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const KEY_PATH = join(process.cwd(), "data", "internal-key");

export const INTERNAL_HEADER = "x-internal-key";

export function getInternalKey() {
  if (globalThis.__internalKey) return globalThis.__internalKey;
  try {
    globalThis.__internalKey = readFileSync(KEY_PATH, "utf-8").trim();
  } catch {
    mkdirSync(join(process.cwd(), "data"), { recursive: true });
    try {
      // wx: لو ملف موجود (سباق بين عمّال) نفشل ونقرأ الموجود — مفتاح واحد للجميع.
      writeFileSync(KEY_PATH, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
    } catch {}
    globalThis.__internalKey = readFileSync(KEY_PATH, "utf-8").trim();
  }
  return globalThis.__internalKey;
}

// headers جاهزة تُدمج مع أي fetch داخلي: internalHeaders({ "Content-Type": "application/json" })
export function internalHeaders(extra = {}) {
  return { [INTERNAL_HEADER]: getInternalKey(), ...extra };
}

// توكن رندر لمشروع واحد: يُلحق بروابط /api/video داخل HTML الرندر المولّد
// حتى يقدر Puppeteer (بلا كوكي جلسة) يحمّل وسائط هذا المشروع فقط.
// مشتق بـ HMAC فلا يمنح أي صلاحية خارج وسائط المشروع نفسه.
export function renderToken(projectId) {
  return createHmac("sha256", getInternalKey())
    .update(String(projectId || ""))
    .digest("hex")
    .slice(0, 32);
}
