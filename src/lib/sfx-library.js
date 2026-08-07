// Central registry for the bundled SFX library in public/sounds/.
//
// User direction (تنظيم الساوند إفكت): the stock sounds are organized into
// category sub-folders so they're easy to browse. The rest of the app keeps
// referring to each sound by its *basename only* — `sfxPath()` maps a basename
// to its real on-disk location. That keeps old projects working: their
// audio_tracks.json still store flat names like "whoosh.wav", and they resolve
// to the new "transitions/whoosh.wav" path transparently.
//
// THIS FILE IS THE SINGLE SOURCE OF TRUTH. To add/move a sound: drop the file
// into public/sounds/<category>/ and add its basename to SFX_CATEGORIES below.

// category -> the basenames that live in public/sounds/<category>/
export const SFX_CATEGORIES = {
  risers:      ["riser.wav"],                                  // build-up under hooks
  transitions: ["whoosh.wav", "motion-in.wav", "motion-out.wav", "motion-whoosh.wav"], // scene moves
  impacts:     ["hit.wav", "hit2.mp3", "burst.wav", "caption-tick.mp3", "caption-tick3.mp3"], // impact / accent hits
  camera:      ["shutter1.wav", "shutter2.wav"],              // shutter / sign-off clicks
};

// basename -> "category/basename" (built once from SFX_CATEGORIES).
const BASENAME_TO_PATH = Object.fromEntries(
  Object.entries(SFX_CATEGORIES).flatMap(([cat, files]) =>
    files.map((f) => [f, `${cat}/${f}`])
  )
);

// Resolve a stored filename (a bare basename OR an already-categorized path)
// to its real path under /sounds/. Unknown names fall through unchanged so a
// future/manual file never silently breaks.
export function sfxPath(filename) {
  if (!filename) return filename;
  const base = filename.split("/").pop();
  return BASENAME_TO_PATH[base] || filename;
}

// Build the public URL for a library sound, encoding each path segment so the
// "/" between folder and file is preserved (encodeURIComponent on the whole
// string would turn it into %2F and 404).
export function sfxUrl(filename, baseUrl = "") {
  const path = sfxPath(filename).split("/").map(encodeURIComponent).join("/");
  return `${baseUrl}/sounds/${path}`;
}

// ───── أصوات تك الكابشن الثلاثة (خيار المستخدم) ─────
// الخيار لم يعد مفعّل/مطفأ بل **معرّف صوت**. الثلاثة بنفس المستوى (0.25) بطلب
// المستخدم — الاختلاف في الطابع لا في العلوّ.
// توافق خلفي: المشاريع القديمة تخزّن `true` ⇒ تُقرأ كـtick1.
export const CAPTION_TICK_SOUNDS = {
  tick1: { id: "tick1", file: "caption-tick.mp3",  duration: 0.31, volume: 0.25, label: "تك ١" },
  hook:  { id: "hook",  file: "hit.wav",           duration: 0.30, volume: 0.25, label: "صوت كابشن الهوك" },
  tick3: { id: "tick3", file: "caption-tick3.mp3", duration: 0.60, volume: 0.25, label: "تك ٣" },
};

// يرجع تعريف الصوت المختار، أو null إذا كان الخيار مطفأً.
export function captionTickDef(v) {
  if (!v) return null;
  const id = v === true ? "tick1" : String(v);
  return CAPTION_TICK_SOUNDS[id] || CAPTION_TICK_SOUNDS.tick1;
}

// ووش الأيقونة يبدأ قبل ظهورها بـ0.3ث (طلب المستخدم) — الصوت يمهّد للأيقونة
// بدل ما يجي بعدها.
export const ICON_WHOOSH_LEAD = 0.3;

// أوقات ووش الأيقونات — **المصدر الوحيد** الذي يقرأه الطرفان: المعاينة
// (LiveIconsOverlay) والرندر (render-hyperframes) ⇒ لا مجال لانحراف بينهما.
//
// إزالة التكديس: أيقونتان في نفس اللحظة (يحدث فعلياً — تشغيل «اقتراح الأيقونات»
// مرتين يُبقي الدفعتين بنفس الأوقات) تعطيان نسختين متراكبتين من ووش طوله ١.٧٩ث
// أي صوت مضاعف مشوّه لا ووشين. فنُبقي واحداً لكل لحظة.
const ICON_WHOOSH_MIN_GAP = 0.25;
export function iconWhooshTimes(icons) {
  const t = (icons || [])
    .map((ic) => Math.max(0, (+ic.time) - ICON_WHOOSH_LEAD))
    .filter((x) => Number.isFinite(x))
    .sort((a, b) => a - b);
  const out = [];
  for (const x of t) if (!out.length || x - out[out.length - 1] >= ICON_WHOOSH_MIN_GAP) out.push(x);
  return out;
}

