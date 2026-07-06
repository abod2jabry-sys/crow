import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import {
  getSessionUser,
  findUserById,
  verifyPassword,
  updateName,
  changePassword,
  SESSION_COOKIE,
} from "@/lib/auth";
import { subscriptionSummary, ledgerFor, PLANS } from "@/lib/credits";
import { getDb } from "@/lib/db";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// حساب المستخدم: GET بياناته + POST تعديل (اسم/كلمة مرور/طلب ترقية).
export async function GET(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    const isAdmin = user.role === "admin";
    const sessionCount = getDb()
      .prepare("SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND expires_at > ?")
      .get(user.id, Date.now()).n;
    return NextResponse.json({
      user: { name: user.name, email: user.email, role: user.role, createdAt: user.created_at, sessionCount },
      subscription: isAdmin
        ? { plan: "admin", planLabel: "إدارة", status: "active", balance: null, videosUsed: null, videosQuota: null, periodEnd: null }
        : subscriptionSummary(user.id),
      ledger: isAdmin ? [] : ledgerFor(user.id, 50),
      plans: {
        basic: { label: PLANS.basic.label, videos: PLANS.basic.videos, credits: PLANS.basic.credits, price: 19 },
        pro: { label: PLANS.pro.label, videos: PLANS.pro.videos, credits: PLANS.pro.credits, price: 30 },
      },
    });
  } catch (err) {
    console.error("[account GET]", err);
    return NextResponse.json({ error: "تعذّر جلب بيانات الحساب." }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    const body = await request.json();

    if (body.op === "name") {
      if (!String(body.name || "").trim()) {
        return NextResponse.json({ error: "اكتب اسمك." }, { status: 400 });
      }
      updateName(user.id, body.name);
      return NextResponse.json({ ok: true });
    }

    if (body.op === "password") {
      if (!rateLimit(`chpass:${clientIp(request)}:${user.id}`, { max: 5 })) {
        return NextResponse.json({ error: "محاولات كثيرة — جرّب بعد شوي." }, { status: 429 });
      }
      const full = findUserById(user.id);
      if (!verifyPassword(full, body.current)) {
        return NextResponse.json({ error: "كلمة المرور الحالية غير صحيحة." }, { status: 400 });
      }
      if (typeof body.next !== "string" || body.next.length < 8) {
        return NextResponse.json({ error: "كلمة المرور الجديدة لازم تكون ٨ أحرف على الأقل." }, { status: 400 });
      }
      changePassword(user.id, body.next, request.cookies.get(SESSION_COOKIE)?.value);
      return NextResponse.json({ ok: true });
    }

    // تسجيل الخروج من كل الأجهزة الأخرى (يبقي الجهاز الحالي).
    if (body.op === "logoutOthers") {
      const keep = request.cookies.get(SESSION_COOKIE)?.value;
      const { createHash } = await import("crypto");
      const keepHash = keep ? createHash("sha256").update(keep).digest("hex") : "";
      getDb()
        .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?")
        .run(user.id, keepHash);
      return NextResponse.json({ ok: true });
    }

    // طلب ترقية باقة — يفتح تذكرة دعم تلقائياً (إلى أن تُربط بوابة الدفع).
    if (body.op === "upgrade") {
      const plan = PLANS[body.plan];
      if (!plan || body.plan === "trial" || body.plan === "none") {
        return NextResponse.json({ error: "باقة غير معروفة." }, { status: 400 });
      }
      if (!rateLimit(`upgrade:${user.id}`, { max: 3, windowMs: 60 * 60_000 })) {
        return NextResponse.json({ error: "أرسلت طلباً قبل قليل — بنرد عليك بأقرب وقت." }, { status: 429 });
      }
      const db = getDb();
      const now = Date.now();
      const id = randomUUID().split("-")[0];
      db.prepare(
        "INSERT INTO tickets (id, user_id, subject, status, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?)"
      ).run(id, user.id, `طلب اشتراك: ${plan.label}`, now, now);
      db.prepare("INSERT INTO ticket_messages (ticket_id, sender, body, ts) VALUES (?, 'user', ?, ?)").run(
        id,
        `أرغب بالاشتراك في الباقة ${plan.label} (${plan.videos} فيديو + ${plan.credits} كردت شهرياً).`,
        now
      );
      return NextResponse.json({ ok: true, ticketId: id });
    }

    return NextResponse.json({ error: "عملية غير معروفة." }, { status: 400 });
  } catch (err) {
    console.error("[account POST]", err);
    return NextResponse.json({ error: "صار خطأ غير متوقع — حاول مرة ثانية." }, { status: 500 });
  }
}
