import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { selectMotionForText } from "@/lib/motion-selector";
import { buildMotionTemplate, isKnownTemplate, TEMPLATE_REGISTRY } from "@/lib/motion-builder";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";
import { GET as searchImagesGET } from "@/app/api/project/search-images/route";
import { claudeVision, lightModel } from "@/lib/claude";

// فحص بصري لصورة مرشّحة: هل تُعبّر فعلاً عن الجملة؟ (نفس نمط pick-verified-broll
// المختبَر). بلا مفتاح/فشل → 0.5 محايد حتى لا ينكسر المسار offline.
const MIN_IMG_RELEVANCE = 0.72;
async function visionScoreImage(imageUrl, sentence, subject) {
  if (!process.env.ANTHROPIC_API_KEY) return 0.5;
  if (!imageUrl) return 0;
  // ⚠️ الحُكم على **الجملة المنطوقة** وحدها. لا نمرّر استعلام البحث كـ"subject"
  // لأن الاستعلام نفسه قد يكون مجرّداً وخاطئاً (مثال حقيقي: استعلام "AI automation
  // technology" لجملة عن قصّ السكتات → صورة ذراع روبوت نالت 0.85 لأنها طابقت
  // الاستعلام لا الجملة). الصورة تخدم ما يقوله المتحدث، لا كلمات البحث.
  const prompt = `You are choosing an illustration image for a motion graphic in an Arabic talking-head video.

The speaker is saying (Arabic): "${String(sentence || "").slice(0, 220)}"

Would a viewer instantly understand this image as illustrating THAT sentence?

Return JSON ONLY: { "relevance": 0-1, "why": "<= 12 words" }

Scoring rules (be strict):
- 0.8-1.0: the image literally depicts the concrete thing/action the sentence talks about.
- 0.4-0.6: same general field but NOT the thing being said (e.g. any generic "technology" photo for a sentence about editing software).
- 0.0-0.3: generic stock decoration, abstract, or a different subject entirely (robots, microscopes, lab shots, random gadgets) that only shares a vague theme.
- Judge ONLY against the sentence above. Ignore how "professional" or "techy" the photo looks.`;
  try {
    const text = await claudeVision({
      prompt, imageUrls: [imageUrl], max_tokens: 100, temperature: 0, model: lightModel(),
    });
    const m = (text || "").match(/\{[\s\S]*\}/);
    if (!m) return 0.5;
    const j = JSON.parse(m[0]);
    return typeof j.relevance === "number" ? Math.max(0, Math.min(1, j.relevance)) : 0.5;
  } catch { return 0.5; }
}

// مصدر صورة مناسبة للموشنات المصوّرة (circle-pop/image-headline-zoom/arrow-trail).
// يبحث (ويكيبيديا للكيانات، Pexels للمفاهيم) ثم **يفحص المرشّحين بصرياً** ويرجّع
// أول صورة تتجاوز عتبة التطابق. ما فيه صورة مطابقة → null (الموشن يصير نصّياً،
// أفضل من صورة غير مترابطة — طلب المستخدم).
async function sourceImage(query, kind = "concept", sentence = "") {
  const q = String(query || "").trim();
  if (!q) return null;
  try {
    const url = new URL("http://localhost/api/project/search-images");
    url.searchParams.set("q", q);
    url.searchParams.set("limit", "8");
    const res = await searchImagesGET(new Request(url.toString()));
    const data = await res.json();
    let results = (data?.results || []).filter((r) => r?.url);
    if (!results.length) return null;
    // للمفاهيم/الحالات نفضّل صور الستوك (Pexels) أولاً؛ للكيانات المسمّاة نُبقي
    // ترتيب البحث (ويكيبيديا/كومنز أولاً).
    if (kind !== "entity") {
      results = [...results.filter((r) => r.source === "pexels"), ...results.filter((r) => r.source !== "pexels")];
    }
    // فحص بصري لأفضل ٤ مرشّحين — أول واحد يتجاوز العتبة يفوز.
    const shortlist = results.slice(0, 4);
    let best = null, bestScore = 0;
    for (const cand of shortlist) {
      const score = await visionScoreImage(cand.thumbnail || cand.url, sentence, q);
      if (score > bestScore) { bestScore = score; best = cand; }
      if (score >= MIN_IMG_RELEVANCE) return cand.url;
    }
    // ولا صورة تجاوزت العتبة → لا نضع صورة غير مترابطة.
    console.log(`[motion-image] رُفضت كل المرشّحين لـ"${q}" (أعلى تطابق ${bestScore.toFixed(2)}) — الموشن يصير نصّياً`);
    return null;
  } catch {
    return null;
  }
}

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// build-motion-template — deterministic replacement for generate-motion-html.
//
// Instead of asking Claude to write free-form HTML for each motion, we pick one
// of the 8 ready-made templates (Stage A: 5 supported) and fill it via
// motion-builder.js. No AI call. The motion's spoken text routes the template
// choice through the existing rule-based motion-selector.
//
// Output: projects/<id>/hyperframes/motion_<idx>.html + a stamped motion entry
// carrying the template timing the preview overlay + renderer need:
//   { htmlPath, template, cutLocal, clearedLocal, noKineticHandoff,
//     customDuration (= visible scene window), engine: "template" }
//
// The 3 video-embedding templates (frame-emphasis, circle-reveal-split,
// circle-numbers-reveal) are Stage B; until then the patterns that would pick
// them fall back to a Stage-A template (noted in `fallbackFrom`).

