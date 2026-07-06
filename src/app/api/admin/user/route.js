import { NextResponse } from "next/server";
import { getSessionUser, findUserById } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { setPlan, adjustCredits, ledgerFor } from "@/lib/credits";

export const dynamic = "force-dynamic";

// عمليات الإدارة على مستخدم واحد — للأدمن فقط.
// POST { userId, op, ...args }:
//   setPlan { plan }        تفعيل/تغيير باقة (دورة جديدة كاملة)
//   adjustCredits { delta } تعديل رصيد +/-
//   ban / unban             تعطيل/تفعيل الحساب (يقتل الجلسات عند الحظر)
// GET ?userId=&ledger=1     سجل عمليات المستخدم
export async function POST(request) {
  try {
    const me = getSessionUser(request);
    if (!me || me.role !== "admin") {
      return NextResponse.json({ error: "غير مصرّح." }, { status: 403 });
    }
    const { userId, op, plan, delta } = await request.json();
    const target = findUserById(userId);
    if (!target) return NextResponse.json({ error: "المستخدم غير موجود." }, { status: 404 });
    if (target.role === "admin" && target.id !== me.id && (op === "ban" || op === "setPlan")) {
      return NextResponse.json({ error: "ما تقدر تعدّل حساب أدمن آخر." }, { status: 400 });
    }

    const db = getDb();
    if (op === "setPlan") {
      const r = setPlan(userId, plan);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
      return NextResponse.json({ ok: true });
    }
    if (op === "adjustCredits") {
      const r = adjustCredits(userId, delta);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
      return NextResponse.json({ ok: true, balance: r.balance });
    }
    if (op === "ban") {
      if (target.id === me.id) {
        return NextResponse.json({ error: "ما تقدر تحظر نفسك." }, { status: 400 });
      }
      db.prepare("UPDATE users SET banned = 1 WHERE id = ?").run(userId);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      return NextResponse.json({ ok: true });
    }
    if (op === "unban") {
      db.prepare("UPDATE users SET banned = 0 WHERE id = ?").run(userId);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "عملية غير معروفة." }, { status: 400 });
  } catch (err) {
    console.error("[admin/user POST]", err);
    return NextResponse.json({ error: "صار خطأ غير متوقع." }, { status: 500 });
  }
}

export async function GET(request) {
  try {
    const me = getSessionUser(request);
    if (!me || me.role !== "admin") {
      return NextResponse.json({ error: "غير مصرّح." }, { status: 403 });
    }
    const userId = new URL(request.url).searchParams.get("userId");
    if (!userId) return NextResponse.json({ error: "userId مطلوب." }, { status: 400 });
    return NextResponse.json({ ledger: ledgerFor(userId, 100) });
  } catch (err) {
    console.error("[admin/user GET]", err);
    return NextResponse.json({ error: "تعذّر جلب السجل." }, { status: 500 });
  }
}
