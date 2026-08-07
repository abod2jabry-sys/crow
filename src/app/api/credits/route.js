import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { subscriptionSummary } from "@/lib/credits";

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

// ⚠️ الخصم بطلب من العميل أُلغي عمداً.
// كان العميل يخصم ثم يستدعي المسار المكلف — فمن يستدعي المسار مباشرة ينفّذ
// العملية مجاناً، ومن يشاء يضخّم credit_ledger بطلبات خصم وهمية. الخصم الآن
// يحدث **داخل المسار الذي يصرف التكلفة** عبر chargeOrDeny (charge-server.js).
