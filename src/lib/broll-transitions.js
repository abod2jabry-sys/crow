// Broll transition presets — applied as an OVERLAY layer that paints in the
// 0.2s window BEFORE each broll's first frame (user spec). The layer uses
// mix-blend-mode: difference so the flash interacts with what's underneath
// instead of pasting opaque pixels.
//
// Two kinds:
//   - "video"  : a short MP4/WebM in /public — drove by setting currentTime.
//   - "css"    : a fragment that paints + animates a div in real time; no
//                external asset needed. Works deterministically with seek
//                because we drive opacity / transform via `local` (0→1).
//
// The render pipeline (render-hyperframes) reuses the same metadata so the
// final video matches the live preview.

export const PRE_BROLL_SEC = 0.2; // user spec: 0.2s pre-roll
// ف٣ (طلب المستخدم): الفيديو/الفلاش فوق الأصلي بكومبوزت lighten (يضيء بدل ما
// يعكس)، وصوت فيديو الترانزيشن مسموع.
export const BLEND_MODE = "lighten";

export const TRANSITIONS = [
  {
    id: "white-flash",
    label: "وميض أبيض",
    kind: "css",
    dur: 0.32,
    // build(local) returns inline style for the painted div.
    // local ∈ [0,1] across the transition window.
    build: (local) => {
      // Bell curve: opacity peaks at local=0.7 then falls fast.
      const t = Math.max(0, Math.min(1, local));
      const peak = 0.7;
      const sigma = 0.18;
      const op = Math.exp(-Math.pow(t - peak, 2) / (2 * sigma * sigma));
      return {
        background: "radial-gradient(circle at center, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.55) 40%, rgba(255,255,255,0) 75%)",
        opacity: op,
      };
    },
  },
  {
    id: "rgb-split",
    label: "تشتت RGB",
    kind: "css",
    dur: 0.36,
    build: (local) => {
      const t = Math.max(0, Math.min(1, local));
      const shift = Math.sin(t * Math.PI) * 8; // px
      const op = Math.sin(t * Math.PI);
      // Three offset gradients to fake chromatic aberration over the difference blend.
      return {
        background: `
          linear-gradient(90deg, rgba(255,0,80,0.85) 0%, transparent 100%) ${shift}px 0 / 100% 100% no-repeat,
          linear-gradient(90deg, transparent 0%, rgba(0,255,200,0.85) 100%) ${-shift}px 0 / 100% 100% no-repeat,
          rgba(255,255,255,0.15)
        `,
        opacity: op,
      };
    },
  },
  {
    id: "glitch",
    label: "جلتش",
    kind: "css",
    dur: 0.4,
    build: (local) => {
      const t = Math.max(0, Math.min(1, local));
      // Pseudo-random horizontal slices
      const op = Math.sin(t * Math.PI);
      const slice = Math.floor(t * 12);
      const angle = (slice % 2 === 0 ? 92 : 88);
      return {
        background: `
          repeating-linear-gradient(${angle}deg, rgba(255,255,255,0.85) 0px, rgba(255,255,255,0.85) 3px, transparent 3px, transparent ${6 + (slice % 4) * 2}px),
          linear-gradient(0deg, rgba(255, 60, 120, 0.4), rgba(60, 200, 255, 0.4))
        `,
        opacity: op,
      };
    },
  },
  {
    id: "swipe",
    label: "مسح أفقي",
    kind: "css",
    dur: 0.3,
    build: (local) => {
      const t = Math.max(0, Math.min(1, local));
      // A bright bar sweeps from right to left (RTL natural direction).
      const x = 100 - t * 200; // -100% → 100% across
      return {
        background: `linear-gradient(90deg, transparent 0%, transparent ${Math.max(0, x)}%, rgba(255,255,255,0.95) ${Math.max(0, x) + 6}%, transparent ${Math.min(100, x + 18)}%, transparent 100%)`,
        opacity: 1,
      };
    },
  },
  {
    id: "light-leak",
    label: "تسرب ضوء",
    kind: "css",
    dur: 0.45,
    build: (local) => {
      const t = Math.max(0, Math.min(1, local));
      const op = Math.sin(t * Math.PI);
      const cx = 80 - t * 60; // moves diagonally
      const cy = 30 + t * 40;
      return {
        background: `radial-gradient(circle at ${cx}% ${cy}%, rgba(255,200,120,0.85) 0%, rgba(255,140,80,0.55) 18%, transparent 50%)`,
        opacity: op,
      };
    },
  },
  {
    id: "zoom-blur",
    label: "تكبير ضبابي",
    kind: "css",
    dur: 0.35,
    build: (local) => {
      const t = Math.max(0, Math.min(1, local));
      const op = Math.sin(t * Math.PI) * 0.8;
      const scale = 1 + t * 0.5;
      return {
        background: "radial-gradient(circle at center, rgba(255,255,255,0.6) 0%, rgba(255,255,255,0) 60%)",
        opacity: op,
        transform: `scale(${scale})`,
        filter: `blur(${t * 6}px)`,
      };
    },
  },
  // User-supplied transition mp4s (copied 2026-05 from ~/Downloads/ترنزشن).
  // Durations measured via ffprobe — used to schedule the entry/exit windows.
  { id: "user-fx-1",      label: "ترنزشن ١", kind: "video", src: "/user-transition-1.mp4", dur: 0.41 },
  { id: "user-fx-2",      label: "ترنزشن ٢", kind: "video", src: "/user-transition-2.mp4", dur: 0.49 },
  { id: "user-white",     label: "ترنزشن أبيض", kind: "video", src: "/user-transition-3.mp4", dur: 0.36 },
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
  return "white-flash";
}
