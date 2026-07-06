import { NextResponse } from "next/server";
import {
  consumePasswordReset,
  setPassword,
  createSession,
  SESSION_COOKIE,
  sessionCookieOptions,
} from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    if (!rateLimit(`reset:${clientIp(request)}`, { max: 10 })) {
      return NextResponse.json(
        { error: "محاولات كثيرة — جرّب بعد شوي." },
        { status: 429 }
      );
    }
    const { token, password } = await request.json();
    if (typeof password !== "string" || password.length < 8) {
      return NextResponse.json(
        { error: "كلمة المرور لازم تكون ٨ أحرف على الأقل." },
        { status: 400 }
      );
    }
    const userId = consumePasswordReset(token);
    if (!userId) {
      return NextResponse.json(
        { error: "الرابط انتهت صلاحيته — اطلب رابط استعادة جديد." },
        { status: 400 }
      );
    }
    setPassword(userId, password);
    // دخول مباشر بعد التعيين.
    const newToken = createSession(userId, request.headers.get("user-agent") || "");
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, newToken, sessionCookieOptions());
    return res;
  } catch (err) {
    console.error("[auth/reset]", err);
    return NextResponse.json(
      { error: "صار خطأ غير متوقع — حاول مرة ثانية." },
      { status: 500 }
    );
  }
}
