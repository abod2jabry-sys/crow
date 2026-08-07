// Broll transition presets — applied as an OVERLAY layer that paints in the
// 0.2s window BEFORE each broll's first frame (user spec). The layer uses
// mix-blend-mode: lighten so the flash lights up what's underneath.
//
// كل الترانزيشن الآن من نوع "video": مقطع MP4 قصير في /public يُقاد بضبط
// currentTime، **ومعه صوته** (المستخدم شال ترانزيشن الـ CSS الصامتة — كانت
// تكراراً بلا صوت — وأبقى فقط ترانزيشن الفيديو التي تحمل صوتها). الرندر
// (render-hyperframes) يعيد استخدام نفس البيانات فيطابق الفيديو النهائي المعاينة.

export const PRE_BROLL_SEC = 0.2; // user spec: 0.2s pre-roll
// ⚠️ وضع الدمج **لا يُعرَّف هنا**. المصدر الوحيد الذي يرسم الومضات فعلياً هو
// TRANSITION_BLEND في src/lib/broll-layer.js (المعاينة والرندر معاً).
// كان هنا BLEND_MODE = "lighten" نسخة ميتة لا يستوردها أحد — حُذفت لأن بقاءها
// يعني أن أي تعديل عليها يبدو ساري المفعول وهو ليس كذلك.

export const TRANSITIONS = [
  // User-supplied transition mp4s (copied 2026-05 from ~/Downloads/ترنزشن).
  // Durations measured via ffprobe — used to schedule the entry/exit windows.
  { id: "user-white",     label: "ترنزشن أبيض", kind: "video", src: "/user-transition-3.mp4", dur: 0.36 },
  { id: "user-fx-1",      label: "ترنزشن ١", kind: "video", src: "/user-transition-1.mp4", dur: 0.41 },
  { id: "user-fx-2",      label: "ترنزشن ٢", kind: "video", src: "/user-transition-2.mp4", dur: 0.49 },
  { id: "user-fx-3",      label: "ترنزشن ٣", kind: "video", src: "/user-transition-4.mp4", dur: 0.45 },
  // Legacy: keep the original two video-based flashes selectable.
  { id: "flash-video-1", label: "ومضة فيديو ١", kind: "video", src: "/transition1.mp4", dur: 0.45 },
  { id: "flash-video-2", label: "ومضة فيديو ٢", kind: "video", src: "/transition2.mp4", dur: 0.53 },
  { id: "none", label: "بدون", kind: "none", dur: 0 },
];

export function getTransition(id) {
  return TRANSITIONS.find(t => t.id === id) || TRANSITIONS[0];
}

export function defaultTransitionId() {
  return "user-white";
}
