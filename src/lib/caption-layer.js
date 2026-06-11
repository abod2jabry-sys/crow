// بند ١: طبقة الكابشن الموحّدة — نفس نمط طبقة البي رول (broll-layer.js).
//
// القرار (المستخدم): نسخة المعاينة (LiveCaptionsOverlay) هي المصدر — الرندر
// يتبعها حرفياً. كل منطق الكابشن (التقسيم، النوافذ، الأحجام بالـ cqh، الحركة)
// يُبنى **هنا فقط** كـ HTML واحد:
//   - المعاينة: /api/project/caption-layer (GET) → buildCaptionPreviewHtml
//     يُعرض في iframe seek-driven داخل LiveCaptionsOverlay.
//   - الرندر: render-hyperframes يكتب caption-layer.html (sub-composition عبر
//     data-composition-src) → buildCaptionSubCompositionHtml.
// نفس الوحدات (cqh/cqw + container-type:size) في الجهتين ⇒ نفس الشكل تماماً.
//
// الأنماط المغطاة: creator · hook (لوك 1/2) · wordbyword · netflix · dialogue.
// الهوكات الخاصة (لوك ٣ شاشة سوداء، لوك ٤ متراكم، critical moment) لها
// أوفرلاياتها خارج هذه الطبقة (تُترك كما هي — قرار الخطة).
//
// الحركة: tweens GSAP على CSS variables (--ty/--tx/--o/--b/--s) حتى تبقى
// القيم بوحدات cqh/cqw حرفياً في الجهتين (GSAP لا يفهم cqh في transform مباشرة).

import { computeOverlayPlan } from "@/lib/overlay-timing";
import { buildDialogueLines } from "@/lib/dialogue-pairs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const EMPH_REGEX = /^[\d٠-٩]+$|[!؟?]$/;
const isEmphasized = (w) => EMPH_REGEX.test((w || "").trim());

const SHADOW = "0 4px 24px rgba(0,0,0,0.85), 0 2px 8px rgba(0,0,0,0.6)";

// ───── إسقاط الكابشن (مطابق لـ projectCaption في المعاينة) ─────
// captions.json أصلاً بوقت الإخراج — نمرّرها كما هي.
export function projectCaption(cap) {
  if (cap.endTime == null || cap.startTime == null) return null;
  const words = (cap.words || []).map((w) => ({
    content: w.text || w.content,
    outStart: w.globalStart ?? w.startTime ?? cap.startTime,
    outEnd: w.globalEnd ?? w.endTime ?? cap.endTime,
  }));
  return { text: cap.text, outStart: cap.startTime, outEnd: cap.endTime, words };
}

// ───── splitIntoSubLines — النسخة الموحّدة (منطق المعاينة حرفياً) ─────
// حد ٤ كلمات صارم + قواعد نهاية الجملة/الفاصلة/الوقفة + جسر الفجوات الصغيرة.
export function splitIntoSubLines(cap, maxWords = 4) {
  const words = cap.words || [];
  if (words.length === 0) return [cap];
  const isSentenceEnd = (t) => /[؟?!.؛]$/.test(t || "");
  const isSoftBreak = (t) => /[،,]$/.test(t || "");
  const out = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    out.push({
      text: buf.map((w) => w.content).join(" "),
      outStart: buf[0].outStart,
      outEnd: buf[buf.length - 1].outEnd,
      words: [...buf],
    });
    buf = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    buf.push(w);
    if (isSentenceEnd(w.content)) { flush(); continue; }
    if (isSoftBreak(w.content) && buf.length >= 2 && words.length - i - 1 >= 2) { flush(); continue; }
    if (next && next.outStart - w.outEnd >= 0.25 && buf.length >= 2) { flush(); continue; }
    if (buf.length >= maxWords) flush();
  }
  flush();
  // Bridge tiny gaps + cap final — نفس قيم المعاينة.
  const MAX_BRIDGE = 0.25, TAIL_PAD = 0.08;
  for (let j = 0; j < out.length - 1; j++) {
    const gap = out[j + 1].outStart - out[j].outEnd;
    if (gap > 0 && gap < MAX_BRIDGE) out[j].outEnd = out[j + 1].outStart;
    else if (gap > 0) out[j].outEnd = out[j].outEnd + TAIL_PAD;
  }
  if (out.length) {
    const last = out[out.length - 1];
    last.outEnd = Math.min(cap.outEnd ?? last.outEnd + TAIL_PAD, last.outEnd + TAIL_PAD);
  }
  return out;
}

