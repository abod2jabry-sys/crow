// نمط «سبلت موشن» — الموشن العلوي المتواصل.
//
// النصف السفلي: المتكلم (نزول السبلت المعتاد). النصف العلوي: composition واحد
// من HyperFrames يغطّي الفيديو كاملاً (0 → النهاية)، مقسّم لمشاهد — مشهد لكل
// جملة (كابشن) — وكل مشهد **كود GSAP مخصص يكتبه Claude** لمحتواه وزمنه.
//
// الستايل مختلف عمداً عن موشن الصفحات الأخرى (خلفيات صور + Ken Burns):
// هنا لوحة جرافيكية فلات — كانفس داكن + تايبوغرافي عربي حركي + أشكال هندسية.
//
// الملف الناتج: projects/<id>/hyperframes/topmotion.html — seek-driven بنفس
// بروتوكول harness الموشن (postMessage seek + window.__HF_MOTION_API) فتقوده
// المعاينة بالـ postMessage والرندر بالنداء المباشر — معاينة == رندر.
//
// متانة: كل مشهد AI يعيش في <script> مستقل (خطأ syntax يسقط مشهده فقط)،
// ويُفحص syntax في السيرفر قبل الدمج، ولكل مشهد fallback حتمي (نص المشهد
// بأنماط دخول متنوعة) — فالبايبلاين لا ينكسر مهما فشل التوليد.

import { readFile, writeFile, mkdir } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { claudeChat } from "@/lib/claude";

export const TOPMOTION_FILE = "hyperframes/topmotion.html";
const MAX_SCENES = 40;
const SCENES_PER_CALL = 4;
const MIN_SCENE_SEC = 1.6;
const MAX_SCENE_SEC = 9;

// بالتات «اللوحة العلوية» — عائلات مميزة عن BACKGROUNDS حق الموشن العادي.
const PALETTES = [
  { bg: "#0B0E14", panel: "rgba(255,255,255,0.055)", text: "#F4F6FB", sub: "#97A0B5", accent: "#5EEAD4", accent2: "#A78BFA", shape: "rgba(94,234,212,0.16)" },
  { bg: "#0D0B14", panel: "rgba(255,255,255,0.055)", text: "#F6F3FF", sub: "#A29ABB", accent: "#F472B6", accent2: "#38BDF8", shape: "rgba(244,114,182,0.15)" },
  { bg: "#0A1210", panel: "rgba(255,255,255,0.05)",  text: "#EFFBF4", sub: "#8FAE9F", accent: "#4ADE80", accent2: "#FACC15", shape: "rgba(74,222,128,0.14)" },
  { bg: "#120D0B", panel: "rgba(255,255,255,0.05)",  text: "#FBF4EE", sub: "#B5A197", accent: "#FB923C", accent2: "#22D3EE", shape: "rgba(251,146,60,0.15)" },
];

// عائلات تخطيط تُقترح على الـ AI بالتناوب (تنويع مضمون بين المشاهد).
const LAYOUT_FAMILIES = [
  "عبارة مركزية ضخمة مع كلمة focal بلون الأكسنت وخط تحتها يُرسم",
  "كلمات الجملة مكدّسة يميناً تدخل واحدة واحدة مع شريط أكسنت جانبي",
  "الكلمة المحورية داخل كبسولة/إطار أكسنت كبير والباقي حولها أصغر",
  "سطر عريض ينقسم لكلمات تتلوّن بالتناوب بين text و accent مع دخول أفقي",
  "بطاقة (panel) بحدود خفيفة تنزلق، داخلها العنوان + نقاط/إشارات ✓ صغيرة",
  "رقم/كلمة ضخمة جداً منخفضة التعتيم بالخلف + الجملة فوقها بالمقدمة",
  "شبكة نقاط/خطوط هندسية تتحرك + الجملة قطرية الترتيب بأحجام متفاوتة",
  "كلمة focal تتضخم من المنتصف مع حلقات/أقواس أكسنت تتسع حولها",
];

const hashSeed = (s) => {
  let h = 2166136261;
  for (const ch of String(s || "")) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return Math.abs(h);
};

