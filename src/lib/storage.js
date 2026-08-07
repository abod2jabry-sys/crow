// storage.js — المصدر الوحيد لمكان ملفات المشاريع على القرص.
//
// لماذا يوجد هذا الملف (قرار السيرفر — SERVER-DECISION-LOG.md §10):
// خادم الرندر الثاني لن يرى المشاريع لو كانت على "قرص هذا الخادم" المحلي.
// قبل هذا الملف كان جذر المشاريع مكتوباً حرفياً داخل ٦٩ ملفاً — أي نقل
// لتخزين مشترك (NFS / S3 / R2) كان يعني تعديل ٦٩ ملفاً، والمخاطرة بأن يبقى
// مسار واحد منسيّاً على القرص المحلي (= مشاريع تختفي عشوائياً بين الخوادم).
//
// الآن: كل المسارات تمرّ من هنا، فالانتقال لتخزين مشترك = متغيّر بيئة واحد
// (أو هذا الملف وحده يُستبدل بمحوّل S3 لاحقاً).
//
// PROJECTS_DIR:
//   - غير مضبوط (الافتراضي)  → مجلّد projects بجانب الكود؛ سلوك مطابق للسابق حرفياً.
//   - مسار مطلق             → يُستخدم كما هو (مثال: /mnt/shared/projects على NFS).
//   - مسار نسبي             → يُحسب من جذر المشروع.

import { join, isAbsolute } from "path";

const configured = (process.env.PROJECTS_DIR || "").trim();

/** جذر كل ملفات المشاريع. لا تبنِ هذا المسار يدوياً في أي مكان آخر. */
export const PROJECTS_ROOT = configured
  ? (isAbsolute(configured) ? configured : join(process.cwd(), configured))
  : join(process.cwd(), "projects");

/** مجلّد مشروع محرّر عادي. */
export const projectDir = (id) => join(PROJECTS_ROOT, String(id));

/** مجلّد حلقة بودكاست. */
export const podcastDir = (id) => join(PROJECTS_ROOT, "podcasts", String(id));

/** مجلّد مشروع لبسنق. */
export const lipsyncDir = (id) => join(PROJECTS_ROOT, "lipsync", String(id));
