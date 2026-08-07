// email.js — إرسال إيميلات الموقع + قوالبها القابلة للتعديل من لوحة الإدارة.
//
// المرسل: Resend (نفس المزوّد المستخدم أصلاً في استعادة كلمة المرور).
// بلا RESEND_API_KEY لا يُرسل شي — نسجّل بالكونسول ونمشي. **الإرسال لا يفشّل
// أي عملية**: التسجيل أو تفعيل الباقة ينجحان حتى لو تعثّر الإيميل.
//
// القوالب تُخزَّن في جدول email_templates ويحرّرها الأدمن من /admin. النص عادي
// (لا HTML) عشان يكون تحريره آمناً لغير المبرمج — الأسطر تتحول <br> تلقائياً،
// والقالب يُلبَس هيكل HTML موحّداً هنا.

import { getDb } from "./db.js";

export const SITE_NAME = "غراب";

// ───── المتغيّرات المسموحة داخل النص: {{name}} … ─────
export const TEMPLATE_VARS = [
  { key: "name", label: "اسم المستخدم" },
  { key: "email", label: "إيميل المستخدم" },
  { key: "site", label: "اسم الموقع" },
  { key: "plan", label: "اسم الباقة" },
  { key: "videos", label: "عدد الفيديوهات بالباقة" },
  { key: "credits", label: "عدد الكردت بالباقة" },
  { key: "periodEnd", label: "تاريخ تجديد الباقة" },
];

export const DEFAULT_TEMPLATES = {
  welcome: {
    label: "ترحيب — عند إنشاء حساب جديد",
    subject: `أهلاً بك في ${SITE_NAME} 🎬`,
    body: `مرحباً {{name}} 👋

أهلاً بك في {{site}} — محرّر الفيديو الذكي لصنّاع المحتوى العرب.

حسابك جاهز، وفيه باقة تجريبية بانتظارك: فيديو واحد + ٣٠ كردت.

كل اللي عليك ترفع فيديو تتكلم فيه، و{{site}} يتكفّل بالباقي:
• يقصّ السكتات والتكرارات تلقائياً
• يكتب الكابشن بتوقيت كلامك بالضبط
• يضيف عناوين وموشن جرافيكس ولقطات معبّرة
• يصدّر لك الفيديو جاهز للنشر

جرّبه على فيديو قصير أول مرّة — بتشوف الفرق بدقائق.

لو واجهتك أي مشكلة، ردّ على هذا الإيميل أو افتح تذكرة من صفحة الدعم. إحنا موجودين.`,
    ctaText: "ارفع أول فيديو",
    ctaPath: "/upload",
  },
  subscribed: {
    label: "تفعيل الاشتراك — بعد الدفع",
    subject: `تم تفعيل اشتراكك في ${SITE_NAME} ✅`,
    body: `مرحباً {{name}} 👋

تم تفعيل باقتك بنجاح. شكراً لثقتك في {{site}} 🙏

تفاصيل باقتك:
• الباقة: {{plan}}
• الفيديوهات: {{videos}} فيديو
• الكردت: {{credits}} كردت للإضافات الذكية
• تتجدد بتاريخ: {{periodEnd}}

رصيدك متاح الآن — تقدر تبدأ مباشرة.

أي سؤال أو ملاحظة، ردّ على هذا الإيميل وبنرد عليك.`,
    ctaText: "افتح مشاريعي",
    ctaPath: "/projects",
  },
};

// ───── تخزين القوالب ─────

