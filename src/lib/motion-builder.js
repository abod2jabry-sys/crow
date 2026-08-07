// motion-builder.js
// ─────────────────────────────────────────────────────────────────────────────
// JS port of the skill's scripts/motion_builder.py.
//
// Turns one of the 8 ready-made templates in public/motion/templates/*.html into
// a STANDALONE iframe document that the editor preview + the offline renderer can
// both drive via `window.__HF_MOTION_API.applySeek(local)` — the exact same
// contract the AI-designed motions use (see public/motion/hyperframes/lib/harness.js).
//
// Why a port instead of HyperFrames-native mounts:
//   - In the site, each motion is an <iframe> overlaid on the real #cut video.
//   - The skill's templates assume a 1080×1920 HyperFrames stage + a runtime that
//     seeks embedded <video> elements. We don't have that runtime inside the
//     sandboxed iframe, so we:
//       1. stub the template's transition videos (.orig-video / .return-video) and
//          let the REAL #cut do the Kinetic Handoff externally (render + preview),
//       2. add a fit-scaler so the 1080×1920 coordinate space maps to the iframe,
//       3. add a shim that binds the template's window.__timelines[...] timeline to
//          window.__HF_MOTION_API so the existing seek bridge drives it unchanged.
//
// SCOPE (Stage A): the 5 templates that work as clean overlays —
//   icon-callout, image-headline-zoom, arrow-trail, quote-paper (Kinetic Handoff)
//   circle-pop (no handoff, image pop). The 3 video-embedding templates
//   (frame-emphasis, circle-reveal-split, circle-numbers-reveal) are Stage B.
//
// Asset paths (grid-bg.jpg, shadow*.png) are rewritten to /motion/templates/assets/.
// gsap CDN refs are rewritten to the local /motion/hyperframes/lib/gsap.min.js.
//
// Mirrors motion_builder.py: HANDOFF constants, per-template cut_local/exit_local/
// total, the substitute regexes, and customize_template's universal transforms.

import { readFile } from "fs/promises";
import { join } from "path";

const TEMPLATES_DIR = join(process.cwd(), "public", "motion", "templates");
const ASSET_BASE = "/motion/templates/assets/";
const LOCAL_GSAP = "/motion/hyperframes/lib/gsap.min.js";

// Kinetic Handoff on the real #cut (mirror of motion_builder.py HANDOFF).
//   ENTRY: zoom (1.0→1.2) → slide x (0→-80) → INSTANT CUT (scene reveals)
//   EXIT:  INSTANT jump pre-zoomed/shifted-right → slide x (80→0) → zoom out (1.2→1.0)
export const HANDOFF = {
  zoom_in_lead: 0.7, zoom_in_dur: 0.4,
  slide_in_lead: 0.3, slide_in_dur: 0.3,
  scale: 1.2, slide_x: -80,
  slide_out_dur: 0.4, zoom_out_lag: 0.3, zoom_out_dur: 0.3,
};

// ─────────────────────────────────────────────────────────────────────────────
// SUBSTITUTE FUNCTIONS — one per template (ported 1:1 from motion_builder.py).
// Each takes (html, cfg) → html with content injected. Replacements use function
// callbacks so `$`-sequences in injected Arabic text are never mis-interpreted.

function subIconCallout(html, cfg) {
  if (cfg.icon_image) {
    html = html.replace(/src="https:\/\/api\.iconify\.design\/[^"]+"/, () => `src="${cfg.icon_image}"`);
  } else {
    const icon = cfg.icon || "line-md:lightbulb-twotone";
    const colorEnc = (cfg.color || "#FFD23F").replace("#", "%23");
    html = html.replace(/src="https:\/\/api\.iconify\.design\/[^"]+"/, () => `src="https://api.iconify.design/${icon}.svg?color=${colorEnc}&width=360"`);
  }
  const words = cfg.words || [];
  const hl = cfg.highlight_idx ?? -1;
  const spans = words.map((w, i) => `        <span class="ic-word${i === hl ? " ic-word-hl" : ""}">${w}</span>`).join("\n");
  return html.replace(
    /<div class="ic-caption">[\s\S]*?<div class="ic-underline"><\/div>/,
    () => `<div class="ic-caption">\n${spans}\n        <div class="ic-underline"></div>`
  );
}

function subImageHeadlineZoom(html, cfg) {
  html = html.replace(/<img class="ih-image"[^>]*src="[^"]*"/, () => `<img class="ih-image" src="${cfg.image}"`);
  const words = cfg.words || [];
  const hl = cfg.highlight_idx ?? -1;
  const spans = words.map((w, i) => `          <span class="ih-word${i === hl ? " ih-word-hl" : ""}">${w}</span>`).join("\n");
  // نستبدل كتلة .ih-text كاملة (تحتوي .ih-highlight ثم الكلمات). نمطّ على
  // إغلاقين </div>: الأول للهايلايت والثاني لإغلاق .ih-text — وإلا يتوقّف
  // الـregex عند الهايلايت ويخلّف الكلمات الأصلية كنص أسود صغير خارج الحاوية.
  const block = `<div class="ih-text">\n          <div class="ih-highlight"></div>\n${spans}\n        </div>`;
  return html.replace(/<div class="ih-text">[\s\S]*?<\/div>[\s\S]*?<\/div>/, () => block);
}

