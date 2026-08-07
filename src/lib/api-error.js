// api-error.js — رد خطأ موحّد للمستخدم.
//
// لماذا: ٥٦ موضعاً في المسارات كانت ترجع `err.message` الخام للمتصفح، فيظهر
// للمستخدم كلام مثل:
//   ENOENT: no such file or directory, open '/Users/…/projects/f78e/motion_codes.json'
// وهذا:
//   ١) يكسر تجربة منتج مدفوع (رسالة تقنية بالإنجليزي بلا معنى للمستخدم)،
//   ٢) يكشف بنية القرص ومسارات السيرفر وأسماء الملفات الداخلية لأي مستخدم.
//
// القاعدة: التفاصيل للوق السيرفر، والمستخدم يشوف جملة عربية واضحة.

import { NextResponse } from "next/server";

const DEFAULT_MSG = "صار خطأ غير متوقع — حاول مرة ثانية.";

/**
 * يسجّل الخطأ كاملاً بالكونسول ويرجّع رداً ودّياً بلا تفاصيل تقنية.
 * @param {string} tag   وسم للبحث في اللوق، مثل "replace-broll"
 * @param {unknown} err  الخطأ الأصلي
 * @param {string} [message] رسالة عربية أدق للحالة (اختيارية)
 * @param {number} [status]
 */
export function serverError(tag, err, message = DEFAULT_MSG, status = 500) {
  console.error(`[${tag}]`, err?.stack || err?.message || err);
  return NextResponse.json({ error: message }, { status });
}
