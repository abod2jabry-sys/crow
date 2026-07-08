// نمط «سبلت موشن» — الموشن العلوي المتواصل.
//
// النصف السفلي: المتكلم (نزول السبلت المعتاد). النصف العلوي: composition واحد
// من HyperFrames يغطّي الفيديو كاملاً (0 → النهاية)، مقسّم لمشاهد قصيرة
// (١.٥–٢ث لكل مشهد) وكل مشهد **بصريّة بطلة تحمل معنى الجملة** — لا نص فقط.
//
// ستايل المالك (2026-07-07):
//   - خلفية بيضاء، تنسيق مرتب وبسيط، مساحات بيضاء واسعة.
//   - كل حركة سلسة: بداية سريعة ونهاية بطيئة (إيزات .out فقط).
//   - كل مشهد يظهر ١.٥–٢ث بالكثير.
//   - **بصريّات تدعم الفكرة** (أيقونة معنى / عدّاد / أعمدة / فقاعات / شريط فيلم…)
//     لا مجرد كابشن يظهر. مبدأ motion-principles: «لا نص يطوف في فراغ».
//
// المعمارية: قوالب بصرية **حتمية** (لا كود AI حر — الذي أنتج نصاً فقط سابقاً).
// لكل مشهد يُختار قالب حسب محتواه (رقم→عدّاد، مقارنة→أعمدة، سؤال→محادثة…) +
// أيقونة معنى من Iconify تُجلب وتُدمج وقت البناء. التوليد فوري وحتمي بالكامل.
//
// الملف الناتج: projects/<id>/hyperframes/topmotion.html — seek-driven بنفس
// بروتوكول harness الموشن (postMessage seek + window.__HF_MOTION_API) فتقوده
// المعاينة بالـ postMessage والرندر بالنداء المباشر — معاينة == رندر.

import { readFile, writeFile, mkdir } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { claudeChat } from "@/lib/claude";

export const TOPMOTION_FILE = "hyperframes/topmotion.html";
const MAX_SCENES = 90;
// مدة المشهد الواحد — طلب المالك: الحد الأدنى ثانية ونص (لا يتغيّر الموشن بسرعة).
const BEAT_TARGET_SEC = 2.0;
const BEAT_MAX_SEC = 2.6;
const BEAT_MIN_SEC = 1.5;

// بالتات فاتحة — خلفية بيضاء + نص داكن + أكسنت واحد رئيسي.
const PALETTES = [
  { bg: "#FFFFFF", panel: "#F4F5F7", text: "#14161C", sub: "#6B7280", accent: "#F97316", accent2: "#0EA5E9" },
  { bg: "#FFFFFF", panel: "#F3F3F8", text: "#12121A", sub: "#71717A", accent: "#6366F1", accent2: "#F43F5E" },
  { bg: "#FFFFFF", panel: "#EFF5F1", text: "#101712", sub: "#6C7A72", accent: "#059669", accent2: "#F59E0B" },
  { bg: "#FFFFFF", panel: "#F6F3F4", text: "#171114", sub: "#7C7076", accent: "#E11D48", accent2: "#2563EB" },
];

const hashSeed = (s) => {
  let h = 2166136261;
  for (const ch of String(s || "")) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return Math.abs(h);
};

// خريطة كلمات→أيقونة معنى (mdi — مملوءة، تُقرأ كبيرة على أبيض). موثوقة الوجود.
const KEYWORD_ICONS = [
  [/(فلوس|مبالغ|تدفع|مدفوع|سعر|أسعار|تكلفة|ريال|دولار|مال)/, "mdi:cash-multiple"],
  [/(وقت|ساع[ةه]|ساعات|دقاي[قك]|دقائق|زمن|أيام|يوم|بطيء|سريع)/, "mdi:clock-outline"],
  [/(مونتاج|قص|يقص|مقص|سكت[ةا]|سكتات|تكرار|تعدي)/, "mdi:content-cut"],
  [/(فيديو|مقطع|مقاطع|ريل|لقط[ةا]|لقطات|شورت)/, "mdi:movie-open-outline"],
  [/(رفع|ترفع|ارفع|تنزيل|حمّل|حمل|أرشيف)/, "mdi:cloud-upload-outline"],
  [/(ذكاء|AI|كلود|Claude|روبوت|أتمت)/, "mdi:robot-happy-outline"],
  [/(شات|كلم|رسال[ةه]|ترسل|تبعث|محادث[ةه]|تكتب)/, "mdi:chat-processing-outline"],
  [/(صوت|مايك|تسجيل|صوتي)/, "mdi:microphone-outline"],
  [/(كابشن|ترجم[ةه]|نص|كلمات)/, "mdi:subtitles-outline"],
  [/(موسيق|مؤثر|أصوات|أغني)/, "mdi:music-note-outline"],
  [/(نشر|منص[ةا]|منصات|تيك ?توك|يوتيوب|انستا|سناب)/, "mdi:share-variant-outline"],
  [/(جاهز|خلص|انته[ىا]|تم|صار|احترافي)/, "mdi:check-circle-outline"],
  [/(فكر[ةه]|أفكار|إبداع|بس?يط|سهل)/, "mdi:lightbulb-on-outline"],
  [/(نمو|زياد[ةه]|ارتفاع|أكثر|تحسّن|أفضل)/, "mdi:trending-up"],
  [/(مشكل[ةه]|صعب|معان[ةا]|تعب|مل)/, "mdi:emoticon-sad-outline"],
];
const DEFAULT_ICON = "mdi:star-four-points-outline";
function iconForText(text) {
  for (const [re, icon] of KEYWORD_ICONS) if (re.test(text || "")) return icon;
  return DEFAULT_ICON;
}

// شعارات براندات حقيقية (من طقم logos: الملوّن الرسمي في Iconify). عند ذكر
// التطبيق/الشركة في الكلام نعرض شعارها الفعلي بدل أيقونة عامة (طلب المالك:
// «يكون عنده وصول يجيب شعار كلود» — المصدر Iconify، بلا مفاتيح ولا حقوق).
const BRAND_ICONS = [
  [/(كلود|claude|anthropic|أنثروبيك)/i, "logos:claude-icon", "Claude"],
  [/(شات ?جي ?بي ?تي|chatgpt|جي ?بي ?تي|gpt|open ?ai|أوبن ?اي)/i, "logos:openai-icon", "ChatGPT"],
  [/(تيك ?توك|tiktok)/i, "logos:tiktok-icon", "TikTok"],
  [/(يوتيوب|youtube|يوتوب)/i, "logos:youtube-icon", "YouTube"],
  [/(انستقرام|انستا|instagram|إنستغرام)/i, "logos:instagram-icon", "Instagram"],
  [/(سناب ?شات|سناب|snapchat)/i, "logos:snapchat", "Snapchat"],
  [/(قوقل|جوجل|google)/i, "logos:google-icon", "Google"],
  [/(تويتر|twitter|منص[ةه] ?(x|إكس))/i, "logos:x", "X"],
  [/(واتساب|whatsapp|واتس)/i, "logos:whatsapp-icon", "WhatsApp"],
  [/(فيسبوك|facebook|فيس ?بوك)/i, "logos:facebook", "Facebook"],
];
// يرجّع { icon, name } لو فيه براند بالنص، وإلا null.
function detectBrand(text) {
  for (const [re, icon, name] of BRAND_ICONS) if (re.test(text || "")) return { icon, name };
  return null;
}

// أيقونة ثانوية (للمشاهد ذات الأيقونتين — مقارنة/محادثة).
function secondaryIcon(primary) {
  const alts = ["mdi:lightbulb-on-outline", "mdi:check-circle-outline", "mdi:rocket-launch-outline", "mdi:heart-outline"];
  return alts.find((a) => a !== primary) || "mdi:star-outline";
}

// اختيار القالب حسب محتوى الجملة (حتمي، مربوط بالكلام). القوالب المفروضة
// بالمحتوى لها الأولوية؛ والباقي "عام" يُوزَّع لاحقاً بلا تكرار متتالٍ.
const AR_DIGITS = /[٠-٩0-9]/;
const CMP_WORDS = /(أكثر|أقل|بدل|مقابل|أفضل|أحسن|أسرع|vs|في المقابل|عكس)/;
const Q_WORDS = /(\?|؟|كيف|ليش|وش|ايش|متى|وين|هل )/;
const CUT_WORDS = /(قص|يقص|مقص|سكت|تكرار|مونتاج|رتّب|رتب)/;
const DONE_WORDS = /(جاهز|خلص|انته|تم|احترافي|بضغط|بسهول)/;
const UP_WORDS = /(نمو|زياد|ارتفاع|تحسّن|تطور|أعلى)/;
const LIST_WORDS = /(ميزات|خطوات|أشياء|اشياء|نقاط|أول|ثاني|ثالث|عناصر|أدوات|خيارات|ثلاث)/;

