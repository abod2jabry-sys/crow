// حارس الموقع — كل الصفحات والـ API خلف تسجيل الدخول ما عدا العام.
// يشتغل بـ Node runtime (Next 16) عشان يقرأ الجلسات من SQLite مباشرة.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFileSync } from "fs";
import { join } from "path";
import { getUserBySessionToken, SESSION_COOKIE } from "@/lib/auth";
import { getInternalKey, renderToken, INTERNAL_HEADER } from "@/lib/internal-key";
import { rateLimit } from "@/lib/rate-limit";

// مسارات تستدعي مزوّداً مدفوعاً (Claude/Pexels/…) لكنها **مشمولة** بسعر الفيديو
// فلا تُخصم بالكردت. بلا سقف تصير بوابة استهلاك مفتوحة: حلقة curl واحدة على
// أي منها تحرق رصيد الـAPI لصاحب الموقع. السقف سخيّ جداً بالنسبة للاستخدام
// الطبيعي (المحرّر يطلق عشرات الطلبات عند فتح مشروع) لكنه يوقف الحلقات.
const AI_PATHS = new Set([
  "/api/project/search-images",
  "/api/project/unified-search",
  "/api/project/smart-image",
  "/api/project/search-stock",
  "/api/project/translate-keywords",
  "/api/project/pick-verified-broll",
  "/api/project/pick-from-shelf",
  "/api/project/generate-emoji",
  "/api/project/generate-lottie-icons",
  "/api/project/generate-motion-html",
  "/api/project/build-motion-template",
  "/api/project/edit-motion-text",
  "/api/project/generate-topmotion",
  "/api/project/generate-hook-track",
  "/api/project/generate-hook-cutout",
  "/api/project/hook-emphasis",
  "/api/project/detect-split-face",
  "/api/project/analyze-place-user-brolls",
  "/api/project/suggest-shelf",
  "/api/project/ai-review",
  "/api/project/auto-sfx",
  "/api/project/key-point",
  "/api/voice-transcribe",
  "/api/podcast/detect-faces",
  "/api/podcast/reframe",
]);
const AI_MAX_PER_HOUR = 400;

// صفحات عامة بلا جلسة.
const PUBLIC_PAGES = new Set([
  "/",
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
]);

// يقرأ ownerId من meta.json لمشروع أو حاوية بودكاست/لبسنق.
// null = ما فيه meta (المعرّف ليس مشروعاً — مثل ticketId) → ما نتدخل.
function readOwner(id) {
  if (!id || typeof id !== "string" || id.includes("..") || id.includes("/")) return undefined;
  for (const base of [
    join(PROJECTS_ROOT, id),
    join(PROJECTS_ROOT, "podcasts", id),
    join(PROJECTS_ROOT, "lipsync", id),
  ]) {
    try {
      const meta = JSON.parse(readFileSync(join(base, "meta.json"), "utf-8"));
      return { ownerId: meta.ownerId || null };
    } catch {}
  }
  return undefined;
}

// بوابة الملكية: تجمع المعرّفات من الكويري ومن جسم JSON الصغير،
// وأي معرّف يطابق مشروعاً موجوداً لازم يملكه صاحب الجلسة.
async function ownershipGate(request, user) {
  const ids = new Set();
  const sp = request.nextUrl.searchParams;
  for (const k of ["id", "projectId", "podcastId", "lipsyncId"]) {
    const v = sp.get(k);
    if (v) ids.add(v);
  }
  const ct = request.headers.get("content-type") || "";
  // بلا content-length (‎Transfer-Encoding: chunked‎) كان الجسم يُتخطّى كلياً،
  // فيمرّ أي طلب JSON بلا فحص ملكية لمجرد حذف الترويسة. الآن: نقرأ الجسم ما دام
  // الحجم غير معلن أو ضمن الحدّ — والسقف الفعلي يفرضه middlewareClientMaxBodySize.
  const lenHeader = request.headers.get("content-length");
  const len = lenHeader == null ? null : Number(lenHeader);
  const smallEnough = len == null || (len > 0 && len < 1_000_000);
  if (request.method !== "GET" && ct.includes("application/json") && smallEnough) {
    try {
      const body = await request.clone().json();
      // extraProjectIds: مصفوفة معرّفات (دمج فيديوهات) — تُفحص عنصراً عنصراً.
      for (const k of ["id", "projectId", "podcastId", "lipsyncId"]) {
        if (typeof body?.[k] === "string") ids.add(body[k]);
      }
      if (Array.isArray(body?.extraProjectIds)) {
        for (const v of body.extraProjectIds) if (typeof v === "string") ids.add(v);
      }
    } catch {}
  }
  for (const id of ids) {
    // معرّف مشبوه (تراجع مسار) = رفض قاطع — لا يُمرَّر أبداً كـ«ليس مشروعاً».
    if (typeof id === "string" && (id.includes("..") || id.includes("/") || id.includes("\\"))) {
      return NextResponse.json({ error: "معرّف غير صالح" }, { status: 400 });
    }
    const found = readOwner(id);
    if (found === undefined) continue; // ليس مشروعاً — تذكرة/مستخدم/غيره
    if (!found.ownerId || found.ownerId !== user.id) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }
  }
  return null;
}

export async function middleware(request) {
  const { pathname } = request.nextUrl;

  if (PUBLIC_PAGES.has(pathname) || pathname.startsWith("/api/auth/")) {
    return NextResponse.next();
  }

  // استدعاء داخلي من البايبلاين نفسه (سيرفر → سيرفر).
  if (request.headers.get(INTERNAL_HEADER) === getInternalKey()) {
    return NextResponse.next();
  }

  // وسائط الرندر: Puppeteer يحمّل /api/video بتوكن HMAC مربوط بالمشروع
  // (مضاف تلقائياً في HTML الرندر المولّد) — لا يفتح غير وسائط مشروعه.
  if (pathname === "/api/video") {
    const sp = request.nextUrl.searchParams;
    const rt = sp.get("rt");
    if (rt && rt === renderToken(sp.get("id"))) return NextResponse.next();
  }

  const user = getUserBySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (user && !user.banned) {
    // بوابة الملكية المركزية: أي طلب API يذكر مشروعاً/بودكاست لازم يكون
    // ملك صاحب الجلسة (الأدمن مستثنى). تغطي كل المسارات العميقة من نقطة واحدة.
    if (pathname.startsWith("/api/") && user.role !== "admin") {
      const denied = await ownershipGate(request, user);
      if (denied) return denied;
      if (AI_PATHS.has(pathname) && !rateLimit(`ai:${user.id}`, { max: AI_MAX_PER_HOUR, windowMs: 3600_000 })) {
        return NextResponse.json(
          { error: "وصلت الحد الأقصى للطلبات هالساعة — جرّب بعد شوي." },
          { status: 429 }
        );
      }
    }
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
  }

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("next", pathname);
  return NextResponse.redirect(url);
}

export const config = {
  runtime: "nodejs",
  // كل شي ما عدا ملفات Next الداخلية والملفات الثابتة (اللي لها امتداد).
  matcher: ["/((?!_next/|.*\\..*).*)"],
};