// أوقات كلمات الهوك (لوك 1/2) — مصدر توقيت واحد لمرئيات الطبقة ولأصوات hit
// في master (الرندر) وفي مشغّل المعاينة.
export function computeHookHits({ captions, noHook, hookStyle, captionStyle }) {
  if (noHook || captionStyle === "dialogue") return [];
  if (hookStyle === 3 || hookStyle === 4) return []; // لهما أصواتهما الخاصة
  const cap = (captions || [])[0];
  if (!cap) return [];
  const c = projectCaption(cap);
  if (!c) return [];
  return c.words.map((w) => w.outStart).filter((t) => t != null);
}

// طرح نوافذ الموشن من نافذة سطر — المعاينة تخفي الكابشن داخل نافذة أي موشن
// (الكابشن يفسح للموشن)، فنطبّق نفس القاعدة على الرندر (المعاينة هي المصدر).
function subtractWindows(start, end, blocks) {
  let spans = [[start, end]];
  for (const b of blocks || []) {
    const next = [];
    for (const [s, e] of spans) {
      if (b.end <= s || b.start >= e) { next.push([s, e]); continue; }
      if (b.start > s) next.push([s, b.start]);
      if (b.end < e) next.push([b.end, e]);
    }
    spans = next;
  }
  return spans.filter(([s, e]) => e - s > 0.04);
}

// كل سطر يملك نافذته وحده — لا تداخل (الجملة تختفي تماماً قبل التالية).
function clampNoOverlap(lines) {
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].outEnd > lines[i + 1].outStart) {
      lines[i].outEnd = Math.max(lines[i].outStart + 0.1, lines[i + 1].outStart);
    }
  }
  return lines;
}