// role -> file + default mix settings, used by the auto-SFX placer.
// `file` stays a basename; sfxUrl()/sfxPath() handle the folder mapping.
// النِسَب مقفولة حسب توزيع المستخدم (جلسة التوزيع):
//   shutter1 فتح الهوك ٤٠٪ · riser نهاية الهوك ٤٠٪ · hit(1) كل كلمة ٥٠٪ ·
//   hit2 الموشن الكامل ٤٠٪ · motion-in/out انتقال الموشن ٥٠٪ · whoosh ترنزشن البيرول/السبلت.
export const SFX_LIBRARY = {
  riser:     { file: "riser.wav",      duration: 3.5,  volume: 0.50 }, // نهاية الهوك — المدة الكاملة (كان 1.2 يبتره فما يوصل الذروة)
  whoosh:    { file: "whoosh.wav",     duration: 0.5,  volume: 0.30 }, // ترنزشن البيرول/السبلت فقط
  // «تك» (كان اسمها hit/hit2 — أُعيدت التسمية بطلب المستخدم لتوحيد المسمّى
  // في كل الموقع). أسماء الملفات على القرص تبقى كما هي حتى لا تنكسر مشاريع
  // محفوظة مسبقاً تشير إليها في audio_tracks.json.
  tk:        { file: "hit.wav",        duration: 0.3,  volume: 0.50 }, // تك ١ — مع كل كلمة (هوك/موشن كلمة-بكلمة)
  tk2:       { file: "hit2.mp3",       duration: 0.3,  volume: 0.40 }, // تك ٢ — الموشن الذي يظهر نصّه كاملاً مرة واحدة
  burst:     { file: "burst.wav",      duration: 0.4,  volume: 0.35 },
  shutter:   { file: "shutter1.wav",   duration: 0.3,  volume: 0.40 }, // فتح الهوك — أول ثانية
  // تك الكابشن (اختياري من الإعدادات): مع كل كلمة تظهر بالكابشن — وفي كابشن
  // الحوار مع كل جملة. غير متاح لكابشن نتفليكس. المستوى ٤٠٪ بطلب المستخدم
  // (كان ٦٠٪ فخُفّض — التك يتكرر كثيراً فالمستوى العالي يطغى على الصوت).
  // المستوى نزل ٦٠٪ → ٤٠٪ → ٢٥٪ بطلب المستخدم (التك يتكرر مع كل كلمة فيطغى بسرعة).
  captionTick: { file: "caption-tick.mp3", duration: 0.31, volume: 0.25 },
  // مع كل كلمة تظهر بالتدريج داخل قوالب الموشن (TEMPLATE_WORD_REVEAL في auto-sfx).
  // الملف = hit.wav نفسه المستعمل مع كلمات الهوك (طلب المستخدم: «استعمل الهت
  // نفسه الموجود بالهوك»)، لكنه مدخل مستقل بمستوى ٤٠٪ — فتعديل مستوى الهوك
  // (٥٠٪) أو تك الكابشن لا يغيّر هذا ولا العكس.
  motionWordTick: { file: "hit.wav", duration: 0.30, volume: 0.40 },
  // انتقالات الموشن (المدة الكاملة — القص يبتر الصوت).
  motionIn:  { file: "motion-in.wav",  duration: 5.25, volume: 0.50 },
  motionOut: { file: "motion-out.wav", duration: 6.17, volume: 0.50 },
  // ووش مربوط بقوالب موشن بعينها (TEMPLATE_SFX في auto-sfx) — لحظة اللقطة
  // الرئيسية داخل كل قالب، لا بداية النافذة. مدموج مع القالب دائماً.
  // ويُستعمل أيضاً مع ظهور كل أيقونة (ICON_WHOOSH_LEAD).
  motionWhoosh: { file: "motion-whoosh.wav", duration: 1.79, volume: 0.50 },
};

// توافق خلفي: مشاريع/طلبات قديمة تستعمل hit/hit2 — نبقيها تعمل بلا تكرار
// التعريف (نفس الكائن حرفياً) حتى لا تنفصل القيم عند أي تعديل مستقبلي.
SFX_LIBRARY.hit = SFX_LIBRARY.tk;
SFX_LIBRARY.hit2 = SFX_LIBRARY.tk2;