// بناء المشاهد من الكابشن (توقيت ناتج): دمج القصير، تقسيم الطويل.
export function buildTopMotionScenes(captions, totalSec) {
  const blocks = (Array.isArray(captions) ? captions : [])
    .filter((b) => b && (b.endTime ?? 0) > (b.startTime ?? 0) && (b.text || "").trim())
    .map((b) => ({ start: Math.max(0, b.startTime), end: Math.min(totalSec, b.endTime), text: b.text.trim(), words: b.words || [] }))
    .filter((b) => b.end - b.start > 0.15);

  // دمج البلوكات الأقصر من MIN_SCENE_SEC مع التالية.
  const merged = [];
  for (const b of blocks) {
    const last = merged[merged.length - 1];
    if (last && (last.end - last.start) < MIN_SCENE_SEC) {
      last.end = b.end;
      last.text = `${last.text} ${b.text}`;
      last.words = [...last.words, ...b.words];
    } else merged.push({ ...b });
  }
  // تقسيم الطويل عند أقرب فاصل كلمات للمنتصف.
  const split = [];
  for (const b of merged) {
    let queue = [b];
    while (queue.length) {
      const cur = queue.shift();
      const dur = cur.end - cur.start;
      if (dur <= MAX_SCENE_SEC || (cur.words || []).length < 4) { split.push(cur); continue; }
      const mid = cur.start + dur / 2;
      let bestIdx = -1, bestDist = Infinity;
      cur.words.forEach((w, i) => {
        if (i === 0) return;
        const t = w.globalStart ?? null;
        if (t == null) return;
        const d = Math.abs(t - mid);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      });
      if (bestIdx <= 0) { split.push(cur); continue; }
      const cutT = cur.words[bestIdx].globalStart;
      queue.unshift(
        { start: cur.start, end: cutT, text: cur.words.slice(0, bestIdx).map((w) => w.text).join(" "), words: cur.words.slice(0, bestIdx) },
        { start: cutT, end: cur.end, text: cur.words.slice(bestIdx).map((w) => w.text).join(" "), words: cur.words.slice(bestIdx) },
      );
    }
  }

  const focalOf = (b) => {
    const emph = (b.words || []).find((w) => w.emph);
    if (emph) return emph.text;
    let best = "";
    for (const w of b.words || []) if ((w.text || "").length > best.length) best = w.text;
    return best || (b.text.split(/\s+/)[0] ?? "");
  };

  return split.slice(0, MAX_SCENES).map((b, i) => ({
    i,
    start: Math.round(b.start * 1000) / 1000,
    end: Math.round(Math.min(b.end, totalSec) * 1000) / 1000,
    text: b.text.replace(/\s+/g, " ").trim().slice(0, 220),
    focal: focalOf(b).slice(0, 40),
  })).filter((s) => s.end - s.start > 0.4);
}

