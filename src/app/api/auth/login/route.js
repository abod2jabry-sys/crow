import { NextResponse } from "next/server";
import {
  createSession,
  findUserByEmail,
  normalizeEmail,
  verifyPassword,
  SESSION_COOKIE,
  sessionCookieOptions,
} from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { email, password } = await request.json();
    const cleanEmail = normalizeEmail(email);

    if (!rateLimit(`login:${clientIp(request)}:${cleanEmail}`, { max: 10 })) {
      return NextResponse.json(
        { error: "محاولات كثيرة — انتظر ١٠ دقائق وجرّب من جديد." },
        { status: 429 }
      );
    }

    const user = cleanEmail ? findUserByEmail(cleanEmail) : null;
    // رسالة موحّدة — ما نكشف هل الإيميل موجود أصلاً.
    if (!user || !verifyPassword(user, password)) {
      return NextResponse.json(
        { error: "الإيميل أو كلمة المرور غير صحيحة." },
        { status: 401 }
      );
    }
    if (user.banned) {
      return NextResponse.json(
        { error: "حسابك موقوف — تواصل مع الدعم." },
        { status: 403 }
      );
    }

    const token = createSession(user.id, request.headers.get("user-agent") || "");
    const res = NextResponse.json({
      ok: true,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return res;
  } catch (err) {
    console.error("[auth/login]", err);
    return NextResponse.json(
      { error: "صار خطأ غير متوقع — حاول مرة ثانية." },
      { status: 500 }
    );
  }
}