function ensureTable() {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS email_templates (
      key        TEXT PRIMARY KEY,
      subject    TEXT NOT NULL,
      body       TEXT NOT NULL,
      cta_text   TEXT NOT NULL DEFAULT '',
      cta_path   TEXT NOT NULL DEFAULT '',
      enabled    INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );
  `);
}

/** قالب واحد — من قاعدة البيانات، وإلا الافتراضي المكتوب أعلاه. */
export function getTemplate(key) {
  const def = DEFAULT_TEMPLATES[key];
  if (!def) return null;
  ensureTable();
  const row = getDb().prepare("SELECT * FROM email_templates WHERE key = ?").get(key);
  if (!row) return { key, ...def, enabled: true, customized: false };
  return {
    key,
    label: def.label,
    subject: row.subject,
    body: row.body,
    ctaText: row.cta_text,
    ctaPath: row.cta_path,
    enabled: !!row.enabled,
    customized: true,
  };
}

/** كل القوالب — للوحة الإدارة. */
export function listTemplates() {
  return Object.keys(DEFAULT_TEMPLATES).map((k) => getTemplate(k));
}

/** حفظ تعديل الأدمن. */
export function saveTemplate(key, { subject, body, ctaText = "", ctaPath = "", enabled = true }) {
  if (!DEFAULT_TEMPLATES[key]) return { ok: false, error: "قالب غير معروف." };
  if (!String(subject || "").trim()) return { ok: false, error: "اكتب عنوان الرسالة." };
  if (!String(body || "").trim()) return { ok: false, error: "اكتب نص الرسالة." };
  ensureTable();
  getDb()
    .prepare(
      `INSERT INTO email_templates (key, subject, body, cta_text, cta_path, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         subject = excluded.subject, body = excluded.body,
         cta_text = excluded.cta_text, cta_path = excluded.cta_path,
         enabled = excluded.enabled, updated_at = excluded.updated_at`
    )
    .run(key, String(subject).trim(), String(body), String(ctaText || ""), String(ctaPath || ""), enabled ? 1 : 0, Date.now());
  return { ok: true };
}

/** إرجاع قالب لأصله. */
export function resetTemplate(key) {
  if (!DEFAULT_TEMPLATES[key]) return { ok: false, error: "قالب غير معروف." };
  ensureTable();
  getDb().prepare("DELETE FROM email_templates WHERE key = ?").run(key);
  return { ok: true };
}

// ───── التركيب ─────

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** يبدّل {{var}} بقيمها. المتغيّر غير المعروف يُترك كما هو (ما نخفي أخطاء الكتابة). */
export function fillVars(text, vars = {}) {
  return String(text ?? "").replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k] ?? "") : m
  );
}

/** نص عادي → فقرات HTML (مع تهريب كامل — نص الأدمن لا يُحقن كـHTML). */
function bodyToHtml(text) {
  return String(text ?? "")
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 14px;line-height:1.9;color:#3f4451;font-size:15px">${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** هيكل الإيميل الموحّد (فاتح — أفضل توافقاً مع عملاء البريد من الغامق). */
export function renderEmail({ subject, body, ctaText, ctaUrl }) {
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f5f7">
  <div style="max-width:560px;margin:0 auto;padding:28px 18px;font-family:'Segoe UI',Tahoma,Arial,sans-serif;direction:rtl;text-align:right">
    <div style="background:#ffffff;border:1px solid #e6e8ec;border-radius:16px;overflow:hidden">
      <div style="padding:20px 26px;border-bottom:1px solid #eef0f3">
        <span style="font-size:19px;font-weight:800;color:#14161a;letter-spacing:-0.3px">${escapeHtml(SITE_NAME)}</span>
        <span style="font-size:12px;color:#8b90a0;margin-inline-start:8px">محرّر الفيديو الذكي</span>
      </div>
      <div style="padding:24px 26px">
        <h1 style="margin:0 0 16px;font-size:17px;font-weight:800;color:#14161a;line-height:1.6">${escapeHtml(subject)}</h1>
        ${bodyToHtml(body)}
        ${ctaText && ctaUrl ? `
        <div style="margin:24px 0 6px">
          <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#14161a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:12px 26px;border-radius:10px">${escapeHtml(ctaText)}</a>
        </div>` : ""}
      </div>
    </div>
    <div style="text-align:center;padding:16px 8px 0;color:#9aa0ae;font-size:11.5px;line-height:1.8">
      وصلك هذا الإيميل لأن عندك حساب في ${escapeHtml(SITE_NAME)}.
    </div>
  </div>
</body></html>`;
}

// ───── الإرسال ─────

/** إرسال خام. يرجع { ok, skipped?, error? } ولا يرمي أبداً. */
export async function sendEmail({ to, subject, html }) {
  if (!process.env.RESEND_API_KEY) {
    console.warn(`[email] بلا RESEND_API_KEY — لم يُرسل «${subject}» إلى ${to}`);
    return { ok: false, skipped: true };
  }
  try {
    // مهلة صريحة: بدونها تعثّر Resend يعلّق التسجيل/التفعيل الذي ينتظر الإرسال.
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM || `${SITE_NAME} <onboarding@resend.dev>`,
        to,
        subject,
        html,
      }),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => "");
      console.error(`[email] فشل الإرسال (${r.status}) إلى ${to}:`, detail.slice(0, 300));
      return { ok: false, error: `HTTP ${r.status}` };
    }
    return { ok: true };
  } catch (e) {
    console.error("[email] خطأ شبكة:", e?.message || e);
    return { ok: false, error: e?.message || String(e) };
  }
}

/**
 * إرسال قالب معرّف بمفتاحه بعد تعبئة متغيّراته.
 * origin = أصل الموقع (من request.url) لبناء رابط الزر.
 * آمن للاستدعاء بلا await — ما يرمي ولا يفشّل شي.
 */
export async function sendTemplate(key, { to, vars = {}, origin = "" } = {}) {
  try {
    const t = getTemplate(key);
    if (!t) return { ok: false, error: "قالب غير معروف." };
    if (!t.enabled) return { ok: false, skipped: true };
    if (!to) return { ok: false, error: "بلا مستقبِل." };

    const merged = { site: SITE_NAME, ...vars };
    const subject = fillVars(t.subject, merged);
    const body = fillVars(t.body, merged);
    const ctaUrl = t.ctaPath ? `${String(origin || "").replace(/\/$/, "")}${t.ctaPath}` : "";
    return await sendEmail({ to, subject, html: renderEmail({ subject, body, ctaText: t.ctaText, ctaUrl }) });
  } catch (e) {
    console.error(`[email] sendTemplate(${key}) فشل:`, e?.message || e);
    return { ok: false, error: e?.message || String(e) };
  }
}
