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
// وضع الدمج للترانزيشن = **screen** (طلب المستخدم: Composite Mode → Screen،
// نفس ما يسمّيه محرّرو الفيديو «طبقة أدجستمنت»).
// لماذا screen بالذات: المعادلة 1-(1-a)(1-b) تجعل **الأسود شفافاً تماماً**،
// فتظهر الومضة وحدها فوق المشهد. وبما أن مقاطع الترانزيشن تبدأ وتنتهي بأسود،
// صار الظهور والاختفاء يجيان من محتوى الفيديو نفسه — فاستغنينا عن تلاشي
// الـopacity الصناعي الذي كان يبهت الومضة في ذروتها.
export const TRANSITION_BLEND = "screen";
// مستوى صوت الومضة — **مصدر واحد** للمعاينة و master. كان 0.7 مكتوباً حرفياً
// في الرندر فقط، والمعاينة صامتة أصلاً.
export const TRANSITION_VOLUME = 0.7;
// السبلت: النصف العلوي يبقى ٥٠٪ (حجم الموشن كامل، بلا تصغير)، لكن يُزاح لأعلى
// بمقدار SPLIT_TOP_SHIFT_PCT — فيرتفع الموشن قليلاً ويظهر الفيديو الأصلي (المتحدث)
// أعلى (نشوف منه أكثر من فوق). يُطبّق على كل أنماط السبلت (بيرول/موشن/AI).
export const SPLIT_TOP_PCT = 50;
export const SPLIT_TOP_SHIFT_PCT = 6;

const isImage = (fn) => /\.(jpg|jpeg|png|webp|gif)$/i.test(fn || "");
export { isImage };

// مكتبة الترانزيشن — كلها فيديو معه صوته (شيلت ترانزيشن الـ CSS الصامتة بطلب
// المستخدم). المصدر الوحيد هنا؛ لا تعريفات مكررة في الرندر.
export const TRANSITION_LIB = {
  "user-white":   { kind: "video", file: "/user-transition-3.mp4", dur: 0.36 },
  "user-fx-1":    { kind: "video", file: "/user-transition-1.mp4", dur: 0.41 },
  "user-fx-2":    { kind: "video", file: "/user-transition-2.mp4", dur: 0.49 },
  "user-fx-3":    { kind: "video", file: "/user-transition-4.mp4", dur: 0.45 },
  "flash-video-1":{ kind: "video", file: "/transition1.mp4", dur: 0.45 },
  "flash-video-2":{ kind: "video", file: "/transition2.mp4", dur: 0.53 },
  "none":         { kind: "none", dur: 0 },
};

const DEFAULT_TID = "user-white";

// خطة الترانزيشن — مصدر توقيت واحد للمرئيات (هنا) والصوت (في master).
// ترانزيشن للبي رول الكامل فقط؛ السبلت بلا ترانزيشن (قاعدة المستخدم).
export function computeTransitionPlan(brolls, totalSec) {
  const out = [];
  (brolls || []).forEach((b, i) => {
    if (!b.m?.filename) return;
    if (b.m.type === "split") return;
    if (b.m.transition === "none") return;
    // ترانزيشن قديم محذوف (css) → يسقط للافتراضي الفيديوي مع صوته.
    let tid = b.m.transition || DEFAULT_TID;
    let t = TRANSITION_LIB[tid];
    if (!t || t.kind !== "video") { tid = DEFAULT_TID; t = TRANSITION_LIB[tid]; }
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
  // أي لقطات لها ومضة ترانزيشن — من **نفس** computeTransitionPlan التي تبني
  // طبقة الومضات، فلا يمكن أن يختلف الحكم بين الطبقتين. الفهرس idx هو موضع
  // اللقطة داخل list نفسها.
  const withFlash = new Set(computeTransitionPlan(list, totalSec).map((t) => t.idx));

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
      clips.push(`<div id="${wid}" style="position:absolute;top:-${SPLIT_TOP_SHIFT_PCT}%;left:0;right:0;height:${SPLIT_TOP_PCT}%;overflow:hidden;z-index:20;${initY}">${media}</div>`);
      if (slideIn) tweens.push(`tl.fromTo("#${wid}", { y: "-100%" }, { y: "0%", duration: ${FADE_SEC}, ease: "power1.out", immediateRender: false }, ${start.toFixed(3)});`);
      if (slideOut) tweens.push(`tl.to("#${wid}", { y: "-100%", duration: ${FADE_SEC}, ease: "power1.in", immediateRender: false }, ${(end - FADE_SEC).toFixed(3)});`);
    } else {
      // بي رول كامل الشاشة.
      //
      // ⚠️ مع وجود ومضة ترانزيشن: الظهور **لحظي بلا تلاشي**.
      // السبب (عطب حقيقي شخّصه المستخدم): لقطات البي رول تبدأ عادةً *بالضبط*
      // عند حدّ قصّة، فعند تلك اللحظة يقفز الفيديو الأصلي إلى مشهد آخر تماماً.
      // التلاشي (0.18ث) كان يُبقي البي رول شبه شفاف خلال القفزة، فيرى المشاهد
      // ٠.١٨ث من **اللقطة المقفوز إليها** قبل أن يغطيها البي رول — وهذا ما وُصف
      // بـ«يظهر جزء من الفيديو الأصلي بوقت مختلف والترانزيشن فوقه».
      // الومضة نفسها هي التي تخفي التغيّر، فالتلاشي زائد وضار معاً.
      // بلا ومضة (transition = none) نُبقي التلاشي — وإلا صار القطع فجّاً.
      const hasFlash = withFlash.has(i);
      clips.push(`<div id="${wid}" style="position:absolute;inset:0;overflow:hidden;z-index:20;opacity:0;">${media}</div>`);
      if (hasFlash) {
        tweens.push(`tl.set("#${wid}", { opacity: 1, immediateRender: false }, ${start.toFixed(3)});`);
        tweens.push(`tl.set("#${wid}", { opacity: 0, immediateRender: false }, ${end.toFixed(3)});`);
      } else {
        tweens.push(`tl.fromTo("#${wid}", { opacity: 0 }, { opacity: 1, duration: ${FADE_SEC}, immediateRender: false }, ${start.toFixed(3)});`);
        tweens.push(`tl.to("#${wid}", { opacity: 0, duration: ${FADE_SEC}, immediateRender: false }, ${(end - FADE_SEC).toFixed(3)});`);
      }
    }
  });

  // الترانزيشن **ليس هنا** — له طبقته المستقلة (buildTransitionParts أدناه).
  return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  ") };
}

