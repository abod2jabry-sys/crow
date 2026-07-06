// نظام الاشتراكات والكردت لكل مستخدم (سيرفر فقط).
// المرجع التجاري: تسعير-التكاليف.md §٤٫٥ — ١ كردت = $0.01.
// الأسعار للعميل في src/lib/credits-client.js (CREDIT_COSTS) — عدّل الاثنين معاً.
//
// دورة الباقة ٣٠ يوم: عند انتهائها تصير status=expired ويتوقف الخصم
// والفيديوهات حتى تفعيل جديد (يدوي من الإدارة الآن، Paddle webhook لاحقاً).
// لا تجديد تلقائي بلا دفع.
import { getDb } from "./db.js";

export const PLANS = {
  trial: { label: "تجريبية", videos: 1, credits: 30, maxVideoMinutes: 10 },
  basic: { label: "الأساسية", videos: 10, credits: 300, maxVideoMinutes: 10 },
  pro: { label: "الاحترافية", videos: 15, credits: 500, maxVideoMinutes: 10 },
  none: { label: "بلا باقة", videos: 0, credits: 0, maxVideoMinutes: 10 },
};

const PERIOD_MS = 30 * 86400_000;

function log(userId, action, amount, balance, projectId = null) {
  getDb()
    .prepare(
      "INSERT INTO credit_ledger (user_id, ts, action, amount, balance, project_id) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .run(userId, Date.now(), action, amount, balance, projectId);
}

// يضمن وجود صف اشتراك (الحساب الجديد يبدأ trial) ويحدّث انتهاء الدورة.
export function getSubscription(userId) {
  const db = getDb();
  let sub = db.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId);
  if (!sub) {
    const p = PLANS.trial;
    const now = Date.now();
    db.prepare(
      `INSERT INTO subscriptions (user_id, plan, status, videos_quota, videos_used,
         credits_quota, credits_balance, period_start, period_end, updated_at)
       VALUES (?, 'trial', 'active', ?, 0, ?, ?, ?, ?, ?)`
    ).run(userId, p.videos, p.credits, p.credits, now, now + PERIOD_MS, now);
    sub = db.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId);
    log(userId, "trial-start", sub.credits_balance, sub.credits_balance);
  }
  if (sub.status === "active" && sub.period_end < Date.now()) {
    db.prepare("UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE user_id = ?").run(
      Date.now(),
      userId
    );
    sub.status = "expired";
  }
  return sub;
}

export function subscriptionSummary(userId) {
  const s = getSubscription(userId);
  return {
    plan: s.plan,
    planLabel: PLANS[s.plan]?.label || s.plan,
    status: s.status,
    balance: s.credits_balance,
    videosUsed: s.videos_used,
    videosQuota: s.videos_quota,
    periodEnd: s.period_end,
    maxVideoMinutes: PLANS[s.plan]?.maxVideoMinutes ?? 10,
  };
}

// خصم كردت. يرجع { ok, balance, error? } — بلا خصم عند الرفض.
export function spendCredits(userId, amount, action, projectId = null) {
  amount = Math.floor(Number(amount));
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "قيمة غير صالحة." };
  const db = getDb();
  const tx = db.transaction(() => {
    const s = getSubscription(userId);
    if (s.status !== "active") {
      return { ok: false, balance: s.credits_balance, error: "انتهت باقتك — جدّد اشتراكك للاستمرار." };
    }
    if (s.credits_balance < amount) {
      return { ok: false, balance: s.credits_balance, error: "رصيد الكردت ما يكفي لهالعملية." };
    }
    const balance = s.credits_balance - amount;
    db.prepare("UPDATE subscriptions SET credits_balance = ?, updated_at = ? WHERE user_id = ?").run(
      balance,
      Date.now(),
      userId
    );
    log(userId, action || "spend", -amount, balance, projectId);
    return { ok: true, balance };
  });
  return tx();
}

// خصم فيديو واحد من حصة الشهر + فحص المدة. يرجع { ok, error? }.
export function chargeVideo(userId, durationSec = 0, projectId = null) {
  const db = getDb();
  const tx = db.transaction(() => {
    const s = getSubscription(userId);
    if (s.status !== "active") {
      return { ok: false, error: "انتهت باقتك — جدّد اشتراكك لمعالجة فيديو جديد." };
    }
    const maxMin = PLANS[s.plan]?.maxVideoMinutes ?? 10;
    // سماحية ٥٪ حتى ما يرتد فيديو ١٠:١٥ بسبب ثوانٍ زايدة.
    if (durationSec > maxMin * 60 * 1.05) {
      return { ok: false, error: `باقتك تدعم فيديو حتى ${maxMin} دقائق — هذا الفيديو أطول.` };
    }
    if (s.videos_used >= s.videos_quota) {
      return { ok: false, error: "خلّصت فيديوهات الشهر في باقتك." };
    }
    db.prepare(
      "UPDATE subscriptions SET videos_used = videos_used + 1, updated_at = ? WHERE user_id = ?"
    ).run(Date.now(), userId);
    log(userId, "video", 0, s.credits_balance, projectId);
    return { ok: true, videosUsed: s.videos_used + 1, videosQuota: s.videos_quota };
  });
  return tx();
}

// ---------- عمليات الإدارة ----------

// تفعيل/تغيير باقة: دورة جديدة كاملة من الآن.
export function setPlan(userId, plan) {
  const p = PLANS[plan];
  if (!p) return { ok: false, error: "باقة غير معروفة" };
  const now = Date.now();
  getDb()
    .prepare(
      `INSERT INTO subscriptions (user_id, plan, status, videos_quota, videos_used,
         credits_quota, credits_balance, period_start, period_end, updated_at)
       VALUES (@u, @plan, 'active', @vq, 0, @cq, @cb, @ps, @pe, @up)
       ON CONFLICT(user_id) DO UPDATE SET
         plan=@plan, status='active', videos_quota=@vq, videos_used=0,
         credits_quota=@cq, credits_balance=@cb, period_start=@ps, period_end=@pe, updated_at=@up`
    )
    .run({ u: userId, plan, vq: p.videos, cq: p.credits, cb: p.credits, ps: now, pe: now + PERIOD_MS, up: now });
  log(userId, `plan:${plan}`, p.credits, p.credits);
  return { ok: true };
}

// تعديل رصيد يدوي (+/-). ما ينزل تحت الصفر.
export function adjustCredits(userId, delta, note = "admin-adjust") {
  delta = Math.floor(Number(delta));
  if (!Number.isFinite(delta) || delta === 0) return { ok: false, error: "قيمة غير صالحة" };
  const db = getDb();
  const tx = db.transaction(() => {
    const s = getSubscription(userId);
    const balance = Math.max(0, s.credits_balance + delta);
    db.prepare("UPDATE subscriptions SET credits_balance = ?, updated_at = ? WHERE user_id = ?").run(
      balance,
      Date.now(),
      userId
    );
    log(userId, note, balance - s.credits_balance, balance);
    return { ok: true, balance };
  });
  return tx();
}

export function ledgerFor(userId, limit = 100) {
  return getDb()
    .prepare("SELECT ts, action, amount, balance, project_id FROM credit_ledger WHERE user_id = ? ORDER BY ts DESC LIMIT ?")
    .all(userId, limit);
}
