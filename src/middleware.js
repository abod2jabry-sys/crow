// حارس الموقع — كل الصفحات والـ API خلف تسجيل الدخول ما عدا العام.
// يشتغل بـ Node runtime (Next 16) عشان يقرأ الجلسات من SQLite مباشرة.
import { NextResponse } from "next/server";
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

export function middleware(request) {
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
  if (user && !user.banned) return NextResponse.next();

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
