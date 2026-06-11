// طبقة البي رول/السبلت الموحّدة — "بنفس طريقة الموشن" (طلب المستخدم).
//
// المبدأ: منطق عرض البي رول (أي لقطة، متى، أي تخطيط، أي حركة) يُبنى **هنا
// فقط** كـ HTML واحد. المعاينة تعرضه في iframe seek-driven، والرندر يحمّله
// كـ sub-composition أصلية عبر data-composition-src — فمحرّك HyperFrames
// يضبط فيديوهاته فريم-بفريم بنفسه (clips من الدرجة الأولى، لا autoplay/loop
// داخل div مؤقّت كما كان — وهو ما سبّب اختلاف الرندر عن المعاينة سابقاً).
// نفس الملف في الجهتين ⇒ يستحيل أن تختلف اللقطات أو توقيتها أو حركتها.
//
// المستهلكون:
//   - /api/project/broll-layer  (GET)  → buildPreviewHtml  (معاينة المحرر)
//   - render-hyperframes        (POST) → buildSubCompositionHtml (الرندر)
// كلاهما يبني من نفس computeOverlayPlan + نفس buildLayerParts.

export const FADE_SEC = 0.18;          // نافذة دخول/خروج البي رول والسبلت
export const PRE_BROLL_SEC = 0.2;      // وميض الترانزيشن يبدأ قبل اللقطة
export const TRANSITION_BLEND = "lighten";

const isImage = (fn) => /\.(jpg|jpeg|png|webp|gif)$/i.test(fn || "");
export { isImage };

// مكتبة الترانزيشن — نفس قيم render-hyperframes السابقة (مصدرها الآن هنا فقط).
export const TRANSITION_LIB = {
  "white-flash":  { kind: "css", dur: 0.32 },
  "rgb-split":    { kind: "css", dur: 0.36 },
  "glitch":       { kind: "css", dur: 0.4 },
  "swipe":        { kind: "css", dur: 0.3 },
  "light-leak":   { kind: "css", dur: 0.45 },
  "zoom-blur":    { kind: "css", dur: 0.35 },
  "user-fx-1":    { kind: "video", file: "/user-transition-1.mp4", dur: 0.41 },
  "user-fx-2":    { kind: "video", file: "/user-transition-2.mp4", dur: 0.49 },
  "user-white":   { kind: "video", file: "/user-transition-3.mp4", dur: 0.36 },
  "user-fx-3":    { kind: "video", file: "/user-transition-4.mp4", dur: 0.45 },
  "flash-video-1":{ kind: "video", file: "/transition1.mp4", dur: 0.45 },
  "flash-video-2":{ kind: "video", file: "/transition2.mp4", dur: 0.53 },
  "none":         { kind: "none", dur: 0 },
};

export const TRANSITION_BG = {
  "white-flash": "radial-gradient(circle at center, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.55) 40%, rgba(255,255,255,0) 75%)",
  "rgb-split":   "linear-gradient(90deg, rgba(255,0,80,0.85) 0%, transparent 50%, rgba(0,255,200,0.85) 100%)",
  "glitch":      "repeating-linear-gradient(92deg, rgba(255,255,255,0.85) 0px, rgba(255,255,255,0.85) 3px, transparent 3px, transparent 8px), linear-gradient(0deg, rgba(255,60,120,0.4), rgba(60,200,255,0.4))",
  "swipe":       "linear-gradient(90deg, transparent 30%, rgba(255,255,255,0.95) 50%, transparent 70%)",
  "light-leak":  "radial-gradient(circle at 60% 50%, rgba(255,200,120,0.85) 0%, rgba(255,140,80,0.55) 18%, transparent 50%)",
  "zoom-blur":   "radial-gradient(circle at center, rgba(255,255,255,0.6) 0%, rgba(255,255,255,0) 60%)",
};