// ── Tested line-md icons (subset of the skill's validated list) ──
const ICON_BY_THEME = [
  { re: /(سرعة|سريع|أسرع|فوري|لحظ)/, icon: "line-md:speedometer-loop" },
  { re: /(فكرة|إبداع|ابتكار|حل|اكتشف)/, icon: "line-md:lightbulb-twotone" },
  { re: /(نجاح|صح|تمام|أنجز|إنجاز|ممتاز)/, icon: "line-md:check-all" },
  { re: /(خطر|احذر|تحذير|انتبه|ممنوع|توقف)/, icon: "line-md:alert-twotone" },
  { re: /(وقت|مدة|ساعة|دقيقة|انتظر)/, icon: "line-md:loading-loop" },
  { re: /(تحميل|نزّل|حمّل)/, icon: "line-md:downloading-loop" },
  { re: /(رفع|ارفع|نشر)/, icon: "line-md:uploading-loop" },
  { re: /(هدف|اتجاه|وجهة|خطة)/, icon: "line-md:compass-loop" },
];
const DEFAULT_ICON = "line-md:lightbulb-twotone";

function pickIcon(text) {
  for (const { re, icon } of ICON_BY_THEME) if (re.test(text || "")) return icon;
  return DEFAULT_ICON;
}

// Split Arabic text into N meaningful headline words (drop very short stop-ish
// tokens only when we have plenty). Keeps order; caps to maxWords.
const STOP = new Set(["في", "من", "على", "إلى", "الى", "عن", "مع", "أن", "ان", "هذا", "هذه", "اللي", "التي", "الذي", "و", "أو", "او", "ثم", "كل", "قد"]);
function pickWords(text, maxWords = 4) {
  const toks = String(text || "").replace(/[«»""().،,؟?!:]/g, " ").split(/\s+/).filter(Boolean);
  if (toks.length <= maxWords) return toks;
  const content = toks.filter((w) => !STOP.has(w) && w.length > 1);
  const base = content.length >= 2 ? content : toks;
  return base.slice(0, maxWords);
}