function subArrowTrail(html, cfg) {
  html = html.replace(/(<div class="at-image">\s*<img[^>]*?)src="[^"]*"/, (m, p1) => `${p1}src="${cfg.image}"`);
  // arrow-trail = **٣ نقاط بالضبط** (لا أقل لا أكثر). كل نقطة تسمية من **كلمة أو
  // كلمتين**، والكلمتان تُعرضان **تحت بعض** (كل كلمة سطر). نأخذ cfg.points (مصفوفة
  // تسميات) أو cfg.words (توافق خلفي: كل عنصر تسمية قد تكون كلمتين بمسافة).
  let labels = (cfg.points || cfg.words || []).map((l) => String(l).trim()).filter(Boolean);
  labels = labels.slice(0, 3);
  while (labels.length < 3) labels.push(labels[labels.length - 1] || "•"); // اضمن ٣
  for (let i = 0; i < 3; i++) {
    const parts = labels[i].split(/\s+/).filter(Boolean).slice(0, 2); // كلمة أو كلمتين
    const inner = parts.map((w) => `<span class="at-pt-line">${w}</span>`).join("");
    html = html.replace(new RegExp(`(<div class="at-pt at-pt-${i + 1}">)[\\s\\S]*?(</div>)`), (m, p1, p2) => `${p1}${inner}${p2}`);
  }
  return html;
}

function subQuotePaper(html, cfg) {
  const source = cfg.source || "حديث شريف";
  html = html.replace(/(<div class="qp-source">)[^<]*(<\/div>)/, (m, p1, p2) => `${p1}${source}${p2}`);
  const cite = cfg.cite || "";
  html = html.replace(/(<div class="qp-cite">)[^<]*(<\/div>)/, (m, p1, p2) => `${p1}${cite}${p2}`);
  let words;
  if (cfg.words) words = cfg.words;
  else if (cfg.quote) words = String(cfg.quote).split(/\s+/).filter(Boolean);
  else throw new Error("quote-paper requires 'words' or 'quote'");
  const hl = cfg.highlight_idx ?? -1;
  if (cfg.pre_written) {
    const hlWords = new Set(cfg.highlight_words || []);
    if (hl >= 0 && hl < words.length) hlWords.add(words[hl]);
    const block = words.map((w) => (hlWords.has(w) ? `<span class="qp-word-hl">${w}</span>` : w)).join(" ");
    html = html.replace(/<div class="qp-text">[\s\S]*?<\/div>/, () => `<div class="qp-text" style="font-size:56px;line-height:1.7;font-weight:700;">${block}</div>`);
    html = html.replace(/tl\.fromTo\('\[data-composition-id="[^"]+"\] \.qp-word',[\s\S]*?\}, 3\.9\);/, "// pre_written: full text appears with paper (no per-word stagger)");
    return html;
  }
  const spans = words.map((w, i) => `          <span class="qp-word${i === hl ? " qp-word-hl" : ""}">${w}</span>`).join("\n");
  return html.replace(/<div class="qp-text">[\s\S]*?<\/div>/, () => `<div class="qp-text">\n${spans}\n        </div>`);
}

function subCirclePop(html, cfg) {
  html = html.replace(/(<img id="cp-image"[^>]*?)src="[^"]*"/, (m, p1) => `${p1}src="${cfg.image}"`);
  const words = cfg.headline_words || [];
  const hl = cfg.highlight_idx ?? -1;
  const headline = words.map((w, i) => (i === hl ? `<span class="hl-emphasis">${w}</span>` : w)).join(" ");
  return html.replace(/(<div id="cp-headline"[^>]*>)([\s\S]*?)(<\/div>)/, (m, p1, _p2, p3) => `${p1}\n      ${headline}\n    ${p3}`);
}

// gold-price — أوفرلي نصّي بحت فوق المتحدث ("نزل سعر الذهب إلى النصف").
// النص يُمثَّل كمصفوفة words مسطّحة (نفس عقد edit-motion-text) ونعيد بناء
// التخطيط تلقائياً: ≤3 كلمات سطر واحد، >3 سطرين متوازنين؛ والكلمة المميّزة
// (highlight_idx، الافتراضي آخر كلمة) تأخذ اللون الأحمر (.gp-hl).
function subGoldPrice(html, cfg) {
  let words;
  if (Array.isArray(cfg.words)) words = cfg.words.map((w) => String(w).trim()).filter(Boolean);
  else if (cfg.text) words = String(cfg.text).trim().split(/\s+/).filter(Boolean);
  else throw new Error("gold-price requires 'words'");
  if (!words.length) throw new Error("gold-price requires non-empty 'words'");

  let hl = cfg.highlight_idx;
  if (hl == null || hl < 0 || hl >= words.length) hl = words.length - 1;

  let lines;
  if (words.length <= 3) lines = [words];
  else {
    const first = Math.ceil(words.length / 2);
    lines = [words.slice(0, first), words.slice(first)];
  }

  let idx = 0;
  const block = lines.map((line) => {
    const spans = line.map((w) => {
      const isHl = idx === hl;
      idx += 1;
      return `        <span class="gp-w"><span class="gp-wi${isHl ? " gp-hl" : ""}">${w}</span></span>`;
    }).join("\n");
    return `      <div class="gp-line">\n${spans}\n      </div>`;
  }).join("\n");

  return html.replace(
    /(<div id="gp-stage"[^>]*>)[\s\S]*?(<!--\/gp-stage-->)/,
    (m, open, end) => `${open}\n${block}\n      ${end}`
  );
}