// ───── قلب الطبقة: clips + tweens لكل الأنماط ─────
export function buildCaptionParts({
  captions, motionCodes = [], segments = [], fps = 30,
  captionStyle = "creator", hookStyle = 1, noHook = false, fontFamily,
}) {
  const ff = fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif";
  const clips = [];
  const tweens = [];
  let n = 0;

  // نوافذ الموشن — نفس مصدر المعاينة (computeOverlayPlan بدون فلترة).
  const motionWindows = computeOverlayPlan({ motionCodes, segments, fps })
    .motions.map((m) => ({ start: m.startSec, end: m.endSec }));

  const outCaptions = (captions || []).map(projectCaption).filter(Boolean);

  // الطبقة تملك إظهار/إخفاء كل سطر بنفسها عبر tl.set عند حدّي نافذته —
  // محرك HF يَسوي seek للتايم لاين فقط ولا يدير ظهور div clips داخل
  // sub-composition (بخلاف الميديا)، فبدون هذه الـ sets تتكدس الأسطر فوق
  // بعض في الرندر. opacity:0 افتراضياً + set(1) عند البداية + set(0) عند
  // النهاية = نافذة حادة مطابقة للمعاينة (سطر واحد ظاهر فقط).
  const gateClip = (id, start, end) => {
    tweens.push(`tl.set("#${id}", { opacity: 1 }, ${start.toFixed(3)});`);
    tweens.push(`tl.set("#${id}", { opacity: 0 }, ${end.toFixed(3)});`);
  };

  // غلاف سطر عام: flex سفلي وسط — نفس حاوية المعاينة حرفياً.
  const lineWrap = (id, start, dur, inner, { bottomCqh = 23.4, z = 7 } = {}) => {
    gateClip(id, start, start + dur);
    return `<div id="${id}" class="clip" data-start="${start.toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="3" style="position:absolute;inset:0;pointer-events:none;z-index:${z};opacity:0;display:flex;align-items:flex-end;justify-content:center;padding-left:6cqw;padding-right:6cqw;padding-bottom:${bottomCqh}cqh;">${inner}</div>`;
  };

  // ===== Dialogue (جملتين-جملتين) =====
  if (captionStyle === "dialogue") {
    let dLines = buildDialogueLines(outCaptions, 0.4);
    // ف١٤: في هوك الشاشة السوداء (لوك ٣) يملك أوفرلاي الهوك عرض الافتتاحية —
    // ما نعرض أسطر الـ dialogue داخل نافذة الهوك (نفس قاعدة المعاينة).
    if (!noHook && hookStyle === 3) {
      const hookEnd = outCaptions[0]?.outEnd ?? 0;
      dLines = dLines.filter((l) => l.lineStart >= hookEnd - 0.05);
    }
    dLines.forEach((l) => {
      const bottomCqh = l.slot === 0 ? 28.125 : 21.875;
      for (const [ws, we] of subtractWindows(l.lineStart, l.pairEnd, motionWindows)) {
        const id = `cl-dlg-${n++}`;
        // الدخول: من اليمين → tx من -24.07cqw؛ من الأسفل → ty من +5.73cqh. opacity مع نفس الإيزنج.
        const fromTx = l.enter === "right" ? -24.07 : 0;
        const fromTy = l.enter === "bottom" ? 5.73 : 0;
        // البوابة على عنصر داخلي حتى لا تتعارض set(opacity) مع tween الدخول (--o).
        clips.push(`<div id="${id}" class="clip" data-start="${ws.toFixed(3)}" data-duration="${(we - ws).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;width:88%;bottom:${bottomCqh}cqh;direction:rtl;z-index:8;pointer-events:none;opacity:0;"><div style="text-align:center;font-size:4.583cqh;font-weight:900;line-height:1.0;font-family:${ff};color:${l.color || "#fff"};text-shadow:0 0.36cqh 0 rgba(0,0,0,0.92);opacity:var(--o,0);transform:translate(calc(var(--tx,${fromTx})*1cqw), calc(var(--ty,${fromTy})*1cqh));" id="${id}-t">${esc(l.text)}</div></div>`);
        gateClip(id, ws, we);
        // ف١٣: حركة 1.8ث expo.out — نفس قيم المعاينة.
        tweens.push(`tl.fromTo("#${id}-t", { "--tx": ${fromTx}, "--ty": ${fromTy}, "--o": 0 }, { "--tx": 0, "--ty": 0, "--o": 1, duration: 1.8, ease: "expo.out", immediateRender: false }, ${l.lineStart.toFixed(3)});`);
      }
    });
    return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  ") };
  }

  // ===== بناء قائمة الأسطر المسطّحة (هوك + بقية الأنماط) =====
  const flat = [];
  outCaptions.forEach((c, i) => {
    if (i === 0 && !noHook) {
      // الهوك (لوك 1/2): كلمة-كلمة. لوك ٣/٤ لهما أوفرلاياتهما — الكابشن الأول لا يُعرض هنا.
      if (hookStyle === 3 || hookStyle === 4) return;
      c.words.forEach((w, wi) => {
        const next = c.words[wi + 1];
        const start = w.outStart;
        const end = next ? next.outStart : (w.outEnd ?? c.outEnd);
        if (start == null || end == null || end <= start) return;
        flat.push({ kind: "hook", outStart: start, outEnd: end, word: w });
      });
      return;
    }
    if (captionStyle === "wordbyword") {
      c.words.forEach((w, wi) => {
        const next = c.words[wi + 1];
        const start = w.outStart;
        const end = next ? next.outStart : (w.outEnd ?? c.outEnd);
        if (start == null || end == null || end <= start) return;
        flat.push({ kind: "wbw", outStart: start, outEnd: end, word: w });
      });
      return;
    }
    if (captionStyle === "netflix") {
      for (const sub of splitIntoSubLines(c, 4)) flat.push({ kind: "nf", outStart: sub.outStart, outEnd: sub.outEnd, sub });
      return;
    }
    for (const sub of splitIntoSubLines(c, 4)) flat.push({ kind: "creator", outStart: sub.outStart, outEnd: sub.outEnd, sub });
  });
  clampNoOverlap(flat);

  flat.forEach((line) => {
    for (const [ws, we] of subtractWindows(line.outStart, line.outEnd, motionWindows)) {
      const dur = we - ws;

      if (line.kind === "hook") {
        const w = line.word;
        const emph = isEmphasized(w.content);
        const id = `cl-hook-${n++}`;
        // المعاينة: expo.out على 0.15ث، نزول من 1.3cqh (50px/1920) — بلا fade.
        const inner = `<span id="${id}-w" style="font-size:${emph ? 5.63 : 4.69}cqh;font-weight:${emph ? 900 : 700};font-family:${ff};color:${emph ? "#FFD700" : "#fff"};text-shadow:${SHADOW};white-space:nowrap;line-height:1.1;display:inline-block;transform:translateY(calc(var(--ty,1.3)*1cqh));">${esc(w.content)}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 20.8, z: 8 }));
        tweens.push(`tl.fromTo("#${id}-w", { "--ty": 1.3 }, { "--ty": 0, duration: 0.15, ease: "expo.out", immediateRender: false }, ${line.outStart.toFixed(3)});`);
        continue;
      }

      if (line.kind === "wbw") {
        const w = line.word;
        const id = `cl-wbw-${n++}`;
        // المعاينة: scale 0.85→1 + opacity على 0.12ث easeOutCubic (= power2.out).
        const inner = `<span id="${id}-w" style="font-size:6.5cqh;font-weight:900;font-family:${ff};color:#fff;text-shadow:${SHADOW};white-space:nowrap;line-height:1.1;display:inline-block;opacity:var(--o,0);transform:scale(var(--s,0.85));">${esc(w.content)}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7 }));
        tweens.push(`tl.fromTo("#${id}-w", { "--s": 0.85, "--o": 0 }, { "--s": 1, "--o": 1, duration: 0.12, ease: "power2.out", immediateRender: false }, ${line.outStart.toFixed(3)});`);
        continue;
      }

      if (line.kind === "nf") {
        const sub = line.sub;
        const id = `cl-nf-${n++}`;
        const inner = `<span style="font-size:3.4cqh;font-weight:700;font-family:${ff};color:#fff;background:rgba(0,0,0,0.65);padding:0.6cqh 1.5cqw;border-radius:0.6cqh;direction:rtl;max-width:85cqw;text-align:center;line-height:1.2;display:inline-block;">${esc(sub.text || (sub.words || []).map((x) => x.content).join(" "))}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7 }));
        continue;
      }

      // creator — كل كلمات السطر (≤4) مع stagger 0.3/عدد الكلمات:
      //   نزول (3.13 + i²×0.625)cqh على 1ث easeOutCubic (= power2.out — القوس
      //   يتلاشى بنفس الإيزنج فيُدمج في tween واحد)، opacity خطي 0.3ث،
      //   blur 8px→0 خطي 0.3ث — نفس قيم المعاينة حرفياً.
      const sub = line.sub;
      const id = `cl-cr-${n++}`;
      const words = sub.words || [];
      const stagger = words.length > 1 ? 0.3 / words.length : 0;
      const spans = words.map((w, wi) => {
        const emph = isEmphasized(w.content);
        const fromTy = 3.13 + wi * wi * 0.625;
        return `<span id="${id}-w${wi}" style="font-size:${emph ? 4.48 : 3.75}cqh;font-weight:${emph ? 900 : 700};font-family:${ff};color:${emph ? "#FFD700" : "#fff"};text-shadow:${SHADOW};white-space:nowrap;line-height:1.1;display:inline-block;opacity:var(--o,0);filter:blur(calc(var(--b,8)*1px));transform:translateY(calc(var(--ty,${fromTy.toFixed(3)})*1cqh));">${esc(w.content)}</span>`;
      }).join("");
      const inner = `<div style="display:flex;gap:1.11cqw;flex-wrap:nowrap;justify-content:center;max-width:88cqw;direction:rtl;">${spans}</div>`;
      clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7 }));
      words.forEach((w, wi) => {
        const wordStart = (line.outStart + wi * stagger).toFixed(3);
        const fromTy = (3.13 + wi * wi * 0.625).toFixed(3);
        tweens.push(`tl.fromTo("#${id}-w${wi}", { "--ty": ${fromTy} }, { "--ty": 0, duration: 1.0, ease: "power2.out", immediateRender: false }, ${wordStart});`);
        tweens.push(`tl.fromTo("#${id}-w${wi}", { "--o": 0, "--b": 8 }, { "--o": 1, "--b": 0, duration: 0.3, ease: "none", immediateRender: false }, ${wordStart});`);
      });
    }
  });

  return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  ") };
}