// إزالة الإيموجي/الرموز من نص العرض (الـAI يحطّها أحياناً «✂️ يقطع» فتشوّه القالب).
function stripEmoji(s) {
  return String(s || "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}️‍]/gu, "")
    .replace(/\s+/g, " ").trim();
}

// نص العرض داخل الموشن = **مختصر ومفهوم** من الـAI، لا خام من التفريغ.
// الأولوية: overlayText (نص صريح من الـAI) → cleanTextFromProps (props منظّمة)
// → pickWords (خام، آخر ملاذ). يقصّ لـ maxWords ويشيل الإيموجي، فلا يخرب الشكل.
function displayWords(motion, segmentText, maxWords = 4) {
  const p = motion?.props || {};
  const ov = motion?.overlayText || p.overlayText;
  // نص الـAI الصريح مختصر أصلاً — نستعمله كامل (نقص فقط عند تجاوز حدّ أمان)
  // حتى لا نترك كلمة معلّقة («على»). الخام فقط يُقصّ لـ maxWords.
  const HARD_CAP = Math.max(maxWords, 5);
  if (ov && String(ov).trim()) {
    return String(ov).trim().split(/\s+/).map(stripEmoji).filter(Boolean).slice(0, HARD_CAP);
  }
  const c = cleanTextFromProps(motion);
  if (c && c.length) return c.map(stripEmoji).filter(Boolean).slice(0, HARD_CAP);
  return pickWords(segmentText, maxWords).map(stripEmoji).filter(Boolean);
}

// عناصر قائمة قصيرة (arrow-trail): من items/points الـAI، بلا إيموجي، ≤3 قصيرة.
function displayItems(motion, max = 3) {
  const p = motion?.props || {};
  let items = (Array.isArray(motion?.points) && motion.points)
    || (Array.isArray(p.points) && p.points)
    || (Array.isArray(p.items) && p.items)
    || (Array.isArray(p.lines) && p.lines.map((l) => (typeof l === "string" ? l : l?.text)))
    || [];
  return items.map((x) => stripEmoji(x)).filter(Boolean).slice(0, max);
}

// نص الموشن النظيف من اقتراح الـAI المنظّم (motion.props) — يُفضّل على كلمات
// التفريغ الخام (segmentText) التي تطلع مشوّهة (ASR) أو مقطوعة (شظية جملة).
// proposeMotion يكتب محتوى نظيفاً (labels/titles/items)؛ نستعمله بدل إعادة
// تصنيف النص المنطوق. يرجّع مصفوفة كلمات أو null لو ما فيه محتوى منظّم.
function cleanTextFromProps(motion) {
  const p = motion?.props || {};
  const t = p.motionType;
  const split = (s) => String(s).trim().split(/\s+/).filter(Boolean);
  // overlayText: نص العرض المختصر الصريح من الـAI (أعلى أولوية).
  const ov = motion?.overlayText || p.overlayText;
  if (ov && String(ov).trim()) return split(stripEmoji(ov));
  if (t === "scale_compare" || t === "comparison") {
    const left = p.leftValue || p.leftLabel || p.leftTitle;
    const right = p.rightValue || p.rightLabel || p.rightTitle;
    if (left && right) return [String(left).trim(), "←", String(right).trim()];
  }
  if (t === "counter") {
    const num = p.target != null ? `${p.target}${p.suffix || ""}` : "";
    const words = `${num} ${p.label || ""}`.trim();
    if (words) return split(words);
  }
  if (t === "list" && Array.isArray(p.items) && p.items.length) {
    return p.items.slice(0, 6).map((x) => String(x).trim()).filter(Boolean);
  }
  if (typeof p.title === "string" && p.title.trim()) return split(p.title);
  if (typeof p.headline === "string" && p.headline.trim()) return split(p.headline);
  return null;
}

// طبّق نص props النظيف على cfg حسب بارامتر القالب (headline/headline_words/words).
function applyCleanText(template, cfg, motion) {
  const clean = cleanTextFromProps(motion);
  if (!clean || !clean.length) return cfg;
  const reg = TEMPLATE_REGISTRY[template];
  if (!reg) return cfg;
  if (reg.params.includes("headline")) return { ...cfg, headline: clean.join(" ") };
  if (reg.params.includes("headline_words")) return { ...cfg, headline_words: clean.slice(0, 6) };
  if (reg.params.includes("words")) return { ...cfg, words: clean.slice(0, 8) };
  return cfg;
}

// Map a motion-selector result → a Stage-A template name + its cfg.
// Returns { template, cfg, fallbackFrom? }.
function mapToTemplate(sel, segmentText) {
  const p = sel?.props || {};
  const pattern = sel?.pattern;

  switch (pattern) {
    // Sacred text + quotes → paper.
    case "quran":
    case "hadith":
    case "pattern_centered_focal": {
      const src = p.text || p.title || segmentText;
      const words = pickWords(src, 8);
      return { template: "quote-paper", cfg: { words, source: p.source || "" } };
    }

    // List/enumeration would be circle-numbers-reveal (Stage B). Fall back to
    // paper showing the items as lines.
    case "pattern_stacked_lines": {
      const lines = (p.lines || []).map((l) => (typeof l === "string" ? l : l.text)).filter(Boolean);
      const words = lines.length ? lines.slice(0, 6) : pickWords(segmentText, 6);
      return { template: "quote-paper", cfg: { words }, fallbackFrom: "circle-numbers-reveal" };
    }

    // رقم خانة واحدة ١-٩ من الجملة نفسها («٣ أيام»، «أولاً») → spotlight-num
    // (رقم عملاق + جملة). نسبة/إحصاء أو رقم متعدد الخانات (90، 100…) →
    // circle-reveal-split (بطاقة دراسة) — الرقم العملاق بخانتين ممنوع.
    case "pattern_big_number": {
      const isPercent = /[%٪]/.test(String(p.suffix || "") + String(segmentText || ""));
      const d = pickSingleDigit(segmentText);
      if (!isPercent && d) {
        return { template: "spotlight-num", cfg: { number: d, words: pickWords(p.support || segmentText, 6) } };
      }
      const num = p.number != null ? `${p.number}${p.suffix || ""}` : "";
      const support = pickWords(p.support || segmentText, 6).join(" ");
      const headline = `${num ? num + " " : ""}${support}`.trim() || pickWords(segmentText, 6).join(" ");
      return { template: "circle-reveal-split", cfg: { headline, source: p.source || "" } };
    }

    // Before/after would be circle-reveal-split (Stage B). Fall back to
    // icon-callout contrasting the two labels.
    case "pattern_split_focus": {
      const words = [p.leftValue || p.leftLabel, "←", p.rightValue || p.rightLabel].filter(Boolean);
      return {
        template: "icon-callout",
        cfg: { words, highlight_idx: words.length - 1, icon: "line-md:compass-loop" },
        fallbackFrom: "circle-reveal-split",
      };
    }

    // Critical moment is its own overlay (م١٦, no iframe). Until that ships,
    // fall back to an alert-styled icon-callout.
    case "critical_moment": {
      const words = (p.words && p.words.length ? p.words : pickWords(segmentText, 4));
      return {
        template: "icon-callout",
        cfg: { words, highlight_idx: 0, icon: "line-md:alert-twotone", color: "#FF5252" },
        fallbackFrom: "critical",
      };
    }

    // Short emphatic word.
    case "pattern_highlighted": {
      const words = pickWords(p.highlighted || segmentText, 4);
      return { template: "icon-callout", cfg: { words, highlight_idx: 0, icon: pickIcon(p.highlighted || segmentText) } };
    }

    // Default / general title. Use image-headline-zoom only when an image is
    // already available, otherwise icon-callout (no external image needed).
    case "pattern_top_focal":
    default: {
      const words = pickWords(p.title || segmentText, 5);
      if (p.imageUrl) {
        return { template: "image-headline-zoom", cfg: { image: p.imageUrl, words } };
      }
      return { template: "icon-callout", cfg: { words, icon: pickIcon(p.title || segmentText) } };
    }
  }
}

// spotlight-num يقبل رقم خانة واحدة (١-٩) فقط — الرقم العملاق بخانتين يكسر
// التصميم، والرقم لازم يجي من الجملة نفسها (عدّ/ترتيب) لا من اقتراح AI خارجي
// (باگ «90» على مقطع ما فيه أي رقم). يرجّع "1".."9" أو null.
// كلمة كاملة فقط (حدود صريحة — \b لا يعمل مع العربي): «أولئك» لا تطابق «أول».
// تاء التأنيث مقبولة (الخامسة) إلا مع «ثاني»: «ثانية» وحدة وقت شائعة، نستثنيها.
const ordRe = (w, ta = true) => new RegExp(`(?:^|\\s)(?:ال)?(?:${w})(?:اً|ًا|ً${ta ? "|ة" : ""})?(?=\\s|$|[.،؛:!؟])`);
const ORDINAL_DIGIT = [
  [ordRe("أولا|اولا|أول|اول"), "1"], [ordRe("ثاني|ثانيا", false), "2"], [ordRe("ثالث|ثالثا"), "3"],
  [ordRe("رابع|رابعا"), "4"], [ordRe("خامس|خامسا"), "5"], [ordRe("سادس|سادسا"), "6"],
  [ordRe("سابع|سابعا"), "7"], [ordRe("ثامن|ثامنا"), "8"], [ordRe("تاسع|تاسعا"), "9"],
];
function pickSingleDigit(text) {
  const t = String(text || "");
  // رقم مفرد ١-٩ غير ملاصق لأرقام أخرى (لاتيني أو عربي).
  const m = t.match(/(?:^|[^0-9٠-٩])([1-9١-٩])(?![0-9٠-٩])/);
  if (m) return String("١٢٣٤٥٦٧٨٩".indexOf(m[1]) >= 0 ? "١٢٣٤٥٦٧٨٩".indexOf(m[1]) + 1 : m[1]);
  for (const [re, d] of ORDINAL_DIGIT) if (re.test(t)) return d;
  return null;
}

// Templates that need no external image — the only ones we can freely swap between
// for variety on arbitrary spoken text. (The image/circle templates need a real
// image, so they're not interchangeable substitutes.) spotlight-num مضاف: نصّي
// بحت (رقم+جملة) فيكسر هيمنة قالبين فقط ويعطي تنوّعاً أوسع.
const IMAGE_FREE = ["icon-callout", "quote-paper", "spotlight-num"];

function defaultCfgFor(template, segmentText) {
  if (template === "quote-paper") return { words: pickWords(segmentText, 8), source: "" };
  if (template === "spotlight-num") {
    return { number: pickSingleDigit(segmentText) || "1", words: pickWords(segmentText, 6) };
  }
  return { words: pickWords(segmentText, 4), icon: pickIcon(segmentText), highlight_idx: 0 };
}

function segmentTextFor(motion, segs) {
  const at = motion.customStartTime ?? motion.originalStartTime;
  let seg = at != null ? segs.find((s) => at >= s.start && at < s.end) : null;
  if (!seg && motion.segmentIndex != null) seg = segs[motion.segmentIndex];
  return { text: seg?.text || "", start: seg?.start ?? at ?? (motion.segmentIndex ?? 0) };
}

// Deterministic, race-free template assignment across ALL motions in time order,
// enforcing no adjacent repeat: a template motion never reuses the template of the
// previous one or two motions when an image-free alternative exists. User rule:
// "الأولوية ما يتكرر الموشن إلا لو فيه موشنين مختلفين بينهما". Override + critical
// motions act as separators (they keep their own identity but aren't reassigned).
// Returns a map: motionIndex → { template, cfg, fallbackFrom }.
function assignTemplatesWithVariety(motionCodes, segs) {
  const ordered = [];
  motionCodes.forEach((m, idx) => {
    if (m?.type !== "motion") return;
    const { text, start } = segmentTextFor(m, segs);
    ordered.push({ idx, m, text, start });
  });
  ordered.sort((a, b) => a.start - b.start);

  const out = {};
  let prev1 = null, prev2 = null; // identities of the previous two motions
  for (const it of ordered) {
    let identity;
    if (it.m.templateOverride && isKnownTemplate(it.m.templateOverride)) {
      identity = it.m.templateOverride; // explicit user override — keep, just track for adjacency
    } else {
      const sel = selectMotionForText(it.text, { bgSeed: it.m?.props?.bgSeed ?? it.m.segmentIndex ?? it.idx });
      if (sel?.pattern === "critical_moment" || it.m.motionType === "critical") {
        identity = "critical"; // separator — handled by the overlay path, not a template
      } else {
        const nat = mapToTemplate(sel, it.text);
        let { template, cfg } = nat;
        // Variety (طلب المستخدم: لا يتكرّر نفس الموشن إلا لو بينهما مختلفان): لو
        // تكرّر هذا القالب على أيٍّ من آخر موشنين — حتى لو قالب صورة/فيديو مثل
        // circle-reveal-split — نبدّله لبديل image-free (icon-callout/quote-paper)
        // لم يُستعمل مؤخراً، فلا تظهر ٣ موشنات متطابقة في فيديو إحصائي.
        if (template === prev1 || template === prev2) {
          // بدائل التنويع مشروطة بالمحتوى:
          //  - spotlight-num فقط لو الجملة فيها رقم مفرد ١-٩ (وإلا رقم اعتباطي).
          //  - quote-paper فقط لمحتوى اقتباسي فعلاً (علامات اقتباس أو تصنيف الـAI)
          //    — وإلا يطلع «موشن اقتباس» على كلام عادي (باگ المستخدم).
          const isQuoteLike = /["«»❝“”]|قال|يقول|حديث|آية|قرآن/.test(it.text)
            || ["quote", "quran", "hadith"].includes(String(it.m?.motionType || "").toLowerCase());
          const usable = (t) =>
            (t !== "spotlight-num" || !!pickSingleDigit(it.text)) &&
            (t !== "quote-paper" || isQuoteLike);
          const alt = IMAGE_FREE.find((t) => usable(t) && t !== template && t !== prev1 && t !== prev2)
            || IMAGE_FREE.find((t) => usable(t) && t !== prev1)
            || IMAGE_FREE.find((t) => usable(t) && t !== template);
          if (alt && alt !== template) { template = alt; cfg = defaultCfgFor(alt, it.text); }
        }
        out[it.idx] = { template, cfg, fallbackFrom: nat.fallbackFrom };
        identity = template;
      }
    }
    prev2 = prev1; prev1 = identity;
  }
  return out;
}

export async function POST(request) {
  try {
    const { projectId, motionIndex } = await request.json();
    if (!projectId || motionIndex == null) {
      return NextResponse.json({ error: "projectId و motionIndex مطلوبين" }, { status: 400 });
    }

    // Serialize per-project so concurrent builds (the editor fires one per pending
    // motion at once) don't interleave their motion_codes.json writes and corrupt it.
    return await withProjectLock(projectId, () => buildOne(projectId, motionIndex));
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}

async function buildOne(projectId, motionIndex) {
  try {
    const projectDir = join(PROJECTS_ROOT, projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    const segPath = join(projectDir, "final_segments.json");
    if (!existsSync(motionPath)) {
      return NextResponse.json({ error: "motion_codes.json غير موجود" }, { status: 404 });
    }

    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    if (motionIndex < 0 || motionIndex >= motionCodes.length) {
      return NextResponse.json({ error: "index خارج النطاق" }, { status: 400 });
    }
    const motion = motionCodes[motionIndex];
    if (motion.type !== "motion") {
      return NextResponse.json({ error: "الفهرس لا يشير لموشن" }, { status: 400 });
    }

    // Resolve the spoken text for this motion's segment. Use a half-open
    // interval [start, end) so a start time landing exactly on a segment
    // boundary resolves to the segment it BEGINS, not the one it ends; fall back
    // to the explicit segmentIndex.
    let segmentText = "";
    if (existsSync(segPath)) {
      const segData = JSON.parse(await readFile(segPath, "utf-8"));
      const segs = segData.segments || [];
      let seg = null;
      const at = motion.customStartTime ?? motion.originalStartTime;
      if (at != null) seg = segs.find((s) => at >= s.start && at < s.end);
      if (!seg && motion.segmentIndex != null) seg = segs[motion.segmentIndex];
      if (seg) segmentText = seg.text || "";
    }

    // Decide template + cfg. An explicit user override (motion.templateOverride)
    // wins over the rule-based selector. NOTE: motion.template is the AUTO-assigned
    // result from a prior build — it must NOT be treated as an override, or variety
    // would never re-evaluate on rebuild.
    let template, cfg, fallbackFrom;
    const bgSeed = motion?.props?.bgSeed ?? motion.segmentIndex ?? motionIndex;
    if (motion.templateOverride && isKnownTemplate(motion.templateOverride)) {
      template = motion.templateOverride;
      cfg = { ...(motion.templateProps || {}) };
      // Backfill required params from the segment text if the override omitted them.
      const reg = TEMPLATE_REGISTRY[template];
      if (reg.params.includes("words") && !cfg.words) cfg.words = pickWords(segmentText, 5);
      if (reg.params.includes("headline_words") && !cfg.headline_words) cfg.headline_words = pickWords(segmentText, 4);
    } else {
      const sel = selectMotionForText(segmentText, { bgSeed });
      motion.selectorReason = sel?.reason || "";

      // م١٦: Critical Moment is NOT an iframe template — it's a black-screen,
      // word-by-word overlay (LiveCriticalMomentOverlay + a render branch) that
      // pulls its words from the caption timestamps inside the motion window.
      // Triggered by the selector (warning words) OR an explicit critical request.
      // Stamp it and return; the overlay/renderer take it from here.
      if (sel?.pattern === "critical_moment" || motion.motionType === "critical") {
        delete motion.htmlPath;
        delete motion.htmlGeneratedAt;
        motion.engine = "critical";
        motion.critical = true;
        delete motion.template;
        delete motion.cutLocal;
        delete motion.seekOffset;
        delete motion.noKineticHandoff;

        // جملة تشويق/فاصلة (teaser): النافذة = آخر ٤-٧ كلمات من الجملة بتوقيت
        // الكابشن الفعلي — فالشاشة السوداء تظهر عند «القفلة» فقط، لا من أول
        // الجملة. (أوفرلي critical يعرض كلمات الكابشن داخل نافذته، فضبط
        // النافذة = ضبط الكلمات المعروضة.)
        const isTeaser = !!(sel?.props?.teaser || motion.teaser || (motion.props || {}).teaser);
        if (isTeaser) {
          try {
            const capPath = join(projectDir, "captions.json");
            if (existsSync(segPath) && existsSync(capPath)) {
              const segs2 = (JSON.parse(await readFile(segPath, "utf-8")).segments) || [];
              const at2 = motion.customStartTime ?? motion.originalStartTime;
              let seg2 = at2 != null ? segs2.find((s) => at2 >= s.start && at2 < s.end) : null;
              if (!seg2 && motion.segmentIndex != null) seg2 = segs2[motion.segmentIndex];
              if (seg2 && seg2.outputStart != null) {
                const capsRaw = JSON.parse(await readFile(capPath, "utf-8"));
                const capArr = Array.isArray(capsRaw) ? capsRaw : (capsRaw?.captions || []);
                const segOutEnd = seg2.outputEnd ?? (seg2.outputStart + ((seg2.end || 0) - (seg2.start || 0)));
                const words = [];
                for (const c of capArr) for (const w of (c.words || [])) {
                  const os = w.globalStart ?? w.startTime ?? c.startTime;
                  if (os == null) continue;
                  if (os >= seg2.outputStart - 0.03 && os < segOutEnd + 0.03) {
                    words.push({ os, oe: (w.globalEnd ?? w.endTime ?? os + 0.3) });
                  }
                }
                words.sort((a, b) => a.os - b.os);
                if (words.length >= 3) {
                  const take = Math.min(7, words.length); // آخر ٤-٧ (أو الجملة كلها لو أقصر)
                  const lastWs = words.slice(-take);
                  const startOut = Math.max(seg2.outputStart, lastWs[0].os - 0.10);
                  const endOut = lastWs[lastWs.length - 1].oe + 0.35;
                  motion.customStartTime = Math.round((seg2.start + (startOut - seg2.outputStart)) * 1000) / 1000;
                  motion.customDuration = Math.round((endOut - startOut) * 1000) / 1000;
                  motion.teaser = true;
                }
              }
            }
          } catch {}
        }

        await writeJsonAtomic(motionPath, motionCodes);
        return NextResponse.json({
          success: true, engine: "critical", critical: true,
          teaser: !!motion.teaser,
          customStartTime: motion.customStartTime, customDuration: motion.customDuration,
        });
      }

      // ── توجيه ذكي بتلميحات الـAI (imageQuery/points/number) ──
      // نقاط متعددة قابلة للربط بصور → arrow-trail. كيان/معلم/حالة مذكورة
      // (مثل «نشاط الرجل») → صورة مطابقة + circle-pop. رقم/عدّ → spotlight-num.
      // أي فشل في جلب الصورة → نتجاهل التلميح ونرجع للمنطق النصّي (بلا صورة غلط).
      const hp = motion.props || {};
      const mtype = String(motion.motionType || hp.motionType || "").toLowerCase();
      // الـAI أصلاً يقترح imageSearch للجُمل ذات الكيان/الحالة/المنتج — نستعمله.
      const imageQuery = motion.imageSearch || hp.imageSearch || motion.imageQuery || hp.imageQuery || null;
      const imageKind = motion.imageKind || hp.imageKind || "concept";
      // نقاط قائمة/خطوات من الـAI — مختصرة بلا إيموجي (helper).
      const points = displayItems(motion, 3);
      // الرقم من الجملة المنطوقة نفسها فقط (خانة واحدة ١-٩) — لا نثق برقم الـAI
      // الخارجي (target/number): باگ «90» على مقطع «نص ثانية» بلا أي رقم.
      const numHint = (motion.number || hp.number || hp.target || mtype === "counter")
        ? pickSingleDigit(segmentText)
        : null;
      // شرط الصورة: نطلب صورة فقط لو الـAI حدّد subject بصري ملموس صراحةً
      // (imageSearch)؛ وما نستعملها إلا لو رجعت صورة فعلاً — وإلا موشن نصّي (بلا
      // صورة غلط/مجهر على جملة عامّة).
      // arrow-trail = ٣ نقاط قصيرة مفهومة (كلمة/كلمتين) + صورة.
      if (points.length >= 3 && imageQuery) {
        const img = await sourceImage(imageQuery, imageKind, segmentText);
        if (img) {
          template = "arrow-trail";
          cfg = { image: img, words: points.slice(0, 3).map((x) => x.split(/\s+/).slice(0, 2).join(" ")) };
        }
      }
      // circle-pop لكيان/معلم/منتج/حالة بصرية ملموسة مع صورة — ليس للاقتباس/القائمة
      // ولا للجُمل العامّة (mtype فيه صورة صريحة: media/big_word/badge).
      const CIRCLE_POP_TYPES = ["media", "big_word", "badge", "reveal_text", "kinetic", "glass_card"];
      if (!template && imageQuery && CIRCLE_POP_TYPES.includes(mtype)) {
        const img = await sourceImage(imageQuery, imageKind, segmentText);
        if (img) { template = "circle-pop"; cfg = { image: img, headline_words: displayWords(motion, segmentText, 3), highlight_idx: 0 }; }
      }
      if (!template && numHint && !/[%٪]/.test(segmentText)) {
        template = "spotlight-num"; cfg = { number: String(numHint).trim(), words: displayWords(motion, segmentText, 6) };
      }
      // احترام تصنيف الـAI النصّي: اقتباس/آية/حديث → quote-paper (الـselector يتجاهل motionType).
      if (!template && ["quote", "quran", "hadith"].includes(mtype)) {
        template = "quote-paper"; cfg = { words: pickWords(hp.text || hp.title || segmentText, 8), source: hp.source || "" };
      }
      // مقارنة (جانبان) → icon-callout «A ← B» — لا quote-paper (باگ: مقارنة طلعت اقتباس).
      if (!template && ["comparison", "scale_compare"].includes(mtype)) {
        const two = cleanTextFromProps(motion);
        const words = (two && two.length >= 2) ? two : displayWords(motion, segmentText, 4);
        template = "icon-callout"; cfg = { words, highlight_idx: words.length - 1, icon: "line-md:compass-loop" };
      }
      // بقية أنواع الـAI النصّية العامّة → icon-callout بنص مختصر (بدل ما يعيد
      // السيلكتور تحليل النص الخام ويقع على قالب غير مناسب مثل الاقتباس).
      const TEXT_TYPES = ["big_word", "kinetic", "typewriter", "reveal_text", "glass_card", "phase", "list", "badge", "warning", "gauge", "progress_bar", "media"];
      if (!template && TEXT_TYPES.includes(mtype)) {
        const words = displayWords(motion, segmentText, 4);
        template = "icon-callout"; cfg = { words, highlight_idx: 0, icon: pickIcon(segmentText) };
      }

      // إن لم يُطبَّق تلميح → المنطق النصّي مع التنويع (لا تكرار قالب متجاور).
      if (!template) {
        const segsForVariety = existsSync(segPath)
          ? (JSON.parse(await readFile(segPath, "utf-8")).segments || [])
          : [];
        const assigned = assignTemplatesWithVariety(motionCodes, segsForVariety)[motionIndex];
        if (assigned) {
          ({ template, cfg, fallbackFrom } = assigned);
        } else {
          ({ template, cfg, fallbackFrom } = mapToTemplate(sel, segmentText));
        }
        // نص الـAI النظيف (props) يتفوّق على كلمات التفريغ الخام/المقطوعة.
        cfg = applyCleanText(template, cfg, motion);
      }
    }

    // Honor a user-chosen background if present on the motion.
    if (motion.background || motion.props?.background) {
      cfg.background = motion.background || motion.props.background;
    }

    // Build the standalone composition.
    let built;
    try {
      built = await buildMotionTemplate(template, cfg);
    } catch (e) {
      return NextResponse.json({ error: "فشل بناء القالب: " + (e.message || String(e)), template }, { status: 502 });
    }

    // Write the HTML.
    const outDir = join(projectDir, "hyperframes");
    if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
    const outPath = join(outDir, `motion_${motionIndex}.html`);
    await writeFile(outPath, built.html, "utf-8");

    // Stamp the motion entry with the template + timing the overlay/renderer need.
    const t = built.timing;
    motion.htmlPath = `hyperframes/motion_${motionIndex}.html`;
    motion.htmlGeneratedAt = Date.now();
    motion.engine = "template";
    motion.template = template;
    motion.templateProps = cfg;
    motion.cutLocal = t.cutLocal;
    motion.clearedLocal = t.clearedLocal;
    motion.noKineticHandoff = t.noKineticHandoff;
    motion.seekOffset = t.seekOffset;
    motion.leadSec = t.lead || 0; // تقديم بداية الموشن (overlay-timing) ليتزامن المحتوى مع الجملة
    motion.sceneVideo = !!t.sceneVideo; // needs embedSrc/embedBase on the iframe URL
    motion.bgVideo = !!t.bgVideo;       // template-owned bg video → exact=1 in render
    // Visible scene window — the motion overlay window (preview + render) uses
    // this as its duration; the iframe is driven with an added cutLocal offset.
    motion.customDuration = t.visibleDuration;
    if (fallbackFrom) motion.fallbackFrom = fallbackFrom;
    await writeJsonAtomic(motionPath, motionCodes);

    return NextResponse.json({
      success: true,
      htmlPath: motion.htmlPath,
      template,
      fallbackFrom: fallbackFrom || null,
      timing: t,
      bytes: built.html.length,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