// growth-chart — فيديو شارت + "لاحظنا زيادة في المبيعات" كلمة-كلمة مع كلمة مميّزة خضراء.
function subGrowthChart(html, cfg) {
  let words = Array.isArray(cfg.words) ? cfg.words.map((w) => String(w).trim()).filter(Boolean)
    : String(cfg.words || cfg.text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) throw new Error("growth-chart requires 'words'");
  let hl = cfg.highlight_idx;
  if (hl == null || hl < 0 || hl >= words.length) hl = words.length > 1 ? 1 : 0;
  const spans = words.map((w, i) => `        <span class="gc-w"><span class="gc-wi${i === hl ? " gc-hl" : ""}">${w}</span></span>`).join("\n");
  return html.replace(/<div class="gc-line">[\s\S]*?<!--\/gc-sign-->/,
    () => `<div class="gc-line">\n${spans}\n      </div>\n      <!--/gc-sign-->`);
}

// news-flash — سطر واحد بقلم على الشريط الأصفر (بليند difference).
function subNewsFlash(html, cfg) {
  const text = Array.isArray(cfg.words) ? cfg.words.join(" ") : String(cfg.words || cfg.text || "").trim();
  if (!text) throw new Error("news-flash requires 'words'");
  return html.replace(/(<span id="nf-ink">)[\s\S]*?(<\/span>)/, (m, o, e) => `${o}${text}${e}`);
}

// handwrite-reveal — سطر واحد (توقيع) يُكتب تحت اليد.
function subHandwriteReveal(html, cfg) {
  const text = Array.isArray(cfg.words) ? cfg.words.join(" ") : String(cfg.words || cfg.text || "").trim();
  if (!text) throw new Error("handwrite-reveal requires 'words'");
  return html.replace(/(<span id="hw-ink">)[\s\S]*?(<\/span>)/, (m, o, e) => `${o}${text}${e}`);
}

// doc-reveal — عنوان (title) + متن (words) متمركزان موزونان على الورقة.
function subDocReveal(html, cfg) {
  const mkLine = (arr) => `<div class="line">` + arr.map((w) => `<span class="w"><span class="wi">${w}</span></span>`).join("") + `</div>`;
  const title = cfg.title ? String(cfg.title).trim().split(/\s+/).filter(Boolean) : ["مشروع", "جديد"];
  let body = Array.isArray(cfg.words) ? cfg.words.map((w) => String(w).trim()).filter(Boolean)
    : (cfg.body ? String(cfg.body).trim().split(/\s+/).filter(Boolean) : ["موقع", "يمنتج", "مقاطع", "المحتوى", "بالـ AI"]);
  if (!body.length) body = ["نص"];
  // المتن موزون على سطرين (منصّف) إذا >3 كلمات، وإلا سطر واحد.
  let bodyLines;
  if (body.length <= 3) bodyLines = mkLine(body);
  else {
    const half = Math.ceil(body.length / 2);
    bodyLines = mkLine(body.slice(0, half)) + "\n        " + mkLine(body.slice(half));
  }
  html = html.replace(/(<div id="b-title" class="block">)[\s\S]*?(<!--\/b-title-->)/, (m, o, e) => `${o}\n        ${mkLine(title.length ? title : ["مشروع", "جديد"])}\n        ${e}`);
  html = html.replace(/(<div id="b-body" class="block">)[\s\S]*?(<!--\/b-body-->)/, (m, o, e) => `${o}\n        ${bodyLines}\n        ${e}`);
  return html;
}

// orb-search — أورب بحث (CSS/SVG، بلا فيديو). النص كلمة-بكلمة في خانة البحث،
// يُكتب عربي يمين→يسار. نحقن الكلمات في #qtext (السكربت يحسب طول التايبرايتر
// من النص وقت التشغيل، فالتعديل يشتغل تلقائياً).
function subOrbSearch(html, cfg) {
  let words;
  if (Array.isArray(cfg.words)) words = cfg.words.map((w) => String(w).trim()).filter(Boolean);
  else if (cfg.query) words = String(cfg.query).trim().split(/\s+/).filter(Boolean);
  else throw new Error("orb-search requires 'words'");
  if (!words.length) throw new Error("orb-search requires non-empty 'words'");
  const q = words.join(" ");
  return html.replace(/(<span id="qtext">)[\s\S]*?(<\/span>)/, (m, p1, p2) => `${p1}${q}${p2}`);
}

