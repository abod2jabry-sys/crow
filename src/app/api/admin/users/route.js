import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PLANS } from "@/lib/credits";

export const dynamic = "force-dynamic";

// قائمة المستخدمين مع اشتراكاتهم + إحصائيات عامة — للأدمن فقط.
export async function GET(request) {
  try {
    const me = getSessionUser(request);
    if (!me || me.role !== "admin") {
      return NextResponse.json({ error: "غير مصرّح." }, { status: 403 });
    }
    const db = getDb();
    const users = db
      .prepare(
        `SELECT u.id, u.email, u.name, u.role, u.banned, u.created_at, u.last_login_at,
                s.plan, s.status, s.videos_used, s.videos_quota,
                s.credits_balance, s.credits_quota, s.period_end
         FROM users u LEFT JOIN subscriptions s ON s.user_id = u.id
         ORDER BY u.created_at DESC`
      )
      .all()
      .map((u) => ({ ...u, planLabel: u.plan ? PLANS[u.plan]?.label || u.plan : "—" }));

    const monthStart = Date.now() - 30 * 86400_000;
    const stats = {
      totalUsers: users.length,
      activeSubs: users.filter((u) => u.status === "active" && u.plan !== "trial").length,
      trialUsers: users.filter((u) => u.plan === "trial" && u.status === "active").length,
      banned: users.filter((u) => u.banned).length,
      creditsSpent30d:
        db
          .prepare("SELECT COALESCE(SUM(-amount), 0) n FROM credit_ledger WHERE amount < 0 AND ts > ?")
          .get(monthStart).n,
      videos30d: db
        .prepare("SELECT COUNT(*) n FROM credit_ledger WHERE action = 'video' AND ts > ?")
        .get(monthStart).n,
    };
    return NextResponse.json({ users, stats, plans: Object.keys(PLANS) });
  } catch (err) {
    console.error("[admin/users]", err);
    return NextResponse.json({ error: "تعذّر جلب البيانات." }, { status: 500 });
  }
}