// خطة الترانزيشن — مصدر توقيت واحد للمرئيات (هنا) والصوت (في master).
// ترانزيشن للبي رول الكامل فقط؛ السبلت بلا ترانزيشن (قاعدة المستخدم).
export function computeTransitionPlan(brolls, totalSec) {
  const out = [];
  (brolls || []).forEach((b, i) => {
    if (!b.m?.filename) return;
    if (b.m.type === "split") return;
    if (b.m.transition === "none") return;
    const tid = b.m.transition || (["white-flash", "rgb-split"][i % 2]);
    const t = TRANSITION_LIB[tid] || TRANSITION_LIB["white-flash"];
    if (t.kind === "none") return;
    const entryStart = Math.max(0, b.startSec - PRE_BROLL_SEC);
    const exitStart = Math.max(0, b.endSec - t.dur * 0.5);
    out.push({ idx: i, tid, kind: t.kind, file: t.file, dur: t.dur, entryStart, exitStart });
  });
  return out;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// قلب الطبقة: clips + tweens. تُبنى مرة واحدة وتُغلَّف للمعاينة أو للرندر.
// brolls: مخرجات computeOverlayPlan({allSplit}).brolls — نفسها في الجهتين.
export function buildLayerParts({ projectId, brolls, totalSec, mediaBase = "" }) {
  const fileUrl = (fn) => `${mediaBase}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(fn)}`;
  const SPLIT_MERGE_GAP = 0.35; // سبلتان فجوتهما ≤ هذا = سلسلة واحدة (ثابت بينهما)
  const clips = [];
  const tweens = [];

  const list = (brolls || []).filter((b) => b.m?.filename);
  const splitsAll = list.filter((b) => b.m.type === "split");

  list.forEach((b, i) => {
    const m = b.m;
    const start = b.startSec, end = b.endSec, dur = end - start;
    const src = fileUrl(m.filename);
    const img = isImage(m.filename);
    const isSplit = m.type === "split";
    const wid = `bw-${i}`;           // الغلاف (غير مؤقّت — للتخطيط والحركة)
    const cid = `bc-${i}`;           // الوسيط المؤقّت (HF يملك ظهوره وضبطه)

    // تحويل المستخدم (سحب/تكبير من لوحة التحويل) على الوسيط نفسه.
    const tf = m.transform || {};
    const scale = tf.scale ?? 1, ox = tf.offsetX ?? 0, oy = tf.offsetY ?? 0, rot = tf.rotate ?? 0;
    const userT = (scale === 1 && ox === 0 && oy === 0 && rot === 0)
      ? "" : `transform:translate(${ox}%,${oy}%) scale(${scale}) rotate(${rot}deg);transform-origin:center;`;
    const mediaStyle = `width:100%;height:100%;object-fit:cover;${userT}`;

    // قاعدة HF: الفيديو clip من الدرجة الأولى (data-start/duration عليه هو)،
    // داخل غلاف **غير مؤقّت** للتخطيط — فالمحرك يضبط فريماته بدقة في الرندر.
    const media = img
      ? `<img id="${cid}" data-start="${start.toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="${10 + (i % 2)}" src="${src}" style="${mediaStyle}" alt="" />`
      : `<video id="${cid}" data-start="${start.toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="${10 + (i % 2)}" src="${src}" muted playsinline style="${mediaStyle}"></video>`;

    if (isSplit) {
      // سلاسل السبلت: انزلاق دخولاً فقط عند بداية سلسلة، وخروجاً فقط عند
      // نهايتها (وليست نهاية الفيديو). الملتصق من الجهتين ثابت تماماً.
      const isHookSplit = start < 0.5;
      const hasPrevAdj = splitsAll.some((o) => o !== b && (start - o.endSec) >= -0.05 && (start - o.endSec) <= SPLIT_MERGE_GAP);
      const hasNextAdj = splitsAll.some((o) => o !== b && (o.startSec - end) >= -0.05 && (o.startSec - end) <= SPLIT_MERGE_GAP);
      const slideIn = !isHookSplit && !hasPrevAdj;
      const slideOut = !hasNextAdj && end < totalSec - 0.1;
      const initY = slideIn ? "transform:translateY(-100%);" : "";
      clips.push(`<div id="${wid}" style="position:absolute;top:0;left:0;right:0;height:50%;overflow:hidden;z-index:20;${initY}">${media}</div>`);
      if (slideIn) tweens.push(`tl.fromTo("#${wid}", { y: "-100%" }, { y: "0%", duration: ${FADE_SEC}, ease: "power1.out", immediateRender: false }, ${start.toFixed(3)});`);
      if (slideOut) tweens.push(`tl.to("#${wid}", { y: "-100%", duration: ${FADE_SEC}, ease: "power1.in", immediateRender: false }, ${(end - FADE_SEC).toFixed(3)});`);
    } else {
      // بي رول كامل الشاشة: ظهور/اختفاء fade على الغلاف.
      clips.push(`<div id="${wid}" style="position:absolute;inset:0;overflow:hidden;z-index:20;opacity:0;">${media}</div>`);
      tweens.push(`tl.fromTo("#${wid}", { opacity: 0 }, { opacity: 1, duration: ${FADE_SEC}, immediateRender: false }, ${start.toFixed(3)});`);
      tweens.push(`tl.to("#${wid}", { opacity: 0, duration: ${FADE_SEC}, immediateRender: false }, ${(end - FADE_SEC).toFixed(3)});`);
    }
  });

  // ومضات الترانزيشن (مرئيات فقط — الصوت يبقى في master للمكساج).
  const trans = computeTransitionPlan(list, totalSec);
  trans.forEach((t) => {
    const mk = (id, at) => {
      if (t.kind === "video") {
        clips.push(`<video id="${id}" class="trans" data-start="${at.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="22" src="${mediaBase}${t.file}" muted playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;mix-blend-mode:${TRANSITION_BLEND};z-index:22;pointer-events:none;"></video>`);
        tweens.push(`tl.to("#${id}", { opacity: 1, duration: ${(t.dur * 0.5).toFixed(3)}, ease: "power2.in", immediateRender: false }, ${at.toFixed(3)});`);
        tweens.push(`tl.to("#${id}", { opacity: 0, duration: ${(t.dur * 0.5).toFixed(3)}, ease: "power2.out", immediateRender: false }, ${(at + t.dur * 0.5).toFixed(3)});`);
      } else {
        const bg = TRANSITION_BG[t.tid] || TRANSITION_BG["white-flash"];
        clips.push(`<div id="${id}" class="trans" data-start="${at.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="22" style="position:absolute;inset:0;background:${bg};opacity:0;mix-blend-mode:${TRANSITION_BLEND};z-index:22;pointer-events:none;"></div>`);
        tweens.push(`tl.to("#${id}", { opacity: 1, duration: ${(t.dur * 0.7).toFixed(3)}, ease: "power2.in", immediateRender: false }, ${at.toFixed(3)});`);
        tweens.push(`tl.to("#${id}", { opacity: 0, duration: ${(t.dur * 0.3).toFixed(3)}, ease: "power2.out", immediateRender: false }, ${(at + t.dur * 0.7).toFixed(3)});`);
      }
    };
    mk(`tin-${t.idx}`, t.entryStart);
    mk(`tout-${t.idx}`, t.exitStart);
  });

  return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  ") };
}

// غلاف الرندر: sub-composition بقالب <template> يحمّله master عبر
// data-composition-src — المحرك يسجّل timeline الطبقة ويضبط فيديوهاتها بنفسه.
export function buildSubCompositionHtml({ parts, totalSec, W, H, gsapSrc }) {
  return `<template id="broll-layer-template">
  <div data-composition-id="broll-layer" data-width="${W}" data-height="${H}">
    ${parts.clipsHtml}
    <script src="${gsapSrc}"><\/script>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${parts.tweensJs}
      window.__timelines["broll-layer"] = tl;
    <\/script>
  </div>
</template>
`;
}

// غلاف المعاينة: صفحة مستقلة بنفس الـ clips/tweens + مشغّل صغير seek-driven:
// يضبط ظهور كل clip حسب نافذته، ويزامن فيديوهاته مع زمن التايم لاين، ويشغّلها
// أثناء التشغيل (بلا صوت). المحتوى مطابق بايت-ببايت لمحتوى الرندر — المختلف
// فقط آلية القيادة (المحرك بالرندر / هذا المشغّل بالمعاينة).
export function buildPreviewHtml({ parts, totalSec, W, H, gsapSrc }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
  #root { position: absolute; inset: 0; }
  [data-start] { visibility: hidden; }
</style>
<script src="${gsapSrc}"></script>
</head>
<body>
<div id="root">
${parts.clipsHtml}
</div>
<script>
  const tl = gsap.timeline({ paused: true });
  ${parts.tweensJs}

  // مشغّل المعاينة — نافذة كل clip من data-start/data-duration (نفس قيم الرندر).
  const clips = Array.from(document.querySelectorAll("[data-start]")).map((el) => ({
    el,
    start: parseFloat(el.dataset.start) || 0,
    dur: parseFloat(el.dataset.duration) || 0,
    isVideo: el.tagName === "VIDEO",
  }));
  let playing = false;
  function applySeek(t) {
    tl.seek(Math.max(0, Math.min(${totalSec.toFixed(3)}, t)), false);
    tl.pause();
    for (const c of clips) {
      const local = t - c.start;
      const inside = local >= 0 && local < c.dur;
      c.el.style.visibility = inside ? "visible" : "hidden";
      if (!c.isVideo) continue;
      if (inside) {
        const want = Math.max(0, local);
        if (Math.abs((c.el.currentTime || 0) - want) > 0.15) {
          try { c.el.currentTime = want; } catch {}
        }
        if (playing && c.el.paused) c.el.play().catch(() => {});
        if (!playing && !c.el.paused) c.el.pause();
      } else if (!c.el.paused) c.el.pause();
    }
  }
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "seek") applySeek(m.time);
    else if (m.type === "play") { playing = true; applySeek(m.time ?? tl.time()); }
    else if (m.type === "pause") { playing = false; applySeek(m.time ?? tl.time()); }
  });
  if (window.parent !== window) window.parent.postMessage({ type: "hf-ready", layer: "broll" }, "*");
  applySeek(0);
</script>
</body>
</html>
`;
}