// torn-paper — فيديو ورق ممزّق خلفية + نص على الورقة بكومبزت difference. النص
// قابل للتعديل (words) ويُحقن في #tp-txt (الكشف clip-path مستقل عن طول النص).
function subTornPaper(html, cfg) {
  let words;
  if (Array.isArray(cfg.words)) words = cfg.words.map((w) => String(w).trim()).filter(Boolean);
  else if (cfg.text) words = String(cfg.text).trim().split(/\s+/).filter(Boolean);
  else throw new Error("torn-paper requires 'words'");
  if (!words.length) throw new Error("torn-paper requires non-empty 'words'");
  const t = words.join(" ");
  return html.replace(/(<span id="tp-txt">)[\s\S]*?(<\/span>)/, (m, p1, p2) => `${p1}${t}${p2}`);
}

// circle-reveal-split (Stage B): a stats/study "screenshot" card + the speaker
// shrinking into a circle. The speaker video (.vc-video) stays and is fed + synced
// by the shim (embedSrc/embedBase) — the template owns all the geometry/animation.
function subCircleRevealSplit(html, cfg) {
  const repl = (re, val) => { if (val != null) html = html.replace(re, (m, p1, p2) => `${p1}${val}${p2}`); };
  repl(/(<span class="ss-domain">)[^<]*(<\/span>)/, cfg.url_domain);
  repl(/(<div class="ss-eyebrow">)[^<]*(<\/div>)/, cfg.eyebrow);
  if (cfg.headline != null) html = html.replace(/(<h3 class="ss-headline">)[\s\S]*?(<\/h3>)/, (m, p1, p2) => `${p1}${cfg.headline}${p2}`);
  repl(/(<span class="ss-pill">)[^<]*(<\/span>)/, cfg.pill);
  repl(/(<span class="ss-source">)[^<]*(<\/span>)/, cfg.source);
  return html;
}

// ─────────────────────────────────────────────────────────────────────────────
// TEMPLATE REGISTRY (Stage A subset of motion_builder.py TEMPLATE_REGISTRY).

// `lead` = ثواني الحركة/الأنيميشن قبل ظهور المحتوى المكتوب فعلياً. نطرحه من وقت
// بداية الموشن (overlay-timing) فيبدأ الموشن أبكر بمقداره، وبذلك يتزامن المحتوى
// مع الجملة المنطوقة (لا يتأخّر خلف الحركة). القوالب بلا kinetic-handoff تحتاج
// lead أكبر لأن المحتوى يظهر بعد أنيميشن داخلي بلا تمهيد على الفيديو.
// spotlight-num — رقم عملاق قابل للتعديل + كابشن كلمة-كلمة. حقلان: number + words.
function subSpotlightNum(html, cfg) {
  // قاعدة مطلقة (طلب المستخدم): الرقم العملاق خانة واحدة ١-٩ فقط — حتى مع
  // التثبيت/التعديل اليدوي. متعدد الخانات (90) → أول خانة صالحة، وإلا "1".
  const raw = (cfg.number != null && String(cfg.number).trim()) ? String(cfg.number).trim() : "1";
  const m1 = raw.match(/[1-9١-٩]/);
  const number = m1 ? (("١٢٣٤٥٦٧٨٩".indexOf(m1[0]) >= 0) ? String("١٢٣٤٥٦٧٨٩".indexOf(m1[0]) + 1) : m1[0]) : "1";
  html = html.replace(/(<div id="sn-num"[^>]*>)[\s\S]*?(<\/div>)/, () => `<div id="sn-num">${number}</div>`);
  let words;
  if (Array.isArray(cfg.words)) words = cfg.words.map((w) => String(w).trim()).filter(Boolean);
  else if (cfg.text) words = String(cfg.text).trim().split(/\s+/).filter(Boolean);
  else words = [];
  if (!words.length) words = ["النص"];
  const spans = words.map((w) => `<span class="wi">${w}</span>`).join(" ");
  html = html.replace(/(<div id="sn-txt"[^>]*>)[\s\S]*?(<\/div>)/, (m, p1, p2) => `${p1}\n        ${spans}\n      ${p2}`);
  return html;
}

