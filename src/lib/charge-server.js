// charge-server.js — خصم الكردت **على السيرفر** قبل تنفيذ أي عملية مكلفة.
//
// لماذا هذا الملف موجود:
//   قبله كان الخصم كله في العميل (credits-client.js) — يعني زر الواجهة يخصم
//   ثم يستدعي الـAPI. أي أحد يفتح devtools أو curl يستدعي المسار مباشرة
//   وينفّذ العملية **بلا خصم**: توليد بيرول AI ($1 للطلب)، إعادة قص، شات…
//   كلها على حساب صاحب الموقع بلا حد. الخصم لازم يسكن حيث تُصرف التكلفة.
//
// القاعدة الآن: كل مسار يستدعي مزوّداً مدفوعاً يبدأ بـ chargeOrDeny.
//   - الاستدعاءات الداخلية (البايبلاين، internalHeaders) لا تُخصم — المستخدم
//     دفع فيديوه أصلاً من حصة الباقة.
//   - الأدمن معفي.
//   - عند عدم الكفاية: 402 برسالة ودّية (المستخدم ما يشوف تفاصيل تقنية).
//
// العميل ما عاد يخصم — يتحقق فقط من كفاية الرصيد لعرض رسالة مبكرة (UX).

import { NextResponse } from "next/server";
import { getSessionUser } from "./auth";
import { spendCredits, adjustCredits } from "./credits";
import { CREDIT_COSTS, CREDIT_ACTIONS } from "./credit-costs";
import { getInternalKey, INTERNAL_HEADER } from "./internal-key";

/**
 * يخصم كلفة العملية من صاحب الجلسة.
 * @returns {NextResponse|null} رد خطأ جاهز للإرجاع، أو null لو مسموح.
 *
 *   const denied = chargeOrDeny(request, "brollAI", projectId);
 *   if (denied) return denied;
 */
export function chargeOrDeny(request, key, projectId = null, { units = 1 } = {}) {
  // استدعاء داخلي (سيرفر → سيرفر ضمن البايبلاين) — مدفوع مسبقاً بحصة الفيديو.
  if (request.headers.get(INTERNAL_HEADER) === getInternalKey()) return null;

  const user = getSessionUser(request);
  if (!user) {
    return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
  }
  if (user.role === "admin") return null;

  const base = CREDIT_COSTS[key];
  if (!base) return null; // عملية بلا سعر معرّف — لا نمنع، لكن ننبّه بالكونسول.

  const amount = Math.max(1, Math.round(base * Math.max(1, Number(units) || 1)));
  const r = spendCredits(user.id, amount, CREDIT_ACTIONS[key] || key, projectId);
  if (!r.ok) {
    return NextResponse.json(
      { error: r.error || `رصيدك ما يكفي لهذي العملية — تحتاج ${amount} كردت.`, needCredits: amount },
      { status: 402 }
    );
  }
  return null;
}

/** استرجاع كردت خُصم لعملية فشلت قبل ما تستهلك أي تكلفة خارجية. */
export function refundQuiet(request, key, projectId = null, { units = 1 } = {}) {
  try {
    if (request.headers.get(INTERNAL_HEADER) === getInternalKey()) return;
    const user = getSessionUser(request);
    if (!user || user.role === "admin") return;
    const base = CREDIT_COSTS[key];
    if (!base) return;
    const amount = Math.max(1, Math.round(base * Math.max(1, Number(units) || 1)));
    adjustCredits(user.id, amount, `refund:${CREDIT_ACTIONS[key] || key}`);
  } catch {}
}
