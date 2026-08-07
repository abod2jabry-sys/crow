import { NextResponse } from "next/server";
import {
  createUser,
  createSession,
  findUserByEmail,
  normalizeEmail,
  SESSION_COOKIE,
  sessionCookieOptions,
} from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { sendTemplate } from "@/lib/email";

export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function POST(request) {
  try {
    if (!rateLimit(`register:${clientIp(request)}`, { max: 10 })) {
      return NextResponse.json(
        { error: "محاولات كثيرة — جرّب بعد شوي." },
        { status: 429 }
      );
    }
    const { email, password, name } = await request.json();
    const cleanEmail = normalizeEmail(email);

    if (!EMAIL_RE.test(cleanEmail)) {
      return NextResponse.json({ error: "الإيميل غير صحيح." }, { status: 400 });
    }
    if (typeof password !== "string" || password.length < 8) {
      return NextResponse.json(
        { error: "كلمة المرور لازم تكون ٨ أحرف على الأقل." },
        { status: 400 }
      );
    }
    if (!String(name || "").trim()) {
      return NextResponse.json({ error: "اكتب اسمك." }, { status: 400 });
    }
    if (findUserByEmail(cleanEmail)) {
      return NextResponse.json(
        { error: "فيه حساب مسجّل بهذا الإيميل — جرّب تسجيل الدخول." },
        { status: 409 }
      );
    }

    const user = createUser({ email: cleanEmail, password, name });
    const token = createSession(user.id, request.headers.get("user-agent") || "");

    // إيميل الترحيب — قالبه يحرّره الأدمن من /admin. الإرسال لا يفشّل التسجيل
    // أبداً (sendTemplate ما ترمي، وفيها مهلة ٨ ثوانٍ) — أسوأ حالة: ما وصل إيميل.
    await sendTemplate("welcome", {
      to: user.email,
      vars: { name: user.name, email: user.email },
      origin: new URL(request.url).origin,
    });
    const res = NextResponse.json({
      ok: true,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    console.error("[auth/register]", err);
    return NextResponse.json(
      { error: "صار خطأ غير متوقع — حاول مرة ثانية." },
      { status: 500 }
    );
  }
}