export const TEMPLATE_REGISTRY = {
  "icon-callout": {
    file: "icon-callout.html", params: ["words"],
    cut_local: 3.0, exit_local: 5.0, total: 7.5, lead: 0.5,
    substitute: subIconCallout,
  },
  "image-headline-zoom": {
    file: "image-headline-zoom.html", params: ["image", "words"],
    // lead مرفوع: نص القالب يظهر متأخّراً داخلياً، فنبدأ الموشن أبكر ليتزامن النص مع الكلام.
    cut_local: 3.0, exit_local: 5.5, total: 7.0, lead: 1.4,
    substitute: subImageHeadlineZoom,
  },
  "arrow-trail": {
    file: "arrow-trail.html", params: ["image", "words"],
    // lead مرفوع كثيراً: النقاط تظهر متأخّرة جداً داخلياً؛ نبدأ الموشن أبكر ليتزامن الظهور مع الكلام.
    cut_local: 3.0, exit_local: 7.0, total: 8.5, lead: 2.2,
    substitute: subArrowTrail,
  },
  "quote-paper": {
    file: "quote-paper.html", params: ["words"],
    cut_local: 2.5, exit_local: 5.6, total: 8.0, lead: 0.5,
    substitute: subQuotePaper,
  },
  "circle-pop": {
    file: "circle-pop.html", params: ["image", "headline_words"],
    // lead مرفوع: الصورة+العنوان يظهران بعد ~1.8s داخلياً، فنبدأ أبكر ليتزامن مع الكلام.
    cut_local: 1.5, exit_local: 3.0, total: 4.5, lead: 1.8,
    no_kinetic_handoff: true,
    substitute: subCirclePop,
  },
  "circle-reveal-split": {
    file: "circle-reveal-split.html", params: ["headline"],
    // Drive the template from t=0 (cut_local 0): the speaker plays full-frame
    // then morphs into the circle while the card rises. Window ends at 5.5s
    // (طوّلناها 0.5s بطلب المستخدم). lead 1.5: البطاقة تظهر بعد أنيميشن التحول.
    cut_local: 0, exit_local: 5.5, total: 7.0, lead: 1.5,
    no_kinetic_handoff: true, // template shrinks the speaker into a circle itself
    sceneVideo: true,         // keep .vc-video; shim feeds + syncs it
    substitute: subCircleRevealSplit,
  },
  // أوفرلي نصّي بحت فوق المتحدث (مكتبة الموشن). بلا فيديو خلفية، بلا kinetic
  // handoff: النص يظهر كلمة-كلمة ثم يخرج بنعومة داخل نافذة 3s. cut_local 0 =
  // المحتوى من بداية الموشن. lead صغير لأن الظهور يبدأ بعد 0.3s فقط.
  "spotlight-num": {
    file: "spotlight-num.html", params: ["words"],
    // رقم + كابشن على خلفية القوالب القديمة، دخول/خروج بالكرة. root شفّاف.
    cut_local: 0, exit_local: 4.5, total: 4.5, lead: 0.3,
    no_kinetic_handoff: true,
    substitute: subSpotlightNum,
  },
  "gold-price": {
    file: "gold-price.html", params: ["words"],
    // نقل حرفي للقالب الأصلي (3.03s): فوتيج فلوس بخلفيته + نص + زوم ملصق.
    // cut_local 0 = الموشن من بدايته؛ النافذة = الكليب كامل. lead 0.5 لأن النص
    // يبدأ عند 0.5s. الفيديو يسيّره الـ shim (.hf-bg-video).
    cut_local: 0, exit_local: 3.03, total: 3.03, lead: 0.5,
    no_kinetic_handoff: true,
    bgVideo: true, // القالب فيه فيديو خلفية خاص (.hf-bg-video) يسيّره الـ shim
    substitute: subGoldPrice,
  },
  // orb-search — موشن جرافيك ملء الشاشة (CSS/SVG، بلا فيديو، خلفيته الغامقة تغطّي
  // المتحدث). 3.5s. النص قابل للتعديل (words).
  "orb-search": {
    file: "orb-search.html", params: ["words"],
    cut_local: 0, exit_local: 3.5, total: 3.5, lead: 0.3,
    no_kinetic_handoff: true,
    substitute: subOrbSearch,
  },
  // torn-paper — فيديو ورق ممزّق خاص (.hf-bg-video) + نص difference. 2.8s.
  "torn-paper": {
    file: "torn-paper.html", params: ["words"],
    cut_local: 0, exit_local: 2.8, total: 2.8, lead: 0.35,
    no_kinetic_handoff: true,
    bgVideo: true,
    substitute: subTornPaper,
  },
  // قوالب motion-lab (فيديو خلفية خاص + نص). كلها no_kinetic_handoff + bgVideo.
  "growth-chart": {
    file: "growth-chart.html", params: ["words"],
    cut_local: 0, exit_local: 2.77, total: 2.77, lead: 0.3,
    no_kinetic_handoff: true, bgVideo: true,
    substitute: subGrowthChart,
  },
  "news-flash": {
    file: "news-flash.html", params: ["words"],
    cut_local: 0, exit_local: 3.33, total: 3.33, lead: 0.3,
    no_kinetic_handoff: true, bgVideo: true,
    substitute: subNewsFlash,
  },
  "doc-reveal": {
    file: "doc-reveal.html", params: ["words"],
    cut_local: 0, exit_local: 4.97, total: 4.97, lead: 0.5,
    no_kinetic_handoff: true, bgVideo: true,
    substitute: subDocReveal,
  },
  "handwrite-reveal": {
    file: "handwrite-reveal.html", params: ["words"],
    cut_local: 0, exit_local: 6.1, total: 6.1, lead: 0.5,
    no_kinetic_handoff: true, bgVideo: true,
    substitute: subHandwriteReveal,
  },
};

export function isKnownTemplate(name) {
  return Object.prototype.hasOwnProperty.call(TEMPLATE_REGISTRY, name);
}

// ─────────────────────────────────────────────────────────────────────────────
// customize_template — universal transforms (port of motion_builder.py).
// We KEEP the template's original data-composition-id (each motion is its own
// iframe document, so ids never collide across motions). That lets the injected
// CSS/JS use the generic `[data-composition-id]` attribute selector — it uniquely
// matches the single composition root in the document.

