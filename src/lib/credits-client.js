"use client";
// عميل نظام الكردت — جلب الرصيد وفحص الكفاية قبل إطلاق عملية مكلفة.
//
// ⚠️ **الخصم صار على السيرفر** (src/lib/charge-server.js). العميل ما يخصم:
// الخصم في المتصفح كان يعني أن استدعاء الـAPI مباشرة ينفّذ العملية مجاناً،
// وأن فشل الشبكة يمرّر العملية بلا محاسبة. دور العميل الآن = رسالة مبكرة
// ودّية قبل الرحلة، والسيرفر هو الحَكَم.
//
// الأسعار: src/lib/credit-costs.js (مصدر واحد للطرفين).

export { CREDIT_COSTS } from "./credit-costs";

export async function getCredits() {
  try {
    const r = await fetch("/api/credits", { cache: "no-store" });
    const d = await r.json();
    return typeof d.balance === "number" ? d.balance : null;
  } catch {
    return null;
  }
}

// يُنادى بعد أي عملية خصمت على السيرفر حتى تتحدّث شارة الرصيد بالواجهة.
export async function refreshCredits() {
  const balance = await getCredits();
  if (typeof balance === "number") {
    try {
      window.dispatchEvent(new CustomEvent("credits:changed", { detail: { balance } }));
    } catch {}
  }
  return balance;
}

/**
 * فحص كفاية الرصيد قبل إطلاق العملية — **بلا خصم**.
 * يرجع { ok, balance }. عند تعذّر الجلب نسمح ونكمل: السيرفر سيرفض بنفسه
 * لو ما كفى الرصيد، فلا نمنع مستخدماً بسبب تعثّر شبكة لحظي.
 */
export async function ensureCredits(amount) {
  const balance = await getCredits();
  if (balance == null) return { ok: true, balance: null };
  return { ok: balance >= amount, balance };
}
