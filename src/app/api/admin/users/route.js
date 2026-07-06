import { NextResponse } from "next/server";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PLANS } from "@/lib/credits";

export const dynamic = "force-dynamic";

// عدد مشاريع كل مالك (مسح خفيف لـ meta.json مرة واحدة).
function projectCountsByOwner() {
  const counts = {};
  const root = join(process.cwd(), "projects");
  if (!existsSync(root)) return counts;
  for (const name of readdirSync(root)) {
    if (name === "podcasts" || name === "lipsync") continue;
    try {
      const meta = JSON.parse(readFileSync(join(root, name, "meta.json"), "utf-8"));
      if (meta.ownerId) counts[meta.ownerId] = (counts[meta.ownerId] || 0) + 1;
    } catch {}
  }
  return counts;
}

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
      .all();
    const projCounts = projectCountsByOwner();
    const sessionCounts = {};
    for (const row of db
      .prepare("SELECT user_id, COUNT(*) n FROM sessions WHERE expires_at > ? GROUP BY user_id")
      .all(Date.now())) {
      sessionCounts[row.user_id] = row.n;
    }
    const mapped = users.map((u) => ({
      ...u,
      planLabel: u.plan ? PLANS[u.plan]?.label || u.plan : "—",
      projectCount: projCounts[u.id] || 0,
      sessionCount: sessionCounts[u.id] || 0,
    }));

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
    return NextResponse.json({ users: mapped, stats, plans: Object.keys(PLANS) });
  } catch (err) {
    console.error("[admin/users]", err);
    return NextResponse.json({ error: "تعذّر جلب البيانات." }, { status: 500 });
  }
}