function customizeTemplate(html, { cutLocal, clearedLocal, sceneVideo }) {
  let h = html;

  // 1. Stub the transition-stage videos (.orig-video / .return-video). For
  //    sceneVideo templates KEEP the scene video (.vc-video / .fe-video) — it
  //    shows the synced speaker inside the circle/frame — but mark it
  //    (.hf-scene-video) and strip its placeholder src; the shim sets src + syncs.
  const stub = (m) => {
    if (sceneVideo && /\b(vc-video|fe-video)\b/.test(m)) {
      let t = m.replace(/\ssrc="[^"]*"/, "");
      if (!/hf-scene-video/.test(t)) t = t.replace(/class="/, 'class="hf-scene-video ');
      if (!/\bmuted\b/.test(t)) t = t.replace(/<video\b/, "<video muted");
      if (!/\bplaysinline\b/.test(t)) t = t.replace(/<video\b/, "<video playsinline");
      return t;
    }
    return /orig-video|return-video/.test(m) ? '<div class="stubbed-video"></div>' : m;
  };
  h = h.replace(/<video\b[^>]*?><\/video>/gis, stub);
  h = h.replace(/<video\b[^>]*?\/>/gi, stub);

  // 2. Root background → transparent so #cut shows through during entry handoff.
  h = h.replace(/background:\s*#0A0D11\s*;/gi, "background: transparent;");

  // 3. Rewrite asset paths → absolute (relative paths won't resolve: the iframe
  //    is served from /api/video?...). Background images live at /backgrounds/,
  //    everything else under /motion/templates/assets/. Handle the bg subfolder
  //    FIRST (before the generic assets rewrite swallows it), and "./assets/"
  //    before bare "assets/".
  h = h.replace(/url\("\.?\/?assets\/backgrounds\//g, `url("/backgrounds/`)
       .replace(/src="\.?\/?assets\/backgrounds\//g, `src="/backgrounds/`)
       .replace(/url\("\.\/assets\//g, `url("${ASSET_BASE}`)
       .replace(/url\("assets\//g, `url("${ASSET_BASE}`)
       .replace(/src="\.\/assets\//g, `src="${ASSET_BASE}`)
       .replace(/src="assets\//g, `src="${ASSET_BASE}`);

  // 4. Strip the template's own gsap <script src> (CDN or otherwise). gsap is
  //    loaded ONCE in the document <head> (see wrapDocument) — synchronously, so
  //    it's defined before the template's inline timeline script runs. Some
  //    templates (circle-pop) ship no gsap tag at all and assume a global gsap,
  //    so head-loading is the only reliable path for every template.
  h = h.replace(/<script\b[^>]*\bsrc="[^"]*gsap[^"]*"[^>]*><\/script>\s*/gi, "");

  // 5. Reveal decorations at the cut, hide them when the scene clears — injected
  //    just before the timeline registration (mirror of customize_template step 8).
  const SHADOWS = new Set([".qp-shadow-overlay", ".qp-shadow-overlay-end", ".qp-top-shadow"]);
  const clearList = [".bg", ".bg-grid", ".brush", ".brush-bg", ".ic-corner", ".at-corner", ".sw-corner",
                     ".qp-shadow-overlay", ".qp-shadow-overlay-end", ".qp-top-shadow"];
  const revealLines = [
    `      tl.set('[data-composition-id] .bg', { opacity: 1 }, ${cutLocal});`,
    `      tl.set('[data-composition-id] .bg-grid', { opacity: 1 }, ${cutLocal});`,
  ];
  for (const cls of clearList) {
    if (SHADOWS.has(cls)) {
      revealLines.push(`      tl.to('[data-composition-id] ${cls}', { opacity: 0, duration: 0.1, ease: 'none' }, ${clearedLocal});`);
    } else {
      revealLines.push(`      tl.set('[data-composition-id] ${cls}', { opacity: 0 }, ${clearedLocal});`);
    }
  }
  // Timeline holder — extend past content so a seek beyond the last tween doesn't
  // snap decorations back (mirror of motion_builder.py).
  const holder = "      tl.to({}, { duration: 30 }, tl.duration() + 0.1);";
  const inject = `\n${revealLines.join("\n")}\n${holder}\n      `;
  h = h.replace(/(\n[ \t]*)(window\.__timelines\[[^\]]*\]\s*=\s*tl;)/, (m, ws, reg) => `${inject}${reg}`);

  return h;
}

// ─────────────────────────────────────────────────────────────────────────────
// Standalone wrapper: extract the template's inner content (its <div
// data-composition-id> with its own <style> + <script>s), wrap it in a full HTML
// document with a fit-scaler + the __HF_MOTION_API shim.

const FIT_AND_SHIM = `
<script>
(function(){
  var W = 1080, H = 1920;
  // Fit the 1080x1920 composition coordinate space into the iframe viewport.
  // Preview + render iframes both match the video aspect, so this maps 1:1.
  // Guard against a 0-sized viewport (the iframe may not be laid out yet when
  // this first runs) — scaling by 0 would collapse the whole scene to a point
  // and paint nothing. Retry on rAF until the viewport has real dimensions.
  function refit(){
    var root = document.querySelector('[data-composition-id]');
    if(!root) return;
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    if(!vw || !vh){ return requestAnimationFrame(refit); }
    // Center-anchored scale, mirroring harness.js. A top-left/left:0 anchor
    // breaks under the document's dir="rtl": a 1080px root overflowing a
    // narrower viewport gets shifted left off-screen. Centering with
    // translate(-50%,-50%) sidesteps RTL's horizontal-overflow origin.
    root.style.position = 'absolute';
    root.style.left = '50%'; root.style.top = '50%';
    root.style.width = W + 'px'; root.style.height = H + 'px';
    root.style.transformOrigin = 'center center';
    root.style.transform = 'translate(-50%,-50%) scale(' + (vw / W) + ',' + (vh / H) + ')';
  }
  window.addEventListener('resize', refit);
  window.addEventListener('load', refit);
  refit();

  // Scene-video (Stage B): templates like circle-reveal-split keep an embedded
  // speaker video (.hf-scene-video). The host passes its source + base time via
  // URL params (embedSrc = the cut/input video, embedBase = the output/input time
  // that aligns with local seek 0). We feed + sync it so the speaker shows inside
  // the circle/frame, synced to the spoken moment.
  //   exact=1 (render): set currentTime every seek (frame-accurate).
  //   else   (preview): play in real-time, correct only on >0.35s drift (light).
  var _q = new URLSearchParams(location.search);
  var _embedSrc = _q.get('embedSrc');
  var _embedBase = parseFloat(_q.get('embedBase') || '0') || 0;
  var _exact = _q.get('exact') === '1';
  var _scene = null;
  function setupScene(){
    _scene = document.querySelector('.hf-scene-video');
    if(_scene && _embedSrc){
      _scene.muted = true; _scene.playsInline = true; _scene.preload = 'auto';
      _scene.setAttribute('src', _embedSrc);
      try { _scene.load(); } catch(e){}
    }
  }
  setupScene();
  function syncScene(t, embedOverride){
    if(!_scene || !_embedSrc) return;
    // Preview passes embedOverride = the MAIN video's raw input time (which jumps
    // over deleted parts at cuts) so the embedded speaker follows the SAME cut
    // timeline — otherwise it plays the uncut input straight through and shows
    // removed footage mid-motion. Render has no override: embedBase + local maps
    // linearly into the already-cut cut.mp4 (correct).
    var hasOverride = (embedOverride != null && !isNaN(embedOverride));
    var want = hasOverride ? Number(embedOverride) : (_embedBase + Math.max(0, Number(t) || 0));
    if(_exact){
      try { _scene.currentTime = want; } catch(e){}
    } else {
      var cur = _scene.currentTime || 0;
      if(_scene.paused || Math.abs(cur - want) > 0.35){
        try { _scene.currentTime = want; } catch(e){}
        var p = _scene.play(); if(p && p.catch) p.catch(function(){});
      }
    }
  }

  // Template-owned background video (.hf-bg-video) — مثل فوتيج الفلوس في
  // gold-price. بعكس sceneVideo يحتفظ بمصدره الخاص (من أصول القالب) ويُسيَّر
  // بالوقت المحلي للموشن، فالأوفرلي يحمل كليبه الخاص (معاينة==رندر).
  //   exact=1 (render): نضبط currentTime كل فريم (دقّة فريمية).
  //   else   (preview): نشغّله real-time ونصحّح فقط عند انحراف >0.35s.
  var _bgs = Array.prototype.slice.call(document.querySelectorAll('.hf-bg-video'));
  _bgs.forEach(function(v){ v.muted = true; v.playsInline = true; v.preload = 'auto'; });
  function syncBg(t){
    if(!_bgs.length) return;
    var want = Math.max(0, Number(t) || 0);
    _bgs.forEach(function(v){
      if(_exact){
        try { v.currentTime = want; } catch(e){}
      } else {
        var cur = v.currentTime || 0;
        if(v.paused || Math.abs(cur - want) > 0.35){
          try { v.currentTime = want; } catch(e){}
          var p = v.play(); if(p && p.catch) p.catch(function(){});
        }
      }
    });
  }

  // Bind the template's paused GSAP timeline (window.__timelines[...]) to the
  // editor's seek contract (window.__HF_MOTION_API), mirroring harness.js.
  function bind(){
    var keys = window.__timelines ? Object.keys(window.__timelines) : [];
    var tl = window.__timelines && (window.__timelines.main || window.__timelines[keys[0]]);
    if(!tl){ return setTimeout(bind, 20); }
    var duration = tl.duration();
    function applySeek(t, embedOverride){
      var c = Math.max(0, Math.min(duration, Number(t) || 0));
      tl.seek(c, false);   // suppressEvents=false so onUpdate-driven tweens fire
      tl.pause();
      syncScene(t, embedOverride);
      syncBg(t);
    }
    window.__HF_MOTION_API = { tl: tl, applySeek: applySeek, duration: duration };
    window.addEventListener('message', function(e){
      var m = e.data;
      if(!m || typeof m !== 'object') return;
      if(m.type === 'seek'){
        applySeek(m.time, m.embedTime);
        var seq = (typeof m.seq === 'number') ? m.seq : null;
        requestAnimationFrame(function(){ requestAnimationFrame(function(){
          if(window.parent && window.parent !== window){
            window.parent.postMessage({ type: 'hf-frame-rendered', seq: seq, time: m.time }, '*');
          }
        }); });
      } else if(m.type === 'play'){ tl.play(); }
      else if(m.type === 'pause'){ tl.pause(); }
    });
    if(window.parent && window.parent !== window){
      window.parent.postMessage({ type: 'hf-ready', motion: location.pathname }, '*');
    }
    applySeek(0);  // seed the first frame
  }
  bind();
})();
</script>`;

function extractTemplateInner(raw) {
  // Templates are wrapped in <template id="...">...</template>. Pull the inner
  // markup (the <div data-composition-id> with its style + scripts).
  const m = raw.match(/<template\b[^>]*>([\s\S]*?)<\/template>/i);
  return m ? m[1] : raw;
}

function wrapDocument(inner, { focal }) {
  return `<!doctype html>
<html lang="ar">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=1080,initial-scale=1" />
<title>Motion — ${String(focal || "").slice(0, 40)}</title>
<script src="${LOCAL_GSAP}"></script>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  /* Body stays LTR so the scaled 1080px composition root positions physically
     (a root-level dir=rtl shifts the over-wide root off-screen left when the
     iframe viewport is narrower). The composition root itself is RTL below, so
     Arabic word order inside the templates (captions, headlines) is correct —
     matching the skill's 1080px RTL stage. */
  html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; direction: ltr; font-family: 'IBM Plex Sans Arabic', 'Cairo', system-ui, Arial, sans-serif; }
  [data-composition-id] { direction: rtl; }
  /* Hidden until the cut (revealed by the timeline) so #cut shows through the
     entry handoff, plus force-hide the duplicate transition wrappers — the real
     #cut does the visible Kinetic Handoff. */
  [data-composition-id] .bg,
  [data-composition-id] .bg-grid,
  [data-composition-id] .stubbed-video { opacity: 0; }
  [data-composition-id] .orig-wrap,
  [data-composition-id] .return-wrap { opacity: 0 !important; pointer-events: none; }
</style>
</head>
<body>
${inner}
${FIT_AND_SHIM}
</body>
</html>
`;
}

// ─────────────────────────────────────────────────────────────────────────────
// buildMotionTemplate — main entry. Returns { html, timing }.
//
//   timing = {
//     template, cutLocal, clearedLocal, total,
//     noKineticHandoff,            // true → skip #cut Kinetic Handoff
//     visibleDuration,             // clearedLocal - cutLocal — the on-screen scene window
//     seekOffset,                  // = cutLocal — add to (currentTime - startSec) when driving the iframe
//   }
//
// The caller (build-motion-template route) sets the motion's customDuration =
// visibleDuration and stores cutLocal so preview + render drive the iframe with
//   local = (currentTime - motionStart) + cutLocal
// which lands the template's internal CUT exactly at the motion's start.
export async function buildMotionTemplate(templateName, cfg = {}) {
  const reg = TEMPLATE_REGISTRY[templateName];
  if (!reg) throw new Error(`Unknown template '${templateName}'. Known: ${Object.keys(TEMPLATE_REGISTRY).join(", ")}`);

  for (const p of reg.params) {
    if (cfg[p] == null) throw new Error(`Template '${templateName}' missing required param '${p}'`);
  }

  const raw = await readFile(join(TEMPLATES_DIR, reg.file), "utf-8");
  let html = extractTemplateInner(raw);

  // Template-specific content injection.
  html = reg.substitute(html, cfg);

  // Optional user background override (bg-XX.jpg → /backgrounds/<name>).
  if (cfg.background) {
    const bg = /^(\.\/|\/|https?:)/.test(cfg.background) ? cfg.background : `/backgrounds/${cfg.background}`;
    html = html.split('url("' + ASSET_BASE + 'grid-bg.jpg")').join(`url("${bg}")`)
               .split('src="' + ASSET_BASE + 'grid-bg.jpg"').join(`src="${bg}"`);
  }

  const cutLocal = reg.cut_local;
  // Hide decorations 1.0s after the scene starts exiting, capped at template end
  // (mirror of motion_builder.py cleared_local).
  const clearedLocal = Math.min(reg.exit_local + 1.0, reg.total);

  html = customizeTemplate(html, { cutLocal, clearedLocal, sceneVideo: !!reg.sceneVideo });

  const focal = (cfg.words && cfg.words.join(" ")) || (cfg.headline_words && cfg.headline_words.join(" ")) || cfg.headline || cfg.quote || templateName;
  const doc = wrapDocument(html, { focal });

  const visibleDuration = Math.max(0.5, clearedLocal - cutLocal);

  return {
    html: doc,
    timing: {
      template: templateName,
      cutLocal,
      clearedLocal,
      total: reg.total,
      noKineticHandoff: !!reg.no_kinetic_handoff,
      sceneVideo: !!reg.sceneVideo, // shim feeds the embedded speaker video
      bgVideo: !!reg.bgVideo,       // shim seeks the template's own bg video (exact=1 in render)
      visibleDuration,
      seekOffset: cutLocal,
      lead: reg.lead || 0, // تقديم بداية الموشن ليتزامن المحتوى مع الجملة
    },
  };
}