// ───── غلاف الرندر: sub-composition بقالب <template> ─────
// الجذر container-type:size بمقاس المسرح ⇒ 1cqh = H/100 px (19.2px على 1920) —
// نفس وحدات المعاينة تماماً.
export function buildCaptionSubCompositionHtml({ parts, totalSec, W, H, gsapSrc }) {
  return `<template id="caption-layer-template">
  <div data-composition-id="caption-layer" data-width="${W}" data-height="${H}" style="container-type:size;position:relative;width:${W}px;height:${H}px;">
    ${parts.clipsHtml}
    <script src="${gsapSrc}"><\/script>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${parts.tweensJs}
      window.__timelines["caption-layer"] = tl;
    <\/script>
  </div>
</template>
`;
}

// ───── غلاف المعاينة: صفحة مستقلة seek-driven (نمط broll-layer) ─────
// body نفسه حاوية container-type:size تملأ iframe المحرر (الذي يغطي مساحة
// الفيديو) ⇒ cqh = نسبة من حاوية الفيديو — نفس مرجع المعاينة القديمة.
export function buildCaptionPreviewHtml({ parts, totalSec, fontsCss = "", gsapSrc }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
${fontsCss}
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
  #root { position: absolute; inset: 0; container-type: size; }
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
  }));
  function applySeek(t) {
    tl.seek(Math.max(0, Math.min(${totalSec.toFixed(3)}, t)), false);
    tl.pause();
    for (const c of clips) {
      const local = t - c.start;
      c.el.style.visibility = (local >= 0 && local < c.dur) ? "visible" : "hidden";
    }
  }
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "seek" || m.type === "play" || m.type === "pause") applySeek(m.time ?? tl.time());
  });
  if (window.parent !== window) window.parent.postMessage({ type: "hf-ready", layer: "captions" }, "*");
  applySeek(0);
</script>
</body>
</html>
`;
}