// برومبت دفعة مشاهد — عقد صارم مطابق للأسمبلر أدناه.
function buildChunkPrompt({ scenes, palette, W, H, layoutByScene, prevSummaries }) {
  const sceneLines = scenes.map((s) => {
    const fam = layoutByScene.get(s.i);
    return `- مشهد ${s.i}: المدة ${(s.end - s.start).toFixed(2)}ث · النص: «${s.text}» · الكلمة المحورية: «${s.focal}» · عائلة التخطيط المقترحة: ${fam}`;
  }).join("\n");
  const prevBlock = prevSummaries.length
    ? `\nمشاهد سبق تصميمها (حافظ على نفس العائلة البصرية واختلف عنها بالتخطيط):\n${prevSummaries.slice(-4).map((p) => `  • ${p}`).join("\n")}\n`
    : "";

  return `أنت مصمم موشن جرافيك تايبوغرافي عربي. تكتب مشاهد للوحة موشن علوية متواصلة فوق متكلم (سبلت): مسرح ${W}×${H} بكسل (النصف العلوي من فيديو عمودي)، اتجاه RTL.

الستايل العام (إلزامي): لوحة جرافيكية فلات — بلا صور وبلا خلفيات فوتوغرافية (الخلفية الداكنة والتوهجات يرسمها النظام تحتك). تايبوغرافي عربي جريء + أشكال هندسية (خطوط/دوائر/أقواس/شرائط/نقاط). كل مشهد يخدم جملته ويختلف تخطيطياً عن جيرانه، لكن الكل عائلة بصرية واحدة.${prevBlock}
البالتة (ممنوع ألوان خارجها): text=${palette.text} · sub=${palette.sub} · accent=${palette.accent} · accent2=${palette.accent2} · panel=${palette.panel} · shape=${palette.shape}

المشاهد المطلوبة الآن:
${sceneLines}

العقد التقني الصارم لكل مشهد:
1) اكتب بالضبط: __scenes[<i>] = function(ctx) { const { root, tl, dur, W, H, c, text, focal, fit, rand, value } = ctx; /* تصميمك */ };
2) c هي البالتة: c.text c.sub c.accent c.accent2 c.panel c.shape c.bg
3) أنشئ عناصر DOM داخل root فقط (document.createElement ثم root.appendChild). لا تلمس document.body.
4) tl هو gsap timeline محلي للمشهد: الزمن 0 = بداية المشهد، dur = نهايته. ضع كل الحركات بمواضع مطلقة داخل [0, dur]. tl.from / tl.fromTo / tl.to / tl.set كلها مسموحة.
5) لكل عنصر حركة دخول (بلا استثناء)، ونوّع الإيزات (٣ أنواع مختلفة على الأقل بالمشهد: power3.out, back.out(1.7), expo.out, elastic.out(1,0.5)...). أول حركة عند 0.05-0.2 وليس 0.
6) لا حركات خروج — النظام يتكفل بالانتقال بين المشاهد. آخر 0.25ث خلّها هادئة.
7) نص عربي كبير: العنوان ≥ 64px (استخدم fit(text, base, maxChars) لتصغير الطويل)، الثانوي ≥ 30px. خط النظام فقط (لا @font-face).
8) القياسات بالبكسل على ${W}×${H}. حافظ على هامش أمان 60px من كل الحواف.
9) العدادات/القيم الرقمية المتحركة: ممنوع onUpdate على كائن JS — استخدم value(at, d, from, to, ease, fn) من ctx (at بزمن المشهد المحلي): value(0.3, 1.2, 0, 85, "power2.out", (v) => el.textContent = Math.round(v) + "%");
10) حتمية كاملة: ممنوع Math.random / Date.now / setInterval / setTimeout / requestAnimationFrame / repeat: -1. للعشوائية استخدم rand() (مبذور). التكرارات محدودة بعدد محسوب من dur.
11) JS عادي فقط (لا TypeScript/JSX)، ولا HTML strings فيها </script.

صيغة المخرج (حرفياً، بلا أي شرح خارجها):
// ===SCENE <i>===
__scenes[<i>] = function(ctx) { ... };
لكل مشهد من المشاهد المطلوبة أعلاه بالترتيب.`;
}

