// م١٨: كتالوج الأيقونات + التحقق من وجودها على Iconify.
// مصدر القوائم: سكل مونتاج هايبر (MOTION-API.md) — أيقونات line-md مختبَرة
// (ترجع 200) وأخرى ممنوعة (404). الهدف: لا يظهر موشن بأيقونة مكسورة.

// line-md مختبَرة (HTTP 200) — أسماء كاملة مع البادئة.
export const TESTED_LINE_MD = [
  "line-md:security-twotone",
  "line-md:lightbulb-twotone",
  "line-md:check-all",
  "line-md:alert-twotone",
  "line-md:cancel-twotone",
  "line-md:minus-circle-twotone",
  "line-md:close-circle-twotone",
  "line-md:image-twotone",
  "line-md:play-twotone",
  "line-md:downloading-loop",
  "line-md:uploading-loop",
  "line-md:speedometer-loop",
  "line-md:loading-loop",
  "line-md:compass-loop",
  "line-md:arrow-small-down",
  "line-md:clipboard-check",
];

// أسماء ثبت أنها 404 — امنعها صراحةً (الـ AI أحياناً يخترعها).
export const BANNED_ICONS = new Set([
  "line-md:remove-circle-twotone",
  "line-md:close-twotone",
  "line-md:remove-circle",
  "line-md:chart-line",
  "line-md:remove-twotone",
]);

// أيقونات ملوّنة آمنة للاحتياط (مجموعات ثابتة الوجود).
export const SAFE_COLORED = [
  "fluent-emoji-flat:sparkles",
  "fluent-emoji-flat:light-bulb",
  "fluent-emoji-flat:check-mark-button",
  "flat-color-icons:idea",
  "flat-color-icons:approve",
];

// احتياطي افتراضي عام عند فشل كل شي.
export const DEFAULT_ICON = "line-md:star";

// تحقق من وجود أيقونة على Iconify عبر HEAD (200 = موجودة). مع timeout
// قصير عشان ما يعلّق التوليد لو الشبكة بطيئة (نعتبرها موجودة عند الـ timeout
// حتى لا نحذف أيقونة سليمة بسبب بطء الشبكة).
export async function iconExists(name) {
  if (!name || typeof name !== "string" || !name.includes(":")) return false;
  if (BANNED_ICONS.has(name)) return false;
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 3500);
    const r = await fetch(`https://api.iconify.design/${name}.svg`, {
      method: "HEAD",
      signal: ctrl.signal,
    });
    clearTimeout(to);
    return r.status === 200;
  } catch {
    // عند خطأ شبكة/timeout: لا نرفضها (افتراض إيجابي) إلا لو ممنوعة.
    return true;
  }
}

// تحقق من قائمة أسماء بالتوازي → يرجع Map{name → bool}.
export async function validateIconNames(names) {
  const uniq = Array.from(new Set(names.filter(Boolean)));
  const results = await Promise.all(uniq.map((n) => iconExists(n).then((ok) => [n, ok])));
  return new Map(results);
}

// يرجّع اسماً صالحاً: الاسم نفسه لو موجود، وإلا fallback مناسب حسب نوعه.
export function fallbackFor(name) {
  const prefix = (name || "").split(":")[0];
  if (prefix === "line-md") return TESTED_LINE_MD[0];
  // ملوّنة → احتياطي ملوّن، عشان ما يصير شكل مكسور لون.
  return SAFE_COLORED[0];
}
