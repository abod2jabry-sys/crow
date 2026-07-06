import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { subscriptionSummary, spendCredits } from "@/lib/credits";

export const dynamic = "force-dynamic";

// رصيد واشتراك المستخدم الحالي. شكل الرد يحافظ على { balance } القديم
// حتى يبقى credits-client.js وكل المحرر بلا تعديل.
export async function GET(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    // الأدمن (صاحب الموقع) بلا حدود — ما يُحاسب بالكردت.
    if (user.role === "admin") {
      return NextResponse.json({
        plan: "admin", planLabel: "إدارة", status: "active",
        balance: 999999, videosUsed: 0, videosQuota: 9999,
        periodEnd: null, maxVideoMinutes: 999,
      });
    }
    return NextResponse.json(subscriptionSummary(user.id));
  } catch (err) {
    console.error("[credits GET]", err);
    return NextResponse.json({ error: "تعذّر جلب الرصيد." }, { status: 500 });
  }
}

// خصم كردت: { amount, action, projectId? } → { ok, balance, error? }
export async function POST(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    if (user.role === "admin") return NextResponse.json({ ok: true, balance: 999999 });
    const body = await request.json();
    const r = spendCredits(user.id, body.amount, String(body.action || ""), body.projectId || null);
    return NextResponse.json(r);
  } catch (err) {
    console.error("[credits POST]", err);
    return NextResponse.json({ error: "صار خطأ غير متوقع — حاول مرة ثانية." }, { status: 500 });
  }
}