// فحص أمان كود مشهد قادم من AI. يرجع نص الكود النظيف أو null.
function sanitizeSceneCode(code, sceneIndex) {
  if (!code) return null;
  let body = code.trim()
    .replace(/^```[a-z]*\s*\n?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  if (!body.includes(`__scenes[${sceneIndex}]`)) return null;
  const FORBIDDEN = [/Math\.random\s*\(/, /Date\.now\s*\(/, /new\s+Date\s*\(/, /setInterval\s*\(/, /setTimeout\s*\(/, /requestAnimationFrame\s*\(/, /repeat\s*:\s*-1/, /<\/script/i, /document\.body/, /fetch\s*\(/, /XMLHttpRequest/, /import\s*\(/];
  for (const re of FORBIDDEN) if (re.test(body)) return null;
  try {
    // فحص syntax فقط (لا تنفيذ) — خطأ هنا يعني fallback بدل كسر بقية الصفحة.
    new Function("__scenes", body);
  } catch {
    return null;
  }
  return body;
}

// توليد أكواد المشاهد عبر Claude على دفعات. يرجع Map<i, code|null>.
async function generateSceneCodes(scenes, palette, W, H, seed) {
  const codes = new Map();
  // توزيع عائلات التخطيط بالتناوب (بذرة المشروع تحدد نقطة البداية).
  const layoutByScene = new Map();
  scenes.forEach((s, k) => layoutByScene.set(s.i, LAYOUT_FAMILIES[(seed + k) % LAYOUT_FAMILIES.length]));

  const prevSummaries = [];
  for (let at = 0; at < scenes.length; at += SCENES_PER_CALL) {
    const chunk = scenes.slice(at, at + SCENES_PER_CALL);
    let aiText = "";
    try {
      aiText = await claudeChat(
        buildChunkPrompt({ scenes: chunk, palette, W, H, layoutByScene, prevSummaries }),
        { max_tokens: 8000, temperature: 0.85, model: process.env.MOTION_DESIGN_MODEL || undefined },
      );
    } catch (e) {
      console.error(`[topmotion] chunk @${at} failed:`, e?.message);
      aiText = "";
    }
    // تقطيع على ماركرات المشاهد.
    const parts = aiText.split(/\/\/\s*===SCENE\s+(\d+)\s*===/);
    // parts: [قبل, idx1, code1, idx2, code2, ...]
    for (let p = 1; p + 1 < parts.length; p += 2) {
      const idx = parseInt(parts[p], 10);
      const clean = sanitizeSceneCode(parts[p + 1], idx);
      if (clean != null) codes.set(idx, clean);
    }
    for (const s of chunk) {
      prevSummaries.push(`مشهد ${s.i}: «${s.focal}» — ${layoutByScene.get(s.i)}${codes.has(s.i) ? "" : " (فشل — fallback)"}`);
    }
  }
  return codes;
}

const jsonForScript = (obj) => JSON.stringify(obj).replace(/</g, "\\u003c");

// الأسمبلر: يبني topmotion.html الكامل من المشاهد + أكوادها.
export function assembleTopMotionHtml({ scenes, codes, palette, W, H, totalSec }) {
  const sceneScripts = scenes.map((s) => {
    const code = codes.get(s.i);
    return code
      ? `<script>/* SCENE ${s.i} (ai) */\ntry { ${code} } catch (e) { console.warn("scene ${s.i} def error", e); }\n</script>`
      : `<script>/* SCENE ${s.i}: fallback */</script>`;
  }).join("\n");

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${W},initial-scale=1" />
<title>Top Motion</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; font-family: 'IBM Plex Sans Arabic', 'Cairo', system-ui, Arial, sans-serif; }
</style>
<script>
  window.HF_TM = ${jsonForScript({ W, H, duration: totalSec, palette, scenes })};
  window.__scenes = {};
</script>
<script src="/motion/hyperframes/lib/gsap.min.js"></script>
</head>
<body>
${sceneScripts}
<script>
(function () {
  const TM = window.HF_TM;
  const W = TM.W, H = TM.H, c = TM.palette;

  // ── المسرح + fit ──
  document.body.innerHTML =
    '<div id="tm-fit" style="position:absolute;inset:0;overflow:hidden;">' +
      '<div id="tm-stage" style="position:absolute;left:50%;top:50%;width:' + W + 'px;height:' + H + 'px;overflow:hidden;direction:rtl;background:' + c.bg + ';transform:translate(-50%,-50%);transform-origin:center center;">' +
        '<div id="tm-bg" style="position:absolute;inset:0;"></div>' +
        '<div id="tm-scenes" style="position:absolute;inset:0;"></div>' +
      '</div>' +
    '</div>';
  const fitEl = document.getElementById("tm-fit");
  const stage = document.getElementById("tm-stage");
  function refit() {
    const s = Math.min(fitEl.clientWidth / W, fitEl.clientHeight / H) || 1;
    stage.style.transform = "translate(-50%,-50%) scale(" + s + ")";
  }
  window.addEventListener("resize", refit);
  refit();

  // ── خلفية حتمية: شبكة خافتة + توهجان ينجرفان طوال المدة ──
  const bg = document.getElementById("tm-bg");
  bg.innerHTML =
    '<div style="position:absolute;inset:0;opacity:0.5;background-image:linear-gradient(' + c.shape + ' 1px, transparent 1px),linear-gradient(90deg,' + c.shape + ' 1px, transparent 1px);background-size:90px 90px;"></div>' +
    '<div id="tm-glow-a" style="position:absolute;top:-30%;right:-15%;width:70%;aspect-ratio:1;border-radius:50%;background:radial-gradient(circle, ' + c.shape + ', transparent 65%);filter:blur(30px);"></div>' +
    '<div id="tm-glow-b" style="position:absolute;bottom:-35%;left:-18%;width:78%;aspect-ratio:1;border-radius:50%;background:radial-gradient(circle, ' + c.panel + ', transparent 60%);filter:blur(34px);"></div>';

  // ── أدوات المشاهد ──
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function fit(text, base, maxChars) {
    maxChars = maxChars || 14;
    const len = [...(text || "")].length;
    if (len <= maxChars) return base;
    return Math.max(Math.round(base * 0.45), Math.round(base * (maxChars / len)));
  }

  // fallback حتمي — نص المشهد بأنماط متنوعة (يدور حسب رقم المشهد).
  function fallbackScene(ctx) {
    const { root, tl, dur, text, focal } = ctx;
    const words = (text || "").split(/\\s+/).filter(Boolean).slice(0, 14);
    const pat = ctx.sceneIndex % 4;
    const wrap = document.createElement("div");
    wrap.style.cssText = "position:absolute;inset:60px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;text-align:center;";
    root.appendChild(wrap);

    const focalEl = document.createElement("div");
    focalEl.textContent = focal || words[0] || "";
    const fSize = fit(focal || "", pat === 2 ? 120 : 96, 10);
    focalEl.style.cssText = "font-weight:800;color:" + c.accent + ";font-size:" + fSize + "px;line-height:1.15;" +
      (pat === 2 ? "border:3px solid " + c.accent + ";border-radius:24px;padding:10px 42px;" : "");
    const line = document.createElement("div");
    line.style.cssText = "display:flex;flex-wrap:wrap;gap:0 14px;justify-content:center;max-width:" + (W - 160) + "px;";
    words.forEach(function (w, i) {
      const sp = document.createElement("span");
      sp.textContent = w;
      sp.style.cssText = "font-size:" + fit(text, 44, 60) + "px;font-weight:600;color:" + (pat === 3 && i % 3 === 0 ? c.accent2 : c.text) + ";line-height:1.6;";
      sp.className = "fb-w";
      line.appendChild(sp);
    });
    const bar = document.createElement("div");
    bar.style.cssText = "height:6px;border-radius:3px;background:linear-gradient(90deg," + c.accent + "," + c.accent2 + ");width:0px;";

    if (pat === 1) { wrap.style.alignItems = "flex-start"; wrap.style.textAlign = "right"; line.style.justifyContent = "flex-start"; }
    wrap.appendChild(focalEl);
    wrap.appendChild(line);
    wrap.appendChild(bar);

    const EASES = ["power3.out", "back.out(1.6)", "expo.out", "power4.out"];
    tl.from(focalEl, { scale: pat === 0 ? 0.4 : 0.75, opacity: 0, y: pat === 1 ? -40 : 0, duration: 0.55, ease: EASES[pat] }, 0.08);
    tl.from(root.querySelectorAll(".fb-w"), { y: 34, opacity: 0, duration: 0.4, ease: "power2.out", stagger: Math.min(0.09, Math.max(0.02, (dur * 0.35) / Math.max(1, words.length))) }, 0.22);
    tl.to(bar, { width: Math.min(W - 200, 520), duration: 0.6, ease: "expo.out" }, 0.45);
  }

  // ── بناء المشاهد على التايم لاين الرئيسي ──
  const scenesRoot = document.getElementById("tm-scenes");
  const tl = gsap.timeline({ paused: true });
  const updaters = [];

  // انجراف التوهجات على كامل المدة (حركة واحدة طويلة — بلا repeat لانهائي).
  tl.fromTo("#tm-glow-a", { xPercent: 0, yPercent: 0 }, { xPercent: -14, yPercent: 10, duration: TM.duration, ease: "sine.inOut" }, 0);
  tl.fromTo("#tm-glow-b", { xPercent: 0, yPercent: 0 }, { xPercent: 12, yPercent: -8, duration: TM.duration, ease: "sine.inOut" }, 0);

  const FADE_IN = 0.22, FADE_OUT = 0.18;
  TM.scenes.forEach(function (s, k) {
    const cont = document.createElement("div");
    cont.style.cssText = "position:absolute;inset:0;visibility:hidden;opacity:0;";
    scenesRoot.appendChild(cont);

    const child = gsap.timeline();
    const dur = s.end - s.start;
    const ctx = {
      root: cont, tl: child, dur: dur, W: W, H: H, c: c,
      text: s.text, focal: s.focal, fit: fit,
      rand: mulberry32(0x9E37 + s.i * 7919),
      sceneIndex: s.i,
      value: function (at, d, from, to, ease, fn) {
        updaters.push({ at: s.start + (at || 0), d: Math.max(0.01, d || 1), from: from, to: to, ease: gsap.parseEase(ease || "power2.out"), fn: fn });
      },
    };
    let built = false;
    const fn = window.__scenes[s.i];
    if (typeof fn === "function") {
      try { fn(ctx); built = true; }
      catch (e) { console.warn("scene", s.i, "runtime error → fallback", e); cont.innerHTML = ""; child.clear(); }
    }
    if (!built) fallbackScene(ctx);

    tl.add(child, s.start);
    tl.set(cont, { visibility: "visible" }, s.start);
    tl.fromTo(cont, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: FADE_IN, ease: "power2.out", immediateRender: false }, s.start);
    const isLast = k === TM.scenes.length - 1;
    if (!isLast) {
      tl.to(cont, { opacity: 0, duration: FADE_OUT, ease: "power1.in", immediateRender: false }, Math.max(s.start, s.end - FADE_OUT));
      tl.set(cont, { visibility: "hidden" }, s.end);
    }
  });

  // ── بروتوكول القيادة (نفس عقد harness الموشن: postMessage + API مباشر) ──
  const duration = TM.duration;
  function applySeek(t) {
    const clamped = Math.max(0, Math.min(duration, Number(t) || 0));
    tl.seek(clamped, false);
    tl.pause();
    for (let i = 0; i < updaters.length; i++) {
      const u = updaters[i];
      const lt = Math.max(0, Math.min(1, (clamped - u.at) / u.d));
      try { u.fn(u.from + u.ease(lt) * (u.to - u.from)); } catch {}
    }
  }
  window.addEventListener("message", function (e) {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "seek") {
      applySeek(m.time);
      const seq = (typeof m.seq === "number") ? m.seq : null;
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: "hf-frame-rendered", seq: seq, time: m.time }, "*");
          }
        });
      });
    } else if (m.type === "play") tl.play();
    else if (m.type === "pause") tl.pause();
  });
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: "hf-ready", motion: "topmotion" }, "*");
  }
  window.__HF_MOTION_API = { tl: tl, applySeek: applySeek, duration: duration };
  applySeek(0);
})();
</script>
</body>
</html>
`;
}

// نقطة الدخول: يبني المشاهد، يولّد أكوادها، يجمّع ويكتب topmotion.html.
// تُستدعى مباشرة من بايبلاين المعالجة (step 5) ومن route إعادة التوليد.
export async function generateTopMotion(projectDir, projectId) {
  const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8").catch(() => "{}")) || {};
  const segData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
  const captions = await readFile(join(projectDir, "captions.json"), "utf-8").then(JSON.parse).catch(() => []);

  const segments = (segData?.segments || []).filter((s) => (s.end || 0) > (s.start || 0));
  const totalSec = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
  if (!(totalSec > 0)) throw new Error("لا توجد مقاطع لبناء الموشن العلوي");

  const W = videoInfo.width || 1080;
  const H = Math.round((videoInfo.height || 1920) / 2);

  let scenes = buildTopMotionScenes(captions, totalSec);
  if (scenes.length === 0) {
    // بلا كابشن (حالة نادرة): مشهد واحد صامت بنص فارغ يغطي المدة.
    scenes = [{ i: 0, start: 0, end: totalSec, text: "", focal: "" }];
  }

  const seed = hashSeed(projectId);
  const palette = PALETTES[seed % PALETTES.length];
  const codes = await generateSceneCodes(scenes, palette, W, H, seed);

  const html = assembleTopMotionHtml({ scenes, codes, palette, W, H, totalSec });
  const outDir = join(projectDir, "hyperframes");
  if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
  await writeFile(join(projectDir, TOPMOTION_FILE), html, "utf-8");

  const descriptor = {
    htmlPath: TOPMOTION_FILE,
    generatedAt: Date.now(),
    scenes: scenes.length,
    aiScenes: codes.size,
    durationSec: totalSec,
    W, H,
    paletteIndex: seed % PALETTES.length,
  };
  await writeFile(join(projectDir, "topmotion.json"), JSON.stringify(descriptor, null, 2), "utf-8");
  return descriptor;
}