// ───────────────────────────────────────────────────────────────────────
// طبقة الترانزيشن — **منفصلة عن طبقة البي رول عمداً**
//
// السبب (عطب حقيقي استمر طويلاً): mix-blend-mode يدمج العنصر مع خلفيته داخل
// **سياق التكديس** الخاص به فقط. ومضات الترانزيشن كانت داخل طبقة البي رول،
// وهي محبوسة في:
//     المعاينة → <iframe>  (مستند منفصل تماماً — يستحيل أن يدمج مع فيديو الأم)
//     الرندر   → <div z-index:20> (سياق تكديس مغلق فوق #cut)
// فكان الأسود في مقطع الترانزيشن يُرسم **أسود صلباً** فوق المشهد بدل أن يختفي،
// أياً كان وضع الدمج (lighten قديماً أو screen). الدمج على العنصر الداخلي عديم
// الأثر ما دامت الحاوية معزولة.
//
// الحل: الومضات في طبقة مستقلة، والدمج يُطبَّق على **حاويتها** (الـiframe في
// المعاينة، وdiv المضيف في الرندر) — فتدمج مع كل ما تحتها: الفيديو + البي رول.
// المحتوى نفسه يُبنى هنا مرّة واحدة ⇒ المعاينة == الرندر.
export function buildTransitionParts({ brolls, totalSec, mediaBase = "", muted = true }) {
  const clips = [];
  const tweens = [];
  const list = (brolls || []).filter((b) => b.m?.filename);

  computeTransitionPlan(list, totalSec).forEach((t) => {
    // الصوت — الفرق الوحيد المشروع بين الجهتين (اختلاف منصّة لا اختلاف منطق):
    //   الرندر  muted=true  → master يمكسج <audio> بنفس التوقيت والمستوى.
    //   المعاينة muted=false → ما فيه master، فمشغّل الطبقة يشغّل صوت المقطع
    //                          نفسه. بدونها كان صوت الترانزيشن غائباً تماماً
    //                          عن المحرّر رغم وجوده في الفيديو المُصدَّر.
    // المستوى واحد في الجهتين (TRANSITION_VOLUME) — وإلا سمعه المستخدم بقوّة
    // مختلفة عمّا سيُصدَّر.
    const mk = (id, at) => {
      clips.push(`<video id="${id}" class="trans" data-start="${at.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="22" data-volume="${TRANSITION_VOLUME}" src="${mediaBase}${t.file}"${muted ? " muted" : ""} playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;pointer-events:none;"></video>`);
      // بلا تلاشي: تشغيل/إطفاء لحظي — الأسود في طرفَي المقطع يعطي التدرّج
      // الطبيعي بعد أن صار الدمج فعّالاً.
      // immediateRender:false إلزامي مع tl.set، وإلا طبّق GSAP الحالة عند
      // الزمن ٠ فظهرت **كل** الومضات من أول فريم.
      tweens.push(`tl.set("#${id}", { opacity: 1, immediateRender: false }, ${at.toFixed(3)});`);
      tweens.push(`tl.set("#${id}", { opacity: 0, immediateRender: false }, ${(at + t.dur).toFixed(3)});`);
    };
    mk(`tin-${t.idx}`, t.entryStart);
    mk(`tout-${t.idx}`, t.exitStart);
  });

  return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  "), count: clips.length };
}

// غلاف الرندر: sub-composition بقالب <template> يحمّله master عبر
// data-composition-src — المحرك يسجّل timeline الطبقة ويضبط فيديوهاتها بنفسه.
// compositionId: يُمرَّر لأن الترانزيشن صار تركيبة ثانية مستقلة (trans-layer)
// بنفس البنية — والمحرك يفهرس الـtimelines بهذا المعرّف، فلو تكرّر تصادمتا.
export function buildSubCompositionHtml({ parts, totalSec, W, H, gsapSrc, compositionId = "broll-layer" }) {
  return `<template id="${compositionId}-template">
  <div data-composition-id="${compositionId}" data-width="${W}" data-height="${H}">
    ${parts.clipsHtml}
    <script src="${gsapSrc}"><\/script>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${parts.tweensJs}
      window.__timelines["${compositionId}"] = tl;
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
  // مستوى الصوت من data-volume (ومضات الترانزيشن غير المكتومة) — نفس القيمة
  // التي يستخدمها master، فما يسمع المستخدم مستوى ثم يُصدَّر مستوى آخر.
  for (const c of clips) {
    const v = parseFloat(c.el.dataset.volume);
    if (c.isVideo && !isNaN(v)) { try { c.el.volume = Math.max(0, Math.min(1, v)); } catch {} }
  }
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
