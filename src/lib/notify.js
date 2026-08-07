"use client";
// notify.js — نظام الإشعارات والحوارات الموحّد للموقع كلّه.
//
// القاعدة: **ممنوع confirm/alert/prompt المتصفح**. نوافذ المتصفح تكسر هوية
// الموقع، وتظهر بشكل مختلف على كل نظام، وتوقف الصفحة، وما تنفع على الآيباد.
// كل تأكيد أو تنبيه يطلع من داخل الموقع نفسه بنفس الستايل.
//
// الاستعمال (من أي مكوّن عميل):
//   import { notify } from "@/lib/notify";
//   notify.success("تم الحفظ");
//   if (await notify.confirm({ title: "حذف المشروع؟", danger: true })) { ... }
//   const name = await notify.prompt({ title: "اسم جديد", defaultValue: old });
//
// المكوّن <Notifications /> في layout هو الوحيد الذي يرسم — مثبَّت مرّة واحدة.

let listener = null;
const pending = []; // أحداث وصلت قبل ما يُركّب المكوّن (تحميل أول) — لا تضيع

function emit(event) {
  if (listener) listener(event);
  else pending.push(event);
}

/** يستدعيه <Notifications /> عند التركيب. يرجع دالة إلغاء. */
export function registerNotifier(fn) {
  listener = fn;
  while (pending.length) fn(pending.shift());
  return () => { if (listener === fn) listener = null; };
}

const toast = (type, message, duration) =>
  emit({ kind: "toast", type, message: String(message ?? ""), duration });

export const notify = {
  success: (m, d = 3200) => toast("success", m, d),
  error: (m, d = 5000) => toast("error", m, d),
  info: (m, d = 3200) => toast("info", m, d),
  warning: (m, d = 4200) => toast("warning", m, d),

  /**
   * تأكيد داخل الموقع. يرجع Promise<boolean>.
   * danger: true يصبغ زر التأكيد بالأحمر (حذف / لا رجعة).
   */
  confirm({ title, message = "", confirmText = "تأكيد", cancelText = "إلغاء", danger = false } = {}) {
    return new Promise((resolve) => {
      emit({ kind: "dialog", mode: "confirm", title, message, confirmText, cancelText, danger, resolve });
    });
  },

  /** إدخال نص داخل الموقع. يرجع Promise<string|null> (null = إلغاء). */
  prompt({ title, message = "", defaultValue = "", placeholder = "", confirmText = "حفظ", cancelText = "إلغاء" } = {}) {
    return new Promise((resolve) => {
      emit({ kind: "dialog", mode: "prompt", title, message, defaultValue, placeholder, confirmText, cancelText, resolve });
    });
  },
};

export default notify;
