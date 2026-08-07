import { NextResponse } from "next/server";
import { findUserByEmail, normalizeEmail, createPasswordReset } from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// إرسال رابط الاستعادة. مع RESEND_API_KEY يُرسل إيميل حقيقي؛
// بدونه (تطوير) يرجع الرابط في الرد مباشرة.
export async function POST(request) {
  try {
    if (!rateLimit(`forgot:${clientIp(request)}`, { max: 5 })) {
      return NextResponse.json(
        { error: "محاولات كثيرة — جرّب بعد شوي." },
        { status: 429 }
      );
    }
    const { email } = await request.json();
    const user = findUserByEmail(normalizeEmail(email));

    // رد موحّد دائماً — ما نكشف هل الإيميل مسجّل.
    const okMsg = { ok: true, message: "لو الإيميل مسجّل عندنا، بيوصلك رابط الاستعادة." };
    if (!user) return NextResponse.json(okMsg);

    const token = createPasswordReset(user.id);
    const origin = new URL(request.url).origin;
    const resetUrl = `${origin}/reset-password?token=${token}`;

    if (process.env.RESEND_API_KEY) {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: process.env.RESEND_FROM || "onboarding@resend.dev",
          to: user.email,
          subject: "استعادة كلمة المرور",
          html: `<div dir="rtl" style="font-family:sans-serif">
            <p>مرحباً ${user.name || ""}،</p>
            <p>اضغط الرابط لتعيين كلمة مرور جديدة (صالح لساعة واحدة):</p>
            <p><a href="${resetUrl}">${resetUrl}</a></p>
            <p>لو ما طلبت الاستعادة تجاهل هذا الإيميل.</p>
          </div>`,
        }),
      });
      if (!r.ok) console.error("[auth/forgot] فشل إرسال الإيميل:", r.status, await r.text());
      return NextResponse.json(okMsg);
    }

    // لا مزوّد إيميل. الرابط يُطبع في لوق السيرفر دائماً.
    // ⚠️ إرجاعه في الرد مسموح **بالتطوير فقط** — في الإنتاج كان يعني
    // استيلاءً كاملاً على أي حساب: يكفي معرفة الإيميل لقراءة رابط
    // إعادة التعيين من رد الـAPI بلا وصول للبريد.
    console.log("[auth/forgot] رابط الاستعادة:", resetUrl);
    if (process.env.NODE_ENV !== "production") {
      return NextResponse.json({ ...okMsg, devResetUrl: resetUrl });
    }
    console.error(
      "[auth/forgot] RESEND_API_KEY غير مضبوط — ما انرسل إيميل الاستعادة للمستخدم."
    );
    return NextResponse.json(okMsg);
  } catch (err) {
    console.error("[auth/forgot]", err);
    return NextResponse.json(
      { error: "صار خطأ غير متوقع — حاول مرة ثانية." },
      { status: 500 }
    );
  }
}
