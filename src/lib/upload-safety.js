// upload-safety.js — تعقيم ما يجي من العميل قبل ما يلمس القرص أو الصدفة.
//
// لماذا: مسارا الرفع (/api/upload و /api/upload-chunked) كانا يشتقّان امتداد
// الملف من اسم الملف الذي يرسله المتصفح:
//     const ext = (fileName.split(".").pop() || "mp4").toLowerCase();
//     const inputPath = join(projectDir, `input.${ext}`);
//     await execAsync(`ffmpeg -y -i "${inputPath}" … "${mp4Path}"`);
// واسم الملف يتحكّم فيه المستخدم بالكامل، فامتداد مثل `mp4/../../data/app.db`
// يكتب خارج مجلد المشروع، و`mp4" ; rm -rf ~ ; "` يهرب من علامات الاقتباس
// داخل أمر الصدفة. الحل: قائمة سماح صارمة — أي شي خارجها يسقط لـ mp4.

/** امتدادات الفيديو المقبولة للرفع. */
export const ALLOWED_VIDEO_EXT = [
  "mp4", "mov", "m4v", "webm", "mkv", "avi", "mpeg", "mpg", "3gp", "wmv", "flv",
];

/**
 * امتداد آمن (حروف/أرقام فقط ومن قائمة السماح) من اسم ملف العميل.
 * أي شي غير معروف → "mp4" (يمرّ على ffmpeg الذي يكشف الصيغة الحقيقية بنفسه).
 */
export function safeVideoExt(fileName, fallback = "mp4") {
  const raw = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  if (!/^[a-z0-9]{1,5}$/.test(raw)) return fallback;
  return ALLOWED_VIDEO_EXT.includes(raw) ? raw : fallback;
}

/**
 * امتداد آمن من قائمة سماح مخصّصة (صوت/فيديو حسب الموضع).
 */
export function safeMediaExt(fileName, fallback, allowed) {
  const raw = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  if (!/^[a-z0-9]{1,5}$/.test(raw)) return fallback;
  return allowed.includes(raw) ? raw : fallback;
}

/**
 * اسم ملف آمن للعرض/التخزين في meta.json — بلا مسارات ولا محارف تحكّم.
 * (لا يُستعمل في بناء مسار على القرص — الامتداد وحده هو من يُستعمل.)
 */
export function safeDisplayName(fileName, fallback = "video.mp4") {
  const base = String(fileName || "")
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 200);
  return base || fallback;
}
