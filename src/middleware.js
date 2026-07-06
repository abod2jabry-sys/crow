// حارس الموقع — كل الصفحات والـ API خلف تسجيل الدخول ما عدا العام.
// يشتغل بـ Node runtime (Next 16) عشان يقرأ الجلسات من SQLite مباشرة.
import { NextResponse } from "next/server";
import { readFileSync } from "fs";
import { join } from "path";
import { getUserBySessionToken, SESSION_COOKIE } from "@/lib/auth";
import { getInternalKey, renderToken, INTERNAL_HEADER } from "@/lib/internal-key";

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
    join(process.cwd(), "projects", id),
    join(process.cwd(), "projects", "podcasts", id),
    join(process.cwd(), "projects", "lipsync", id),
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
  const len = Number(request.headers.get("content-length") || 0);
  if (request.method !== "GET" && ct.includes("application/json") && len > 0 && len < 1_000_000) {
    try {
      const body = await request.clone().json();
      for (const k of ["id", "projectId", "podcastId", "lipsyncId"]) {
        if (typeof body?.[k] === "string") ids.add(body[k]);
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