// أنماط التحوّل (X→Y) — أهم قالب «يشرح بدون صوت»: تقليص/تحويل قيمة لأخرى.
const TIME_LONG = /(دقيق|دقاي|ساع)/;         // دقيقة/دقائق/ساعة
const TIME_SHORT = /(ثاني|ثواني|لحظ)/;        // ثانية/ثواني/لحظة
const NUM_WORDS = new Set(["خمس","خمسة","عشر","عشرة","ثلاث","ثلاثة","اربع","أربع","اربعة","أربعة","ست","ستة","سبع","سبعة","ثمان","ثمانية","تسع","تسعة","عشرين","ثلاثين","اربعين","خمسين","مية","مئة","الف","ألف","دقيقتين","ساعتين"]);
const isNumTok = (w) => /[٠-٩0-9]/.test(w || "") || NUM_WORDS.has((w || "").replace(/[.،,:؛!؟?"'()\-–—…]/g, "").trim());

// يستخرج زوج التحوّل {from, to} من كلمات البيت، أو null.
function transformPair(words) {
  const toks = (words || []).map((w) => (w.text || w));
  const clean = (w) => (w || "").replace(/[.،,:؛!؟?"'()\-–—…]/g, "").trim();
  // وحدة + الرقم قبلها إن وُجد.
  const findUnit = (re) => {
    for (let i = 0; i < toks.length; i++) {
      if (re.test(clean(toks[i]))) {
        const num = i > 0 && isNumTok(toks[i - 1]) ? clean(toks[i - 1]) + " " : "";
        return num + clean(toks[i]);
      }
    }
    return null;
  };
  // 1) وقت طويل → وقت قصير (مثال المالك: خمس دقايق ← ثانية).
  const lo = findUnit(TIME_LONG), sh = findUnit(TIME_SHORT);
  if (lo && sh) return { from: lo, to: sh };
  // 2) «من X ... الى/إلى Y».
  const im = toks.findIndex((w) => /^من$/.test(clean(w)));
  const it = toks.findIndex((w) => /^(الى|إلى)$/.test(clean(w)));
  if (im !== -1 && it !== -1 && it > im) {
    const grab = (idx) => { let v = clean(toks[idx] || ""); if (isNumTok(toks[idx]) && toks[idx + 1]) v += " " + clean(toks[idx + 1]); return v; };
    const f = grab(im + 1), t = grab(it + 1);
    if (f && t) return { from: f, to: t };
  }
  return null;
}

// قالب مفروض بالمحتوى، أو null (⇒ من التدوير العام). التحوّل له الأولوية.
function forcedTemplate(text, words) {
  const t = text || "";
  if (transformPair(words)) return "transform";
  if (AR_DIGITS.test(t) && t.replace(/[^٠-٩0-9]/g, "").length <= 4) return "counter";
  if (CMP_WORDS.test(t)) return "bars";
  if (Q_WORDS.test(t)) return "chat";
  if (CUT_WORDS.test(t)) return "filmstrip";
  if (LIST_WORDS.test(t)) return "tiles";
  if (DONE_WORDS.test(t)) return "celebrate";
  if (UP_WORDS.test(t)) return "bars";
  return null;
}

// القوالب العامة (بلا سياق قوي) — تُوزَّع بالتناوب بلا تكرار متتالٍ. طلب المالك:
// قلّل الأيقونات واعتمد التصميم اليدوي والموشن المعبّر — فالأغلبية جُمل حركية
// وأشكال، وأيقونة واحدة فقط (wordmark بشارة صغيرة) للتنويع كل عدة مشاهد.
const GENERIC_POOL = ["bigStatement", "kineticPhrase", "stackLines", "markerSweep", "growthReveal", "bigStatement", "kineticPhrase", "stackLines"];

// أول رقم غربي في النص (للعدّاد) — نحوّل العربية إن لزم.
function extractNumber(text) {
  const norm = (text || "").replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d));
  const m = norm.match(/\d{1,4}/);
  return m ? parseInt(m[0], 10) : null;
}

// بناء المشاهد من الكابشن (توقيت ناتج): تقطيع كل جملة لبيتات ١.٥–٢ث.
export function buildTopMotionScenes(captions, totalSec) {
  const blocks = (Array.isArray(captions) ? captions : [])
    .filter((b) => b && (b.endTime ?? 0) > (b.startTime ?? 0) && (b.text || "").trim())
    .map((b) => ({
      start: Math.max(0, b.startTime),
      end: Math.min(totalSec, b.endTime),
      words: (b.words || []).filter((w) => (w.text || "").trim()),
      text: b.text.trim(),
    }))
    .filter((b) => b.end - b.start > 0.15);

  const beats = [];
  for (const b of blocks) {
    const D = b.end - b.start;
    if (D <= BEAT_MAX_SEC || b.words.length < 3) {
      beats.push({ start: b.start, end: b.end, words: b.words, text: b.text });
      continue;
    }
    const n = Math.ceil(D / BEAT_TARGET_SEC);
    const cuts = [b.start];
    for (let k = 1; k < n; k++) {
      const target = b.start + (D * k) / n;
      let best = null, bestDist = Infinity;
      for (const w of b.words) {
        const t = w.globalStart;
        if (t == null || t <= cuts[cuts.length - 1] + 0.4) continue;
        const d = Math.abs(t - target);
        if (d < bestDist) { bestDist = d; best = t; }
      }
      if (best != null) cuts.push(best);
    }
    cuts.push(b.end);
    for (let k = 0; k + 1 < cuts.length; k++) {
      const ws = b.words.filter((w) => (w.globalStart ?? b.start) >= cuts[k] - 1e-4 && (w.globalStart ?? b.start) < cuts[k + 1] - 1e-4);
      beats.push({ start: cuts[k], end: cuts[k + 1], words: ws, text: ws.map((w) => w.text).join(" ") || b.text });
    }
  }

  const merged = [];
  for (const bt of beats) {
    const last = merged[merged.length - 1];
    if (last && (last.end - last.start) < BEAT_MIN_SEC) {
      last.end = bt.end; last.words = [...last.words, ...bt.words]; last.text = `${last.text} ${bt.text}`.trim();
    } else merged.push({ ...bt });
  }
  if (merged.length >= 2) {
    const last = merged[merged.length - 1];
    if (last.end - last.start < BEAT_MIN_SEC * 0.7) {
      const prev = merged[merged.length - 2];
      prev.end = last.end; prev.words = [...prev.words, ...last.words]; merged.pop();
    }
  }

  // دمج بيت «وقت طويل» مع بيت «وقت قصير» لاحق (ولو بينهما بيت واحد) ليعرض قالب
  // التحوّل الطرفين معاً (مثال المالك: «خمس دقائق» ← «ثانية» = مشهد يبيّن التقليص).
  // استثناء مقصود لقاعدة الـ٢ث لأن هذا المعنى «يشرح بدون صوت».
  for (let k = 0; k < merged.length; k++) {
    const a = merged[k];
    if (!TIME_LONG.test(a.text) || TIME_SHORT.test(a.text)) continue;
    for (let j = k + 1; j <= k + 2 && j < merged.length; j++) {
      if (TIME_SHORT.test(merged[j].text) && (merged[j].end - a.start) <= 6.5) {
        for (let m = k + 1; m <= j; m++) { a.end = merged[m].end; a.words = [...a.words, ...merged[m].words]; a.text = `${a.text} ${merged[m].text}`.trim(); }
        merged.splice(k + 1, j - k);
        break;
      }
    }
  }

  // الكلمة المفتاحية للمشهد — النص العلوي مجرد مصطلح مفتاحي، لا الجملة كاملة
  // (طلب المالك: الموشن يشرح بصرياً، والكابشن السفلي يعرض كل الكلام). نتجنّب
  // كلمات الحشو ونفضّل: الكلمة التي طابقت أيقونة → المشدَّدة → أطول كلمة محتوى.
  const STOP = new Set(["من","في","على","الى","إلى","عن","مع","هذا","هذه","هذي","اللي","يعني","ممكن","كان","كانت","بعد","قبل","كل","لكن","او","أو","لـ","انك","إنك","ان","إن","انت","أنت","انا","أنا","هو","هي","بس","عشان","لان","لأن","صار","يصير","اذا","إذا","التي","الذي","وش","ايش","كيف","ليش","قد","ما","لا","و","ف","ب","ل","هنا","هناك","علشان","مثل","زي","حتى","ثم","اي","أي"]);
  const cleanW = (w) => (w || "").replace(/[.،,:؛!؟?"'()\-–—…]/g, "").trim();
  const isFiller = (w) => { const c = cleanW(w); return !c || c.length < 3 || STOP.has(c) || /^[.…\-–—]+$/.test(w); };
  const focalOf = (bt) => {
    const words = (bt.words || []).map((w) => w.text);
    // 1) كلمة طابقت أيقونة معنى (الأكثر دلالة على موضوع الجملة).
    for (const w of words) { const c = cleanW(w); if (c && !STOP.has(c)) for (const [re] of KEYWORD_ICONS) if (re.test(c)) return c; }
    // 2) المشدَّدة (emph) إن لم تكن حشواً.
    const emph = (bt.words || []).find((w) => w.emph && !isFiller(w.text));
    if (emph) return cleanW(emph.text);
    // 3) أطول كلمة محتوى.
    let best = "";
    for (const w of words) { const c = cleanW(w); if (!isFiller(w) && c.length > best.length) best = c; }
    return best; // فارغ ⇒ المشهد يعتمد على البصريّة وحدها.
  };

  // الجملة المفتاحية — النص العلوي يعرض **جملة/عبارة** (لا كلمة) مقتطعة من
  // بداية/نهاية الحشو (طلب المالك: تطلع جملة، والموشن يشرح المعنى).
  const phraseOf = (bt) => {
    const ws = (bt.words || []).map((w) => w.text);
    let a = 0, b = ws.length;
    while (a < b && isFiller(ws[a])) a++;
    while (b > a && isFiller(ws[b - 1])) b--;
    let span = ws.slice(a, b);
    if (!span.length) span = ws.filter((w) => cleanW(w));
    if (!span.length) span = ws;
    if (span.length > 7) span = span.slice(0, 7);
    return span.map((w) => cleanW(w)).filter(Boolean).join(" ").trim();
  };

  const scenes = merged.slice(0, MAX_SCENES).map((bt, i) => {
    const text = bt.text.replace(/\s+/g, " ").trim().slice(0, 120);
    const focal = focalOf(bt).slice(0, 40);
    const phrase = phraseOf(bt).slice(0, 70);
    // براند مذكور → قالب الشعار بشعاره الحقيقي (له الأولوية على بقية القوالب).
    const brand = detectBrand(text);
    const tpair = transformPair(bt.words);
    return {
      i,
      start: Math.round(bt.start * 1000) / 1000,
      end: Math.round(Math.min(bt.end, totalSec) * 1000) / 1000,
      text,
      phrase: brand ? brand.name : (phrase || focal),
      focal: brand ? brand.name : focal,
      template: brand ? "brand" : (forcedTemplate(text, bt.words) || "__generic"),
      icon: brand ? brand.icon : iconForText(text),
      icon2: null, // يُملأ أدناه للقوالب ذات أيقونتين
      number: extractNumber(text),
      transform: tpair, // { from, to } لقالب التحوّل
      brand: !!brand,
    };
  }).filter((s) => s.end - s.start > 0.4);

  // تمريرة مانعة التكرار: لا يظهر نفس القالب في مشهدين متتاليين — المشاهد
  // العامة تأخذ من التدوير، والمفروضة المكرّرة تُبدَّل لقالب عام مناسب. هذا
  // يعطي التنوّع والتناسق الذي طلبه المالك بدل تكرار heroIcon كثيراً.
  let gi = hashSeed("gpool") % GENERIC_POOL.length;
  const nextGeneric = (avoid) => {
    for (let k = 0; k < GENERIC_POOL.length; k++) {
      const t = GENERIC_POOL[(gi + k) % GENERIC_POOL.length];
      if (t !== avoid) { gi = (gi + k + 1) % GENERIC_POOL.length; return t; }
    }
    gi = (gi + 1) % GENERIC_POOL.length;
    return GENERIC_POOL[gi];
  };
  let prevT = null;
  for (const s of scenes) {
    if (s.template === "__generic") {
      s.template = nextGeneric(prevT);
    } else if (s.template === prevT && !s.brand) {
      // قالب مفروض تكرّر متتالياً (عمودان مثلاً) → بدّله لعام متنوّع.
      s.template = nextGeneric(prevT);
    }
    // أيقونتان متجاورتان متطابقتان بقالبين متشابهين تبدو تكراراً — القالب
    // مختلف الآن أصلاً، فيكفي. لكن نضمن ثانوية للقوالب ذات الأيقونتين.
    if (s.template === "bars" || s.template === "chat" || s.template === "tiles") s.icon2 = secondaryIcon(s.icon);
    prevT = s.template;
  }
  return scenes;
}

// جلب SVG أيقونة من Iconify ودمجه (currentColor → يرث لون الحاوية).
async function fetchIconSvg(name) {
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`https://api.iconify.design/${name}.svg?height=200`, { signal: ctrl.signal });
    clearTimeout(to);
    if (!r.ok) return null;
    const svg = await r.text();
    if (!svg.startsWith("<svg")) return null;
    // نضمن التمدد الكامل داخل الحاوية.
    return svg.replace("<svg ", '<svg style="width:100%;height:100%;display:block" ');
  } catch { return null; }
}

// SVG احتياطي بسيط (نجمة) لو فشل الجلب — يبقى المشهد ببصريّة.
const FALLBACK_SVG = '<svg viewBox="0 0 24 24" style="width:100%;height:100%;display:block"><path fill="currentColor" d="m12 2l2.4 7.4H22l-6 4.6l2.3 7.4l-6.3-4.6L5.7 21L8 14L2 9.4h7.6z"/></svg>';

// أسماء أيقونات Iconify مذكورة داخل كود AI (prefix:name) — نجلبها لاحقاً.
function extractIconNames(code) {
  const out = new Set();
  const re = /["']([a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*)["']/gi;
  let m;
  while ((m = re.exec(code || ""))) {
    const n = m[1];
    // استبعد نِسَب CSS أو قيم مثل url: ونحوها — نقبل بادئات Iconify الشائعة.
    if (/^(mdi|tabler|solar|ph|lucide|logos|carbon|ri|bi|fluent|fluent-emoji|fluent-emoji-flat|material-symbols|hugeicons|streamline|ic|majesticons|iconoir|gg|akar-icons|mingcute|line-md|simple-icons|fa6-solid|fa-solid|heroicons|octicon):/i.test(n)) out.add(n);
  }
  return out;
}

async function fetchIconsMap(names) {
  const map = {};
  await Promise.all([...names].map(async (n) => { map[n] = (await fetchIconSvg(n)) || FALLBACK_SVG; }));
  return map;
}

// ─────────── توليد المشاهد بالذكاء (تصميم حر لكل جملة) ───────────
// طلب المالك: لا قوالب ثابتة تتكرر — الذكاء يصمّم كل مشهد بحرية حسب معناه.
// نزوّده بعُدّة أدوات جاهزة (ctx) + قواعد صارمة + ملخّص المشاهد السابقة (منع
// التكرار). كل مشهد <script> مستقل + fallback حتمي عند الفشل.
const SCENES_PER_CALL = 4;

function buildAIPrompt({ scenes, palette, W, H, prev }) {
  const list = scenes.map((s) => `- مشهد ${s.i} (مدة ${(s.end - s.start).toFixed(2)}ث): الجملة كاملة «${s.text}» · العبارة المعروضة «${s.phrase}» · الكلمة المفتاحية «${s.focal}»`).join("\n");
  const prevBlock = prev.length ? `\nمشاهد صُمّمت قبله (لا تكرّر نفس التخطيط/الأيقونة/الفكرة — اختلف عنها بوضوح):\n${prev.slice(-6).map((p) => `  • مشهد ${p.i}: ${p.summary}`).join("\n")}\n` : "";
  return `أنت مصمم موشن جرافيك محترف. صمّم مشاهد لطبقة موشن **علوية فوق متحدّث** (سبلت). المسرح ${W}×${H} بكسل، اتجاه RTL، خلفية بيضاء يرسمها النظام.

الهدف الأول (إلزامي): **الموشن يشرح معنى الجملة بصرياً — مفهوم ٨٠٪ بدون صوت.** ابنِ رسماً/شكلاً/تحوّلاً/مقارنة/عملية تُجسّد الفكرة (مو نص فقط). العبارة تظهر كمساند، والبطل بصريّة تمثّل المعنى.

قواعد إلزامية:
0) **التخطيط والتمركز (الأهم — لا تكسره)**: ضع **كل** عناصرك داخل حاوية واحدة متمركزة تنشئها هكذا:
   const wrap = el("div", "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;text-align:center;width:100%;height:100%;padding:70px;");
   root.appendChild(wrap);
   ثم أضف كل عناصرك داخل wrap (wrap.appendChild). ❌ **ممنوع position:absolute للمحتوى** (الأشكال/النص/الأيقونات) — فقط deco() للخلفية. الصفوف الأفقية اجعلها flex مع flex-wrap لئلا تطفح. كل شيء متمركز أفقياً وعمودياً وداخل هامش ٧٠px.
1) صمّم **كل مشهد مختلف** — لا تكرّر تخطيطاً أو أيقونة أو فكرة استُعملت قبل (انظر السابقة). كن مبدعاً ومتنوّعاً.
2) **املأ الإطار**: عناصر كبيرة. العنوان ≈ ${Math.round(H * 0.075)}px، البطل البصري ≈ ${Math.round(H * 0.3)}px. قِس نسبةً لـ H=${H}. لا تتجاوز عرض ${W - 200}px لأي صف (استخدم flex-wrap).
3) خلفية بيضاء، نص داكن c.text + أكسنت واحد c.accent (وc.accent2 نادراً). لا ألوان خارج البالتة.
4) **الإيزات .out فقط** (power2.out/power3.out/power4.out/expo.out) — بداية سريعة نهاية بطيئة. ❌ ممنوع in/inOut/back/elastic/bounce/steps.
5) **حركة مستمرة** طوال المشهد (لا تجميد). أول حركة عند 0.05-0.15.
6) حتمية: ممنوع Math.random (استخدم rand())، Date، setTimeout، setInterval، requestAnimationFrame، repeat:-1 (التكرار محدود).
7) العدّادات الرقمية: value(at, d, from, to, ease, fn) فقط.
8) JS عادي، بلا نص </scr+ipt.

العُدّة المتاحة داخل ctx (استخدمها، لا تعيد تعريفها):
- root: عنصر المشهد (أضف عناصرك فيه فقط)
- tl: gsap timeline محلي (الزمن 0=بداية المشهد، dur=نهايته) — ضع الحركات هنا (tl.fromTo/tl.to/tl.set)
- dur, s (فيه s.text/s.phrase/s.focal), W, H
- c: { bg, text, sub, accent, accent2, panel }
- el(tag, css, htmlOptional) → عنصر DOM
- icon(name, sizePx, color) → عنصر أيقونة؛ name أي اسم Iconify (mdi/tabler/solar/ph/lucide...)، وللتطبيقات/الشركات شعار حقيقي logos:<اسم>-icon
- drawArc(size, strokeColor, strokeWidth) → { node, path } قوس/حلقة تُرسم؛ prepDraw(path) يرجّع الطول L لاستخدامه: tl.fromTo(path,{strokeDashoffset:L},{strokeDashoffset:0,duration:0.6,ease:"power2.out"},t)
- fit(text, base, maxChars) → حجم خط يتقلّص للطويل
- phrase(text, hlWord, base, hlColor, txtColor, maxW) → صندوق جملة (الكلمة المفتاحية بلون hlColor). عناصره class="bp-w" (تقدر تحرّكها بالستاغر)
- deco(variant) → يضيف زخرفة خلفية متحركة تلقائياً (نقاط/حلقة باهتة) — ناديه مرة لملء الفراغ
- value(at, d, from, to, ease, fn) → عدّاد seek-safe
- rand() → عشوائي مبذور [0,1)

المشاهد المطلوبة الآن:
${list}
${prevBlock}
مثال هيكل صحيح (التزم بهذا الشكل — المحتوى داخل wrap متمركز):
// ===SCENE 0===
__scenes[0] = function(ctx){ const { root, tl, dur, s, W, H, c, el, icon, drawArc, prepDraw, fit, phrase, deco, value, rand } = ctx;
  deco(0);
  const wrap = el("div","display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;text-align:center;width:100%;height:100%;padding:70px;"); root.appendChild(wrap);
  const ic = icon("mdi:content-cut", Math.round(H*0.26), c.accent); wrap.appendChild(ic);
  const p = phrase(s.phrase, s.focal, Math.round(H*0.055), c.accent, c.text, W-260); wrap.appendChild(p);
  tl.fromTo(ic,{opacity:0,scale:0.5},{opacity:1,scale:1,duration:0.5,ease:"power4.out"},0.08);
  tl.fromTo(wrap.querySelectorAll(".bp-w"),{opacity:0,y:20},{opacity:1,y:0,duration:0.4,ease:"power2.out",stagger:0.05},0.25);
  tl.to(ic,{y:-14,duration:Math.max(0.6,dur-0.3),ease:"power2.out"},0.3);
};

صيغة المخرج (حرفياً، بلا شرح خارجها) لكل مشهد بالترتيب:
// ===SCENE <i>===
__scenes[<i>] = function(ctx){ const { root, tl, dur, s, W, H, c, el, icon, drawArc, prepDraw, fit, phrase, deco, value, rand } = ctx; /* تصميمك الحر — لكن نفس هيكل التمركز */ };`;
}

function sanitizeAICode(code, i) {
  if (!code) return null;
  let body = code.trim().replace(/^```[a-z]*\s*\n?/i, "").replace(/```\s*$/i, "").trim();
  if (!body.includes(`__scenes[${i}]`)) return null;
  const FORBIDDEN = [
    /Math\.random\s*\(/, /Date\.now\s*\(/, /new\s+Date\s*\(/, /setInterval\s*\(/, /setTimeout\s*\(/,
    /requestAnimationFrame\s*\(/, /repeat\s*:\s*-1/, /<\/scr\s*ipt/i, /<\/script/i, /document\.body/, /document\.write/,
    /\bfetch\s*\(/, /XMLHttpRequest/, /\bimport\s*\(/, /\bwindow\s*\.\s*location/,
    /ease\s*:\s*["'][^"']*\.(in|inOut)\b/, /ease\s*:\s*["'](back|elastic|bounce|steps)/,
  ];
  for (const re of FORBIDDEN) if (re.test(body)) return null;
  try { new Function("__scenes", body); } catch { return null; }
  return body;
}

// وصف موجز لمشهد (لتغذية منع التكرار في الدفعات التالية).
function summarizeCode(body) {
  const icons = [...extractIconNames(body)].slice(0, 3);
  const bits = [];
  if (icons.length) bits.push("أيقونات: " + icons.join(","));
  if (/drawArc|strokeDashoffset/.test(body)) bits.push("قوس/رسم");
  if (/value\s*\(/.test(body)) bits.push("عدّاد");
  if (/scaleY|height:/.test(body) && /bar|عمود/i.test(body)) bits.push("أعمدة");
  if (/rotation|orbit|rotate/i.test(body)) bits.push("دوران");
  return bits.join(" · ") || "تصميم نصّي";
}

async function generateSceneCodesAI(scenes, palette, W, H) {
  const codes = new Map();
  const prev = [];
  for (let at = 0; at < scenes.length; at += SCENES_PER_CALL) {
    const chunk = scenes.slice(at, at + SCENES_PER_CALL);
    let aiText = "";
    try {
      aiText = await claudeChat(buildAIPrompt({ scenes: chunk, palette, W, H, prev }), {
        max_tokens: 8000, temperature: 0.9, model: process.env.MOTION_DESIGN_MODEL || undefined,
      });
    } catch (e) { console.error(`[topmotion:ai] chunk @${at} failed:`, e?.message); aiText = ""; }
    const parts = aiText.split(/\/\/\s*===SCENE\s+(\d+)\s*===/);
    for (let p = 1; p + 1 < parts.length; p += 2) {
      const idx = parseInt(parts[p], 10);
      const clean = sanitizeAICode(parts[p + 1], idx);
      if (clean != null) { codes.set(idx, clean); prev.push({ i: idx, summary: summarizeCode(clean) }); }
    }
    for (const s of chunk) if (!codes.has(s.i)) prev.push({ i: s.i, summary: "(fallback)" });
  }
  return codes;
}

const jsonForScript = (obj) => JSON.stringify(obj).replace(/</g, "\\u003c");

// الأسمبلر: يبني topmotion.html — تصاميم AI الحرة (لكل مشهد <script> مستقل) +
// محرّك القوالب الاحتياطي والعُدّة.
export function assembleTopMotionHtml({ scenes, codes, iconSvgs, palette, W, H, totalSec }) {
  const sceneScripts = scenes.map((s) => {
    const code = codes && codes.get ? codes.get(s.i) : (codes && codes[s.i]);
    return code
      ? `<script>/* SCENE ${s.i} (ai) */\ntry { ${code} } catch (e) { console.warn("scene ${s.i} def error", e); }\n</script>`
      : "";
  }).filter(Boolean).join("\n");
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
<script src="/motion/hyperframes/lib/gsap.min.js"></script>
</head>
<body>
<script>
  window.HF_TM = ${jsonForScript({ W, H, duration: totalSec, palette, scenes })};
  window.HF_ICONS = ${jsonForScript(iconSvgs)};
  window.__scenes = {};
</script>
${sceneScripts}
<script>
${TEMPLATE_ENGINE}
</script>
</body>
</html>
`;
}

// ── محرّك القوالب (يُدمج كنص داخل الصفحة) ──
// كل دالة قالب تبني DOM داخل root وتضيف حركاتها على tl المحلي (0..dur).
// كل الإيزات .out (بداية سريعة نهاية بطيئة)، وكل مشهد فيه بصريّة بطلة + حركة مستمرة.
const TEMPLATE_ENGINE = `
(function () {
  const TM = window.HF_TM, ICONS = window.HF_ICONS;
  const W = TM.W, H = TM.H, c = TM.palette;
  const CX = W / 2;

  // ── المسرح ──
  document.body.innerHTML =
    '<div id="tm-fit" style="position:absolute;inset:0;overflow:hidden;">' +
      '<div id="tm-stage" style="position:absolute;left:50%;top:50%;width:' + W + 'px;height:' + H + 'px;overflow:hidden;direction:rtl;background:' + c.bg + ';transform:translate(-50%,-50%);transform-origin:center center;">' +
        '<div id="tm-bg" style="position:absolute;inset:0;"></div>' +
        '<div id="tm-scenes" style="position:absolute;inset:0;transform:scale(1.0);transform-origin:center center;"></div>' +
      '</div>' +
    '</div>';
  const fitEl = document.getElementById("tm-fit"), stage = document.getElementById("tm-stage");
  function refit() { const s = Math.min(fitEl.clientWidth / W, fitEl.clientHeight / H) || 1; stage.style.transform = "translate(-50%,-50%) scale(" + s + ")"; }
  window.addEventListener("resize", refit); refit();

  // خلفية بيضاء ناعمة: شبكة خفيفة جداً + لمستا لون تنجرفان ببطء.
  document.getElementById("tm-bg").innerHTML =
    '<div style="position:absolute;inset:0;opacity:0.5;background-image:linear-gradient(rgba(20,22,28,0.05) 1px,transparent 1px),linear-gradient(90deg,rgba(20,22,28,0.05) 1px,transparent 1px);background-size:120px 120px;"></div>' +
    '<div id="tm-glow-a" style="position:absolute;top:-24%;right:-12%;width:52%;aspect-ratio:1;border-radius:50%;background:radial-gradient(circle,' + c.accent + '12,transparent 62%);"></div>' +
    '<div id="tm-glow-b" style="position:absolute;bottom:-28%;left:-14%;width:58%;aspect-ratio:1;border-radius:50%;background:radial-gradient(circle,' + c.accent2 + '0e,transparent 60%);"></div>';

  // ── أدوات ──
  function el(tag, css, html) { const e = document.createElement(tag); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; return e; }
  function fit(text, base, maxChars) { const len = [...(text || "")].length; if (len <= (maxChars || 14)) return base; return Math.max(Math.round(base * 0.42), Math.round(base * ((maxChars || 14) / len))); }
  function iconBox(name, size, color) {
    const b = el("div", "width:" + size + "px;height:" + size + "px;color:" + color + ";");
    b.innerHTML = ICONS[name] || ICONS[Object.keys(ICONS)[0]] || "";
    return b;
  }
  // حلقة/خط SVG يرسم نفسه (stroke-dashoffset). يرجّع { node, path }.
  function drawArc(size, stroke, sw, dOverride) {
    const wrap = el("div", "position:absolute;");
    const d = dOverride || ("M " + (size * 0.5) + " " + (sw) + " A " + (size / 2 - sw) + " " + (size / 2 - sw) + " 0 1 1 " + (size * 0.5 - 0.1) + " " + sw);
    wrap.innerHTML = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" style="overflow:visible"><path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linecap="round"/></svg>';
    return { node: wrap, path: wrap.querySelector("path") };
  }
  function prepDraw(path) { const L = path.getTotalLength(); path.style.strokeDasharray = L; path.style.strokeDashoffset = L; return L; }

  // نص العبارة (كلمات تدخل هادئة) — يرجّع الحاوية + عناصر الكلمات.
  function phrase(text, size, color, weight, maxW) {
    const box = el("div", "display:flex;flex-wrap:wrap;gap:0 10px;justify-content:center;max-width:" + (maxW || (W - 200)) + "px;");
    (text || "").split(/\\s+/).filter(Boolean).slice(0, 10).forEach(function (w) {
      const sp = el("span", "font-size:" + size + "px;font-weight:" + (weight || 500) + ";color:" + color + ";line-height:1.55;", w);
      sp.className = "ph-w"; box.appendChild(sp);
    });
    return box;
  }
  var cleanW = function (w) { return (w || "").replace(/[.،,:؛!؟?"'()\\-–—…]/g, "").trim(); };
  // جملة العنوان: كلمات كبيرة (bold) بسطر أو سطرين، الكلمة المفتاحية بلون الأكسنت.
  // هذا هو النص الأساسي بكل مشهد (طلب المالك: تطلع جملة، والموشن يشرح المعنى).
  function bigPhrase(text, hl, base, hlColor, txtColor, maxW) {
    const box = el("div", "display:flex;flex-wrap:wrap;gap:2px 12px;justify-content:center;align-items:baseline;text-align:center;line-height:1.3;max-width:" + (maxW || (W - 200)) + "px;");
    const h = cleanW(hl);
    (text || "").split(/\\s+/).filter(Boolean).slice(0, 8).forEach(function (w) {
      const isHl = h && cleanW(w) === h;
      const sp = el("span", "font-weight:800;font-size:" + base + "px;color:" + (isHl ? hlColor : txtColor) + ";", w);
      sp.className = "bp-w"; box.appendChild(sp);
    });
    return box;
  }

  // زخرفة خلفية متحركة تملأ الفراغ فوق/تحت النص (حلقة باهتة + كتلة + خطوط) —
  // تعطي إحساس التصميم والحركة بدون منافسة النص. تُنشّط على tl (seek-safe).
  function addDeco(root, tl, dur, variant) {
    const ring = el("div", "position:absolute;top:26px;right:64px;width:190px;height:190px;border-radius:50%;border:3px solid " + c.accent + "26;");
    const blob = el("div", "position:absolute;bottom:44px;left:70px;width:120px;height:120px;border-radius:32px;background:" + c.accent2 + "12;");
    const dotsWrap = el("div", "position:absolute;" + (variant % 2 ? "top:70px;left:90px;" : "bottom:80px;right:110px;") + "display:flex;gap:14px;");
    for (let i = 0; i < 3; i++) dotsWrap.appendChild(el("div", "width:16px;height:16px;border-radius:50%;background:" + (i === 1 ? c.accent : c.accent + "55") + ";"));
    root.appendChild(ring); root.appendChild(blob); root.appendChild(dotsWrap);
    tl.fromTo(ring, { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.6, ease: "power2.out" }, 0.08);
    tl.to(ring, { x: -22, y: 26, duration: Math.max(0.8, dur - 0.2), ease: "power1.out" }, 0.2);
    tl.fromTo(blob, { opacity: 0, rotation: -18, scale: 0.7 }, { opacity: 1, rotation: 0, scale: 1, duration: 0.6, ease: "power3.out" }, 0.16);
    tl.to(blob, { rotation: 14, y: -14, duration: Math.max(0.8, dur - 0.2), ease: "power1.out" }, 0.24);
    const dEls = dotsWrap.children; const cyc = 0.6, reps = Math.max(0, Math.ceil((dur - 0.3) / cyc) - 1);
    for (let i = 0; i < 3; i++) tl.fromTo(dEls[i], { opacity: 0.3, y: 0 }, { opacity: 1, y: -8, duration: cyc / 2, ease: "power1.out", yoyo: true, repeat: reps }, 0.3 + i * 0.08);
  }
  // دخول نص متنوّع (٤ أنماط، كلها .out) — يعطي «حركات مختلفة» للنص حسب المشهد.
  function varyWords(tl, els, variant, at) {
    at = at == null ? 0.1 : at;
    if (variant === 0) tl.fromTo(els, { opacity: 0, y: 38, filter: "blur(5px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.5, ease: "power3.out", stagger: 0.07 }, at);
    else if (variant === 1) tl.fromTo(els, { opacity: 0, x: 66 }, { opacity: 1, x: 0, duration: 0.52, ease: "expo.out", stagger: 0.06 }, at);
    else if (variant === 2) tl.fromTo(els, { opacity: 0, scale: 0.35, y: 14 }, { opacity: 1, scale: 1, y: 0, duration: 0.5, ease: "power4.out", stagger: 0.07 }, at);
    else tl.fromTo(els, { opacity: 0, y: -30 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out", stagger: 0.06 }, at);
  }

  // ═══ القوالب ═══ كل قالب: build(ctx) → يبني DOM + tweens على ctx.tl.
  const T = {};

  // بطلة: أيقونة كبيرة تنبض وتطفو + حلقة تُرسم حولها + العبارة تحت.
  T.heroIcon = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:38px;");
    root.appendChild(col);
    const stack = el("div", "position:relative;width:300px;height:300px;display:flex;align-items:center;justify-content:center;");
    const ring = drawArc(300, c.accent, 6); ring.node.style.cssText += "inset:0;"; stack.appendChild(ring.node);
    const icoWrap = el("div", "position:relative;"); const ico = iconBox(s.icon, 180, c.text); icoWrap.appendChild(ico); stack.appendChild(icoWrap);
    col.appendChild(stack);
    const foc = bigPhrase(s.phrase, s.focal, 48, c.accent, c.text, W - 220);
    col.appendChild(foc);
    const ringL = prepDraw(ring.path);
    tl.fromTo(icoWrap, { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.5, ease: "power4.out" }, 0.06);
    tl.fromTo(ring.path, { strokeDashoffset: ringL }, { strokeDashoffset: 0, duration: 0.7, ease: "power2.out" }, 0.15);
    tl.fromTo(foc, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, 0.3);
    // حركة مستمرة: طفو الأيقونة لأعلى ودوران الحلقة البطيء.
    tl.to(icoWrap, { y: -14, duration: Math.max(0.6, dur - 0.3), ease: "power2.out" }, 0.3);
    tl.to(ring.node, { rotation: 40, duration: Math.max(0.6, dur - 0.2), ease: "power1.out", transformOrigin: "50% 50%" }, 0.2);
  };

  // براند: شعار التطبيق الحقيقي كبير داخل بطاقة ناعمة + اسمه + العبارة.
  T.brand = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;");
    root.appendChild(col);
    const card = el("div", "display:flex;align-items:center;justify-content:center;width:300px;height:300px;border-radius:56px;background:" + c.panel + ";box-shadow:0 30px 70px -30px rgba(20,22,28,0.35);");
    const logo = iconBox(s.icon, 190, c.text); card.appendChild(logo);
    col.appendChild(card);
    const name = el("div", "font-weight:800;color:" + c.text + ";font-size:" + fit(s.focal, 84, 12) + "px;letter-spacing:-1px;", s.focal);
    col.appendChild(name);
    // البطاقة تدخل بنبضة، الشعار يطلع من داخلها، ثم البطاقة تطفو بلطف.
    tl.fromTo(card, { opacity: 0, scale: 0.6, y: 24 }, { opacity: 1, scale: 1, y: 0, duration: 0.55, ease: "power4.out" }, 0.06);
    tl.fromTo(logo, { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.5, ease: "power3.out" }, 0.22);
    tl.fromTo(name, { opacity: 0, y: 26 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, 0.36);
    tl.to(card, { y: -16, duration: Math.max(0.6, dur - 0.4), ease: "power2.out" }, 0.4);
  };

  // عدّاد: رقم كبير يعدّ + أيقونة فوقه + خط أكسنت يُرسم تحته.
  T.counter = function (x) {
    const { root, tl, dur, s, val } = x;
    const target = s.number != null ? s.number : 100;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;");
    root.appendChild(col);
    const icoWrap = el("div", ""); icoWrap.appendChild(iconBox(s.icon, 128, c.accent)); col.appendChild(icoWrap);
    const num = el("div", "font-weight:800;color:" + c.text + ";font-size:196px;line-height:1;font-variant-numeric:tabular-nums;", "0");
    col.appendChild(num);
    const barWrap = el("div", "width:0;height:7px;border-radius:4px;background:" + c.accent + ";"); col.appendChild(barWrap);
    const kt = bigPhrase(s.phrase, s.focal, 40, c.accent, c.sub, W - 240); col.appendChild(kt);
    tl.fromTo(icoWrap, { opacity: 0, scale: 0.5, y: 12 }, { opacity: 1, scale: 1, y: 0, duration: 0.45, ease: "power4.out" }, 0.06);
    tl.fromTo(num, { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power2.out" }, 0.16);
    tl.fromTo(barWrap, { width: 0 }, { width: 340, duration: Math.max(0.5, dur - 0.5), ease: "power2.out" }, 0.2);
    tl.fromTo(kt, { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.42, ease: "power2.out" }, 0.4);
    // العدّ عبر val (يُحسب في applySeek — يشتغل مع seek).
    val(0.2, Math.max(0.6, dur - 0.6), 0, target, "power2.out", function (v) { num.textContent = Math.round(v); });
  };

  // أعمدة مقارنة: عمودان/ثلاثة يرتفعون لارتفاعات مختلفة + أيقونة فوق الأطول.
  T.bars = function (x) {
    const { root, tl, dur, s } = x;
    const heights = [0.55, 1.0, 0.72];
    const wrap = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;");
    root.appendChild(wrap);
    const row = el("div", "display:flex;align-items:flex-end;gap:44px;height:360px;");
    const bars = [];
    heights.forEach(function (h, k) {
      const col = el("div", "display:flex;flex-direction:column;align-items:center;gap:10px;");
      if (k === 1) { const ic = iconBox(s.icon, 84, c.accent); ic.className = "bar-ico"; col.appendChild(ic); }
      const bar = el("div", "width:98px;border-radius:14px 14px 5px 5px;background:" + (k === 1 ? c.accent : c.panel) + ";height:" + Math.round(h * 300) + "px;transform:scaleY(0);transform-origin:bottom;");
      bar.className = "bar-el"; bars.push(bar); col.appendChild(bar); row.appendChild(col);
    });
    wrap.appendChild(row);
    const foc = bigPhrase(s.phrase, s.focal, 46, c.accent, c.text, W - 200); wrap.appendChild(foc);
    tl.fromTo(bars, { scaleY: 0 }, { scaleY: 1, duration: 0.55, ease: "power3.out", stagger: 0.1 }, 0.1);
    const icoN = root.querySelector(".bar-ico");
    if (icoN) tl.fromTo(icoN, { opacity: 0, y: 18, scale: 0.6 }, { opacity: 1, y: 0, scale: 1, duration: 0.4, ease: "power4.out" }, 0.45);
    tl.fromTo(foc, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.42, ease: "power3.out" }, 0.5);
    // حركة مستمرة: العمود الفائز يتنفس صعوداً بلطف.
    tl.to(bars[1], { scaleY: 1.05, duration: Math.max(0.6, dur - 0.6), ease: "power1.out" }, 0.65);
  };

  // محادثة: فقاعتان تدخلان من جهتين + أيقونة داخل كل + نقاط كتابة تنبض.
  T.chat = function (x) {
    const { root, tl, dur, s } = x;
    const wrap = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;");
    root.appendChild(wrap);
    const mkBubble = function (icon, col, align) {
      const b = el("div", "display:flex;align-items:center;gap:18px;background:" + c.panel + ";border-radius:26px;padding:26px 34px;max-width:720px;align-self:" + align + ";");
      const ic = iconBox(icon, 60, col); b.appendChild(ic);
      const line = el("div", "height:15px;border-radius:7px;background:" + col + "44;width:240px;"); b.appendChild(line);
      return b;
    };
    const b1 = mkBubble(s.icon, c.accent2, "flex-start"); b1.className = "cb"; wrap.appendChild(b1);
    const b2 = mkBubble(s.icon2 || s.icon, c.accent, "flex-end"); b2.className = "cb"; wrap.appendChild(b2);
    const dots = el("div", "display:flex;gap:8px;align-self:flex-end;");
    for (let i = 0; i < 3; i++) dots.appendChild(el("div", "width:12px;height:12px;border-radius:50%;background:" + c.accent + ";", ""));
    dots.className = "typing"; wrap.appendChild(dots);
    const foc = bigPhrase(s.phrase, s.focal, 42, c.accent, c.text, W - 220); foc.style.marginTop = "6px"; wrap.appendChild(foc);
    tl.fromTo(b1, { opacity: 0, x: 60 }, { opacity: 1, x: 0, duration: 0.5, ease: "power3.out" }, 0.08);
    tl.fromTo(b2, { opacity: 0, x: -60 }, { opacity: 1, x: 0, duration: 0.5, ease: "power3.out" }, 0.3);
    tl.fromTo(foc, { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, 0.55);
    // نقاط الكتابة تنبض باستمرار (تكرار محدود محسوب من المدة).
    const dotEls = dots.children; const cyc = 0.5; const reps = Math.max(1, Math.ceil((dur - 0.4) / cyc) - 1);
    for (let i = 0; i < 3; i++) tl.fromTo(dotEls[i], { opacity: 0.35, y: 0 }, { opacity: 1, y: -6, duration: cyc / 2, ease: "power1.out", yoyo: true, repeat: reps }, 0.4 + i * 0.08);
  };

  // شريط فيلم: إطارات متجاورة + مؤشر يمشي + أيقونة قص تتحرك معه.
  T.filmstrip = function (x) {
    const { root, tl, dur, s } = x;
    const wrap = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;");
    root.appendChild(wrap);
    const strip = el("div", "position:relative;display:flex;gap:8px;padding:14px;border-radius:14px;background:" + c.panel + ";");
    const N = 6, frames = [];
    for (let i = 0; i < N; i++) { const f = el("div", "width:124px;height:84px;border-radius:8px;background:" + c.bg + ";border:2px solid " + c.text + "18;"); f.className = "film-f"; frames.push(f); strip.appendChild(f); }
    // مؤشر عمودي
    const play = el("div", "position:absolute;top:6px;bottom:6px;width:4px;border-radius:2px;background:" + c.accent + ";right:14px;box-shadow:0 0 12px " + c.accent + "88;");
    strip.appendChild(play);
    const ico = iconBox(s.icon, 74, c.accent); ico.style.cssText += "position:absolute;top:-84px;right:6px;"; ico.className = "film-ico"; strip.appendChild(ico);
    wrap.appendChild(strip);
    const foc = bigPhrase(s.phrase, s.focal, 46, c.accent, c.text, W - 200); wrap.appendChild(foc);
    const stripW = N * 124 + (N - 1) * 8;
    tl.fromTo(frames, { opacity: 0, scaleY: 0.4 }, { opacity: 1, scaleY: 1, duration: 0.4, ease: "power3.out", stagger: 0.05 }, 0.08);
    tl.fromTo(ico, { opacity: 0, y: -14 }, { opacity: 1, y: 0, duration: 0.4, ease: "power4.out" }, 0.3);
    tl.fromTo(foc, { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.42, ease: "power3.out" }, 0.5);
    // المؤشر والأيقونة يمشيان على الشريط (يمين→يسار) طوال المشهد.
    tl.fromTo(play, { x: 0 }, { x: -(stripW - 20), duration: Math.max(0.7, dur - 0.5), ease: "power2.out" }, 0.35);
    tl.fromTo(ico, { x: 0 }, { x: -(stripW - 40), duration: Math.max(0.7, dur - 0.5), ease: "power2.out" }, 0.35);
  };

  // احتفال: دائرة تُرسم + صح يُرسم داخلها + نقاط تتناثر + العبارة.
  T.celebrate = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;");
    root.appendChild(col);
    const stack = el("div", "position:relative;width:290px;height:290px;");
    const ring = drawArc(290, c.accent, 7); ring.node.style.cssText += "inset:0;"; stack.appendChild(ring.node);
    // علامة صح كمسار
    const check = el("div", "position:absolute;inset:0;");
    check.innerHTML = '<svg width="290" height="290" viewBox="0 0 290 290"><path d="M 87 148 L 129 192 L 206 103" fill="none" stroke="' + c.accent + '" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    stack.appendChild(check); col.appendChild(stack);
    const foc = bigPhrase(s.phrase, s.focal, 48, c.accent, c.text, W - 220); col.appendChild(foc);
    // نقاط احتفال
    const dots = [];
    for (let i = 0; i < 8; i++) { const d = el("div", "position:absolute;width:15px;height:15px;border-radius:50%;background:" + (i % 2 ? c.accent2 : c.accent) + ";left:" + (CX - 7) + "px;top:175px;"); d.className = "cele-d"; root.appendChild(d); dots.push(d); }
    const ringL3 = prepDraw(ring.path); const cl = prepDraw(check.querySelector("path"));
    tl.fromTo(ring.path, { strokeDashoffset: ringL3 }, { strokeDashoffset: 0, duration: 0.5, ease: "power2.out" }, 0.06);
    tl.fromTo(check.querySelector("path"), { strokeDashoffset: cl }, { strokeDashoffset: 0, duration: 0.4, ease: "power3.out" }, 0.4);
    tl.fromTo(foc, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.42, ease: "power3.out" }, 0.6);
    dots.forEach(function (d, i) {
      const ang = (i / 8) * Math.PI * 2, R = 195;
      tl.fromTo(d, { opacity: 0, x: 0, y: 0 }, { opacity: 1, x: Math.cos(ang) * R, y: Math.sin(ang) * R, duration: Math.max(0.5, dur - 0.7), ease: "power2.out" }, 0.55);
    });
  };

  // مدار: أيقونة بالوسط + نقطة تدور على قوس مرسوم + العبارة.
  T.orbit = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;");
    root.appendChild(col);
    const stack = el("div", "position:relative;width:300px;height:300px;display:flex;align-items:center;justify-content:center;");
    const ring = drawArc(300, c.accent2, 4); ring.node.style.cssText += "inset:0;"; stack.appendChild(ring.node);
    const ico = iconBox(s.icon, 158, c.text); stack.appendChild(ico);
    const orbWrap = el("div", "position:absolute;inset:0;"); const dot = el("div", "position:absolute;top:-3px;left:" + (150 - 9) + "px;width:18px;height:18px;width:16px;height:16px;border-radius:50%;background:" + c.accent + ";box-shadow:0 0 12px " + c.accent + "aa;"); orbWrap.appendChild(dot); stack.appendChild(orbWrap);
    col.appendChild(stack);
    const foc = bigPhrase(s.phrase, s.focal, 46, c.accent, c.text, W - 220); col.appendChild(foc);
    const ringL2 = prepDraw(ring.path);
    tl.fromTo(ico, { opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1, duration: 0.5, ease: "power4.out" }, 0.06);
    tl.fromTo(ring.path, { strokeDashoffset: ringL2 }, { strokeDashoffset: 0, duration: 0.7, ease: "power2.out" }, 0.15);
    tl.fromTo(foc, { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.48, ease: "power3.out" }, 0.3);
    // النقطة تدور على المدار طوال المشهد (بداية أسرع، تتباطأ).
    tl.fromTo(orbWrap, { rotation: 0 }, { rotation: 300, duration: Math.max(0.7, dur - 0.2), ease: "power1.out", transformOrigin: "50% 50%" }, 0.2);
  };

  // أيقونة + خط سفلي: أيقونة يسار العبارة + خط أكسنت يُرسم تحتها.
  T.underlineIcon = function (x) {
    const { root, tl, dur, s } = x;
    const wrap = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;");
    root.appendChild(wrap);
    const ico = iconBox(s.icon, 128, c.accent); ico.className = "u-ico"; wrap.appendChild(ico);
    const foc = bigPhrase(s.phrase, s.focal, 50, c.accent, c.text, W - 200); wrap.appendChild(foc);
    const bar = el("div", "height:8px;border-radius:4px;background:" + c.accent + ";width:0;"); wrap.appendChild(bar);
    tl.fromTo(ico, { opacity: 0, scale: 0.5, rotation: -12 }, { opacity: 1, scale: 1, rotation: 0, duration: 0.5, ease: "power4.out" }, 0.06);
    tl.fromTo(foc, { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, 0.2);
    tl.fromTo(bar, { width: 0 }, { width: 360, duration: 0.65, ease: "power2.out" }, 0.3);
    // حركة مستمرة: الأيقونة تتمايل بلطف.
    tl.to(ico, { y: -10, duration: Math.max(0.6, dur - 0.3), ease: "power2.out" }, 0.35);
  };

  // لوحة جانبية: تقسيم غير متماثل (zone-based) — بطاقة أيقونة جهة + كلمة جهة.
  T.sidePanel = function (x) {
    const { root, tl, dur, s } = x;
    const row = el("div", "position:absolute;inset:70px;display:flex;align-items:center;justify-content:center;gap:56px;");
    root.appendChild(row);
    const panel = el("div", "display:flex;align-items:center;justify-content:center;width:320px;height:320px;border-radius:52px;background:" + c.accent + "14;border:1px solid " + c.accent + "2e;flex:none;");
    panel.appendChild(iconBox(s.icon, 190, c.accent)); row.appendChild(panel);
    const foc = bigPhrase(s.phrase, s.focal, 52, c.accent, c.text, 470); foc.style.justifyContent = "flex-start"; foc.style.textAlign = "right"; row.appendChild(foc);
    tl.fromTo(panel, { opacity: 0, x: -70, scale: 0.8 }, { opacity: 1, x: 0, scale: 1, duration: 0.55, ease: "power4.out" }, 0.06);
    tl.fromTo(panel.firstChild, { opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1, duration: 0.5, ease: "power3.out" }, 0.2);
    tl.fromTo(foc, { opacity: 0, x: 50 }, { opacity: 1, x: 0, duration: 0.5, ease: "power3.out" }, 0.26);
    tl.to(panel.firstChild, { y: -12, duration: Math.max(0.6, dur - 0.3), ease: "power2.out" }, 0.3);
  };

  // وردمارك: الكلمة ضخمة هي البطل + شارة أيقونة صغيرة + خط أكسنت يمسح تحتها.
  T.wordmark = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;");
    root.appendChild(col);
    const badge = el("div", "display:flex;align-items:center;justify-content:center;width:96px;height:96px;border-radius:26px;background:" + c.accent + "16;");
    badge.appendChild(iconBox(s.icon, 60, c.accent)); col.appendChild(badge);
    const foc = bigPhrase(s.phrase, s.focal, 66, c.accent, c.text, W - 160); col.appendChild(foc);
    const bar = el("div", "height:9px;border-radius:5px;background:" + c.accent + ";width:0;"); col.appendChild(bar);
    tl.fromTo(badge, { opacity: 0, y: -22, scale: 0.6 }, { opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "power4.out" }, 0.06);
    tl.fromTo(foc, { opacity: 0, scale: 0.85, y: 20 }, { opacity: 1, scale: 1, y: 0, duration: 0.55, ease: "power4.out" }, 0.2);
    tl.fromTo(bar, { width: 0 }, { width: 260, duration: 0.6, ease: "power3.out" }, 0.36);
    tl.to(badge, { y: -8, duration: Math.max(0.6, dur - 0.3), ease: "power2.out" }, 0.4);
  };

  // حلقات نابضة: أيقونة بالوسط + حلقتان/ثلاث تتوسّع وتتلاشى باستمرار + الكلمة.
  T.pulseRings = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;");
    root.appendChild(col);
    const stack = el("div", "position:relative;width:320px;height:320px;display:flex;align-items:center;justify-content:center;");
    const rings = [];
    for (let i = 0; i < 3; i++) { const r = el("div", "position:absolute;inset:0;border-radius:50%;border:3px solid " + c.accent + ";opacity:0;"); rings.push(r); stack.appendChild(r); }
    const ico = iconBox(s.icon, 150, c.text); stack.appendChild(ico); col.appendChild(stack);
    const foc = bigPhrase(s.phrase, s.focal, 46, c.accent, c.text, W - 220); col.appendChild(foc);
    tl.fromTo(ico, { opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1, duration: 0.5, ease: "power4.out" }, 0.06);
    tl.fromTo(foc, { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.48, ease: "power3.out" }, 0.28);
    // الحلقات تتوسّع وتتلاشى باستمرار (تكرار محدود محسوب).
    const cyc = 1.1, reps = Math.max(0, Math.ceil((dur - 0.2) / cyc) - 1);
    rings.forEach(function (r, i) {
      tl.fromTo(r, { scale: 0.55, opacity: 0.5 }, { scale: 1.15, opacity: 0, duration: cyc, ease: "power2.out", repeat: reps }, 0.2 + i * (cyc / 3));
    });
  };

  // ختم: الكلمة داخل كبسولة "تُختم" بالدخول (تكبير→حجم) + شارة أيقونة + نقاط.
  T.stamp = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;");
    root.appendChild(col);
    const badge = el("div", "display:flex;align-items:center;justify-content:center;width:120px;height:120px;border-radius:32px;background:" + c.panel + ";");
    badge.appendChild(iconBox(s.icon, 74, c.accent)); col.appendChild(badge);
    const pill = el("div", "display:inline-flex;align-items:center;padding:22px 46px;border-radius:999px;border:3px solid " + c.accent + ";background:" + c.bg + ";");
    const foc = bigPhrase(s.phrase, s.focal, 40, c.accent, c.text, W - 320); pill.appendChild(foc); col.appendChild(pill);
    const dots = el("div", "display:flex;gap:12px;");
    for (let i = 0; i < 3; i++) dots.appendChild(el("div", "width:14px;height:14px;border-radius:50%;background:" + (i === 1 ? c.accent : c.accent + "55") + ";"));
    dots.className = "st-d"; col.appendChild(dots);
    tl.fromTo(badge, { opacity: 0, y: -20, scale: 0.6 }, { opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "power4.out" }, 0.06);
    tl.fromTo(pill, { opacity: 0, scale: 1.6 }, { opacity: 1, scale: 1, duration: 0.5, ease: "power4.out" }, 0.24);
    tl.fromTo(root.querySelectorAll(".st-d div"), { opacity: 0, scale: 0 }, { opacity: 1, scale: 1, duration: 0.35, ease: "power3.out", stagger: 0.07 }, 0.5);
    tl.to(badge, { y: -8, duration: Math.max(0.6, dur - 0.3), ease: "power2.out" }, 0.42);
  };

  // بلاطات: صف بلاطات بأيقونات يتوالى ظهورها (للتعداد/القوائم/الخطوات) + الكلمة.
  T.tiles = function (x) {
    const { root, tl, dur, s } = x;
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;");
    root.appendChild(col);
    const row = el("div", "display:flex;gap:26px;");
    const tileIcons = [s.icon, s.icon2 || "mdi:check-circle-outline", "mdi:star-four-points-outline"];
    tileIcons.forEach(function (ic) {
      const tile = el("div", "display:flex;align-items:center;justify-content:center;width:180px;height:180px;border-radius:34px;background:" + c.panel + ";");
      tile.appendChild(iconBox(ic, 96, c.accent)); tile.className = "tile"; row.appendChild(tile);
    });
    col.appendChild(row);
    const foc = bigPhrase(s.phrase, s.focal, 46, c.accent, c.text, W - 200); col.appendChild(foc);
    tl.fromTo(root.querySelectorAll(".tile"), { opacity: 0, y: 30, scale: 0.7 }, { opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "power4.out", stagger: 0.12 }, 0.08);
    tl.fromTo(foc, { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, 0.5);
    // حركة مستمرة: تمايل خفيف متدرّج للبلاطات.
    const tiles = root.querySelectorAll(".tile");
    for (let i = 0; i < tiles.length; i++) tl.to(tiles[i], { y: -10, duration: Math.max(0.5, dur - 0.6), ease: "power2.out" }, 0.55 + i * 0.06);
  };

  // تحوّل X→Y: **استعارة بصرية** — شريط لقطات طويل (٥ دقائق) يُقصّ وتختفي أغلب
  // اللقطات فينكمش لِلقطة واحدة صغيرة (ثانية). التصميم نفسه يشرح التقليص بلا صوت.
  T.transform = function (x) {
    const { root, tl, dur, s } = x;
    const tp = s.transform || { from: s.focal || "", to: "" };
    const col = el("div", "position:absolute;inset:70px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;");
    root.appendChild(col);

    // تسمية القيمة الكبيرة فوق الشريط.
    const labA = el("div", "font-weight:800;color:" + c.text + ";font-size:" + fit(tp.from, 46, 9) + "px;white-space:nowrap;", tp.from);
    col.appendChild(labA);

    // الشريط: N لقطة فيلم متجاورة (٥ دقائق). واحدة بالوسط هي الناجية (ثانية).
    const N = 9, keep = 4, FW = 96, FH = 78;
    const strip = el("div", "display:flex;align-items:center;padding:14px;border-radius:16px;background:" + c.panel + ";");
    const frames = [];
    for (let i = 0; i < N; i++) {
      const isK = i === keep;
      const f = el("div", "width:" + FW + "px;height:" + FH + "px;margin:0 4px;border-radius:8px;flex:none;display:grid;place-items:center;background:" + c.bg + ";border:2px solid " + (isK ? c.accent : c.text + "1f") + ";");
      if (isK) f.innerHTML = '<span style="width:0;height:0;border-top:11px solid transparent;border-bottom:11px solid transparent;border-right:17px solid ' + c.accent + ';margin-left:-3px;"></span>';
      f.className = "tf-f" + (isK ? " tf-keep" : ""); frames.push(f); strip.appendChild(f);
    }
    // مقص يمسح فوق الشريط أثناء القص.
    const scis = iconBox("mdi:content-cut", 58, c.accent); scis.style.cssText += "position:absolute;top:-70px;";
    const stripWrap = el("div", "position:relative;display:flex;justify-content:center;");
    stripWrap.appendChild(strip); stripWrap.appendChild(scis); col.appendChild(stripWrap);

    // تسمية القيمة الصغيرة تحت اللقطة الناجية.
    const labB = el("div", "font-weight:800;color:" + c.accent + ";font-size:" + fit(tp.to, 44, 9) + "px;white-space:nowrap;opacity:0;", tp.to);
    col.appendChild(labB);
    const ph = bigPhrase(s.phrase, s.focal, 40, c.accent, c.text, W - 200); col.appendChild(ph);

    const stripW = N * FW + (N - 1) * 8;
    // دخول الشريط + التسمية الكبيرة.
    tl.fromTo(strip, { opacity: 0, scaleX: 0.9 }, { opacity: 1, scaleX: 1, duration: 0.4, ease: "power3.out", transformOrigin: "center" }, 0.06);
    tl.fromTo(root.querySelectorAll(".tf-f"), { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.35, ease: "power3.out", stagger: 0.03 }, 0.1);
    tl.fromTo(labA, { opacity: 0, y: -12 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, 0.15);
    // المقص يمسح من اليمين لليسار.
    tl.fromTo(scis, { opacity: 0, x: stripW / 2 - 20 }, { opacity: 1, x: stripW / 2 - 20, duration: 0.2, ease: "power2.out" }, 0.45);
    tl.to(scis, { x: -(stripW / 2 - 20), duration: 1.0, ease: "power2.out" }, 0.55);
    // القص: كل اللقطات عدا الناجية تنكمش عرضاً وتختفي (الشريط يتقلّص للوسط).
    const others = frames.filter((f, i) => i !== keep);
    tl.to(others, { width: 0, opacity: 0, marginLeft: 0, marginRight: 0, duration: 0.5, ease: "power3.out", stagger: 0.06 }, 0.6);
    // اللقطة الناجية تكبر قليلاً وتُبرَز، والتسمية الصغيرة تظهر تحتها.
    tl.to(strip.querySelector(".tf-keep"), { scale: 1.18, duration: 0.5, ease: "power4.out" }, 1.15);
    tl.fromTo(labB, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out" }, 1.25);
    tl.fromTo(root.querySelectorAll(".bp-w"), { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out", stagger: 0.03 }, 1.35);
    // حركة مستمرة: اللقطة الناجية تنبض بلطف تأكيداً للنتيجة.
    tl.to(strip.querySelector(".tf-keep"), { scale: 1.24, duration: Math.max(0.5, dur - 1.7), ease: "power1.out" }, 1.65);
  };

  // ─── قوالب معبّرة تعتمد التصميم اليدوي والحركة (أيقونة قليلة/معدومة) ───
  // (طلب المالك: قلّل الأيقونات، واعتمد قدر الإمكان على التصميم والموشن المعبّر.)

  // بناء صندوق كلمات الجملة (كلمة مفتاحية أكبر بلون الأكسنت). class للتحريك.
  function wordsBox(s, base, hlBase, cls, maxW) {
    const box = el("div", "display:flex;flex-wrap:wrap;gap:6px 18px;justify-content:center;align-items:baseline;text-align:center;line-height:1.24;max-width:" + (maxW || (W - 260)) + "px;");
    const h = (s.focal || "").trim();
    (s.phrase || s.focal || "").split(/\s+/).filter(Boolean).slice(0, 8).forEach(function (w) {
      const isHl = h && w.replace(/[.،,]/g, "") === h;
      const sp = el("div", "font-weight:800;font-size:" + (isHl ? hlBase : base) + "px;color:" + (isHl ? c.accent : c.text) + ";", w);
      sp.className = cls; box.appendChild(sp);
    });
    return box;
  }

  // جملة حركية: كِكر علوي + جملة بدخول متنوّع + خط أكسنت ونقاط سفلية + زخرفة تملأ.
  T.kineticPhrase = function (x) {
    const { root, tl, dur, s } = x;
    addDeco(root, tl, dur, s.i);
    const col = el("div", "position:absolute;inset:44px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;");
    root.appendChild(col);
    // كِكر: خط أكسنت قصير + نقطة (يملأ أعلى الجملة).
    const kick = el("div", "display:flex;align-items:center;gap:12px;");
    kick.appendChild(el("div", "width:46px;height:5px;border-radius:3px;background:" + c.accent + ";"));
    kick.appendChild(el("div", "width:12px;height:12px;border-radius:50%;background:" + c.accent2 + ";"));
    col.appendChild(kick);
    const box = wordsBox(s, 50, 66, "kp-w", 640); col.appendChild(box);
    const under = el("div", "display:flex;align-items:center;gap:14px;");
    const bar = el("div", "height:9px;border-radius:5px;background:" + c.accent + ";width:0;");
    under.appendChild(bar); col.appendChild(under);
    varyWords(tl, root.querySelectorAll(".kp-w"), s.i % 4, 0.14);
    tl.fromTo(kick, { opacity: 0, scaleX: 0.3 }, { opacity: 1, scaleX: 1, duration: 0.45, ease: "power3.out", transformOrigin: "center" }, 0.08);
    tl.fromTo(bar, { width: 0 }, { width: 300, duration: 0.6, ease: "expo.out" }, 0.5);
  };

  // مسح تظليل: كِكر + جملة، وقلم تحديد يمسح خلف الكلمة المفتاحية + زخرفة.
  T.markerSweep = function (x) {
    const { root, tl, dur, s } = x;
    addDeco(root, tl, dur, s.i + 1);
    const col = el("div", "position:absolute;inset:44px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;");
    root.appendChild(col);
    const box = el("div", "display:flex;flex-wrap:wrap;gap:8px 16px;justify-content:center;align-items:center;text-align:center;line-height:1.32;max-width:660px;");
    const h = (s.focal || "").trim();
    (s.phrase || s.focal || "").split(/\s+/).filter(Boolean).slice(0, 8).forEach(function (w) {
      const isHl = h && w.replace(/[.،,]/g, "") === h;
      const wrap = el("div", "position:relative;padding:2px 10px;");
      if (isHl) { const hlbg = el("div", "position:absolute;left:0;right:0;top:12%;bottom:12%;border-radius:12px;background:" + c.accent + "33;transform:scaleX(0);transform-origin:right;"); hlbg.className = "ms-hl"; wrap.appendChild(hlbg); }
      const sp = el("div", "position:relative;font-weight:800;font-size:" + (isHl ? 58 : 46) + "px;color:" + (isHl ? c.accent : c.text) + ";", w);
      wrap.appendChild(sp); wrap.className = "ms-w"; box.appendChild(wrap);
    });
    col.appendChild(box);
    varyWords(tl, root.querySelectorAll(".ms-w"), (s.i + 2) % 4, 0.1);
    const hl = root.querySelector(".ms-hl");
    if (hl) tl.fromTo(hl, { scaleX: 0 }, { scaleX: 1, duration: 0.55, ease: "power2.out" }, 0.55);
  };

  // كشف تصاعدي: أعمدة ترتفع + جملة بدخول متنوّع + زخرفة.
  T.growthReveal = function (x) {
    const { root, tl, dur, s } = x;
    addDeco(root, tl, dur, s.i + 2);
    const col = el("div", "position:absolute;inset:44px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;");
    root.appendChild(col);
    const row = el("div", "display:flex;align-items:flex-end;gap:24px;height:330px;");
    const hs = [0.4, 0.6, 0.8, 1.0]; const bars = [];
    hs.forEach(function (h, k) {
      const bar = el("div", "width:72px;border-radius:14px 14px 5px 5px;background:" + (k === hs.length - 1 ? c.accent : c.accent + "40") + ";height:" + Math.round(h * 330) + "px;transform:scaleY(0);transform-origin:bottom;");
      bar.className = "gr-b"; bars.push(bar); row.appendChild(bar);
    });
    col.appendChild(row);
    const box = wordsBox(s, 48, 62, "gr-w", 660); col.appendChild(box);
    tl.fromTo(bars, { scaleY: 0 }, { scaleY: 1, duration: 0.52, ease: "power3.out", stagger: 0.1 }, 0.1);
    varyWords(tl, root.querySelectorAll(".gr-w"), (s.i + 3) % 4, 0.5);
    tl.to(bars[bars.length - 1], { scaleY: 1.06, duration: Math.max(0.5, dur - 0.7), ease: "power1.out" }, 0.7);
  };

  // عبارة كبيرة: كلمة ضخمة باهتة بالخلفية + الجملة بالمقدمة + كِكر ونقاط + زخرفة.
  T.bigStatement = function (x) {
    const { root, tl, dur, s } = x;
    addDeco(root, tl, dur, s.i + 3);
    // كلمة باهتة عملاقة بالخلف (تملأ الفراغ عمودياً).
    const ghost = el("div", "position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-weight:800;font-size:280px;color:" + c.text + "07;white-space:nowrap;pointer-events:none;", s.focal || "");
    root.appendChild(ghost);
    const col = el("div", "position:absolute;inset:44px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;");
    root.appendChild(col);
    const kick = el("div", "font-weight:700;font-size:26px;color:" + c.accent + ";letter-spacing:2px;", "•  •  •");
    col.appendChild(kick);
    const box = wordsBox(s, 54, 74, "bs-w", 640); col.appendChild(box);
    const bar = el("div", "height:10px;border-radius:5px;background:linear-gradient(90deg," + c.accent + "," + c.accent2 + ");width:0;"); col.appendChild(bar);
    tl.fromTo(ghost, { opacity: 0, scale: 1.15 }, { opacity: 1, scale: 1, duration: 0.7, ease: "power2.out" }, 0.05);
    tl.to(ghost, { y: -18, duration: Math.max(0.8, dur - 0.2), ease: "power1.out" }, 0.2);
    tl.fromTo(kick, { opacity: 0, y: -16 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, 0.12);
    varyWords(tl, root.querySelectorAll(".bs-w"), (s.i + 1) % 4, 0.2);
    tl.fromTo(bar, { width: 0 }, { width: 340, duration: 0.6, ease: "expo.out" }, 0.55);
  };

  // أسطر متراصّة: الجملة تُقسّم أسطراً، كل سطر يدخل من اتجاه مختلف + شريط جانبي + زخرفة.
  T.stackLines = function (x) {
    const { root, tl, dur, s } = x;
    addDeco(root, tl, dur, s.i + 4);
    const words = (s.phrase || s.focal || "").split(/\s+/).filter(Boolean).slice(0, 8);
    const per = Math.ceil(words.length / Math.min(3, Math.max(2, Math.ceil(words.length / 3))));
    const lines = [];
    for (let i = 0; i < words.length; i += per) lines.push(words.slice(i, i + per).join(" "));
    const h = (s.focal || "").trim();
    const row = el("div", "position:absolute;inset:44px;display:flex;align-items:center;justify-content:center;gap:34px;");
    root.appendChild(row);
    const sideBar = el("div", "width:10px;border-radius:6px;background:" + c.accent + ";height:0;flex:none;align-self:center;"); row.appendChild(sideBar);
    const stack = el("div", "display:flex;flex-direction:column;gap:14px;align-items:flex-start;");
    lines.forEach(function (ln, li) {
      const isHl = h && ln.indexOf(h) !== -1;
      const el2 = el("div", "font-weight:800;font-size:" + (li === 0 ? 60 : 52) + "px;color:" + (isHl ? c.accent : c.text) + ";white-space:nowrap;line-height:1.12;", ln);
      el2.className = "sl-l"; stack.appendChild(el2);
    });
    row.appendChild(stack);
    const lineEls = root.querySelectorAll(".sl-l");
    const maxH = 90 + lines.length * 80;
    tl.fromTo(sideBar, { height: 0 }, { height: Math.min(maxH, 300), duration: 0.55, ease: "power3.out" }, 0.15);
    lineEls.forEach(function (le, li) {
      const dir = li % 2 === 0 ? 60 : -60;
      tl.fromTo(le, { opacity: 0, x: dir }, { opacity: 1, x: 0, duration: 0.5, ease: "expo.out" }, 0.12 + li * 0.14);
    });
  };

  // ── بناء المشاهد على التايم لاين ──
  const scenesRoot = document.getElementById("tm-scenes");
  const tl = gsap.timeline({ paused: true });
  const updaters = [];
  tl.fromTo("#tm-glow-a", { xPercent: 0, yPercent: 0 }, { xPercent: -9, yPercent: 7, duration: TM.duration, ease: "power1.out" }, 0);
  tl.fromTo("#tm-glow-b", { xPercent: 0, yPercent: 0 }, { xPercent: 8, yPercent: -5, duration: TM.duration, ease: "power1.out" }, 0);

  const FADE_IN = 0.28, FADE_OUT = 0.16;
  TM.scenes.forEach(function (s, k) {
    // حاوية المشهد تمركز محتوى AI الانسيابي تلقائياً (حارس تخطيط) — العناصر
    // المطلقة (القوالب/deco) تتجاهل الـflex وتبقى تعمل كما هي.
    const cont = el("div", "position:absolute;inset:0;visibility:hidden;opacity:0;display:flex;align-items:center;justify-content:center;");
    scenesRoot.appendChild(cont);
    const child = gsap.timeline();
    const dur = s.end - s.start;
    const val = function (at, d, from, to, ease, fn) { updaters.push({ at: s.start + (at || 0), d: Math.max(0.01, d || 1), from: from, to: to, ease: gsap.parseEase(ease || "power2.out"), fn: fn }); };
    // عُدّة الأدوات لمشاهد AI الحرة (نفس مساعدي المحرّك) + عشوائي مبذور.
    var rseed = (0x9E37 + s.i * 7919) >>> 0;
    const rand = function () { rseed = (Math.imul(rseed, 1664525) + 1013904223) >>> 0; return rseed / 4294967296; };
    const aiCtx = {
      root: cont, tl: child, dur: dur, s: s, W: W, H: H, c: c, el: el,
      icon: function (name, size, color) { return iconBox(name, size, color); },
      drawArc: drawArc, prepDraw: prepDraw, fit: fit, phrase: bigPhrase,
      deco: function (variant) { return addDeco(cont, child, dur, variant == null ? s.i : variant); },
      value: val, rand: rand,
    };
    let ok = false;
    const aiFn = window.__scenes[s.i];
    if (typeof aiFn === "function") {
      try { aiFn(aiCtx); ok = true; } catch (e) { console.warn("ai scene", s.i, e); cont.innerHTML = ""; child.clear(); }
    }
    if (!ok) {
      const x = { root: cont, tl: child, dur: dur, s: s, val: val };
      const fn = T[s.template] || T.heroIcon;
      try { fn(x); ok = true; } catch (e) { console.warn("tpl", s.template, "err", e); cont.innerHTML = ""; child.clear(); try { T.heroIcon(x); } catch (e2) {} }
    }

    tl.add(child, s.start);
    tl.set(cont, { visibility: "visible" }, s.start);
    tl.fromTo(cont, { opacity: 0 }, { opacity: 1, duration: FADE_IN, ease: "power2.out", immediateRender: false }, s.start);
    if (k !== TM.scenes.length - 1) {
      tl.to(cont, { opacity: 0, duration: FADE_OUT, ease: "power1.out", immediateRender: false }, Math.max(s.start, s.end - FADE_OUT));
      tl.set(cont, { visibility: "hidden" }, s.end);
    }
  });

  // ── القيادة (نفس عقد harness الموشن) ──
  const duration = TM.duration;
  function applySeek(t) {
    const clamped = Math.max(0, Math.min(duration, Number(t) || 0));
    tl.seek(clamped, false); tl.pause();
    for (let i = 0; i < updaters.length; i++) { const u = updaters[i]; const lt = Math.max(0, Math.min(1, (clamped - u.at) / u.d)); try { u.fn(u.from + u.ease(lt) * (u.to - u.from)); } catch (e) {} }
  }
  window.addEventListener("message", function (e) {
    const m = e.data; if (!m || typeof m !== "object") return;
    if (m.type === "seek") {
      applySeek(m.time);
      const seq = (typeof m.seq === "number") ? m.seq : null;
      requestAnimationFrame(function () { requestAnimationFrame(function () { if (window.parent && window.parent !== window) window.parent.postMessage({ type: "hf-frame-rendered", seq: seq, time: m.time }, "*"); }); });
    } else if (m.type === "play") tl.play();
    else if (m.type === "pause") tl.pause();
  });
  if (window.parent && window.parent !== window) window.parent.postMessage({ type: "hf-ready", motion: "topmotion" }, "*");
  window.__HF_MOTION_API = { tl: tl, applySeek: applySeek, duration: duration };
  applySeek(0);
})();
`;

// نقطة الدخول: يبني المشاهد + يجلب الأيقونات + يجمّع ويكتب topmotion.html.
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
    scenes = [{ i: 0, start: 0, end: totalSec, text: "", focal: "", template: "heroIcon", icon: DEFAULT_ICON, icon2: null, number: null }];
  }

  const seed = hashSeed(projectId);
  const palette = PALETTES[seed % PALETTES.length];

  // تصميم حر بالذكاء لكل مشهد (طلب المالك) — والقوالب تبقى fallback فقط.
  const codes = await generateSceneCodesAI(scenes, palette, W, H);

  // اجمع أسماء الأيقونات: ما ذكره AI في كوده + أيقونات fallback للمشاهد بلا كود.
  const iconNames = new Set();
  for (const s of scenes) { if (s.icon) iconNames.add(s.icon); if (s.icon2) iconNames.add(s.icon2); }
  for (const body of codes.values()) for (const n of extractIconNames(body)) iconNames.add(n);
  const iconSvgs = await fetchIconsMap(iconNames);

  const html = assembleTopMotionHtml({ scenes, codes, iconSvgs, palette, W, H, totalSec });
  const outDir = join(projectDir, "hyperframes");
  if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
  await writeFile(join(projectDir, TOPMOTION_FILE), html, "utf-8");

  const descriptor = {
    htmlPath: TOPMOTION_FILE, generatedAt: Date.now(),
    scenes: scenes.length, aiScenes: codes.size, durationSec: totalSec, W, H,
    paletteIndex: seed % PALETTES.length,
    templates: scenes.reduce((m, s) => { m[s.template] = (m[s.template] || 0) + 1; return m; }, {}),
  };
  await writeFile(join(projectDir, "topmotion.json"), JSON.stringify(descriptor, null, 2), "utf-8");
  return descriptor;
}
