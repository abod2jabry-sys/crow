// motion-selector.js
// Smart motion selection + variation validation for the 7 SKILL patterns.
//
// Two exports:
//   selectMotionForText(text, opts) → { pattern, props, reason }
//   enforceVariation(motions)      → motions[] with bgSeed / pattern tweaks
//                                     so consecutive motions differ in ≥2 of 4 attrs.
//
// No AI calls needed — rule-based. Fast and deterministic.

// Arabic/Latin digit detector
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const HAS_ARABIC_DIGITS = /[٠-٩]/;
const HAS_LATIN_DIGITS = /\d/;
const HAS_PERCENT = /[%٪]|بالم[اة]ية|نسبة/i;

// Trigger phrases for each pattern
const CRITICAL_WORDS = ["انتبه", "احذر", "خطر", "تحذير", "لا تفعل", "ممنوع", "توقف", "لحظة", "انتبهوا"];
// جُمل التشويق/الفاصلة (طلب المستخدم): نهاية غامضة أو وعد بما بعدها — تاخذ نفس
// أوفرلي الشاشة السوداء كلمة-كلمة (critical) لكن على آخر ٤-٧ كلمات من الجملة.
const TEASER_RE = /(يفرق|بيفرق|حيفرق|هيفرق|رح يفرق|راح يفرق)\s*(معك|معاك|وياك)|(تتغير|حتتغير|بتتغير|هتتغير|رح تتغير|راح تتغير)\s*(حياتك|كل شي|كل شيء)|من هون (وطالع|وفوق|بتبدأ|تبدأ|حتتغير)|من هنا (تبدأ|يبدأ|بتتغير)|المفاجأة|خليك (معي|للآخر|للنهاية)|كمل (للآخر|معي|للنهاية)|اسمع (زين|اللي بعده|للآخر)|اللي بعده (أهم|أقوى)|وإيش ممكن يسوي|كيف يعني|شو يعني|وش السالفة|إيش السالفة|صدق أو لا تصدق|ما تتوقع (اللي|إيش)/;
// Sacred text markers — send to QuranHadithMotion.
const QURAN_MARKERS = ["قال الله", "قال تعالى", "يقول الله", "في محكم التنزيل", "بسم الله", "قرآن", "الآية"];
const HADITH_MARKERS = ["قال رسول الله", "قال النبي", "عن النبي", "رواه البخاري", "رواه مسلم", "حديث شريف", "صحيح البخاري", "صحيح مسلم"];
// User ask: discount mentions get a DiscountBanner layer (not a motion).
// Keep this list tight — only words that UNAMBIGUOUSLY signal a deal. "عرض" is
// dropped because it collides with normal speech ("اعرض لك"/"عرض الشاشة"); use
// the plural "عروض" which is almost always promotional.
const DISCOUNT_WORDS = ["خصم", "تخفيض", "حسم", "عروض", "اوفر", "أوفر"];
const FREE_WORDS = ["مجاناً", "مجانا", "ببلاش"];
const COMPARISON_PAIRS = [
  ["قبل", "بعد"],
  ["قديماً", "حديثاً"],
  ["القديم", "الجديد"],
  ["الخطأ", "الصح"],
  ["البطيء", "السريع"],
];
const ENUMERATORS = ["أولاً", "ثانياً", "ثالثاً", "رابعاً", "أول", "ثاني", "ثالث", "رابع", "1.", "2.", "3.", "•", "-"];
const QUOTE_MARKERS = ["قال", "يقول", "ذكر", "بحسب", "حسب", "\"", "«", "»", "——", "—"];

// helper: count how many of a list appears in text
function countMatches(text, list) {
  let n = 0;
  for (const w of list) if (text.includes(w)) n++;
  return n;
}

// helper: find first percent-like number in text (e.g. 97%, ٩٠٪, 50 بالمئة)
function extractPercent(text) {
  // arabic digits + optional %/٪
  const arMatch = text.match(/([٠-٩]+)\s*[%٪]?/);
  const enMatch = text.match(/(\d+)\s*[%٪]?/);
  const mapArabicToInt = (s) => parseInt(s.replace(/[٠-٩]/g, d => ARABIC_DIGITS.indexOf(d)), 10);
  if (arMatch) return { value: mapArabicToInt(arMatch[1]), raw: arMatch[0] };
  if (enMatch) return { value: parseInt(enMatch[1], 10), raw: enMatch[0] };
  return null;
}

// helper: detect "from X to Y" pattern
function extractNumberTransition(text) {
  // من X إلى Y (arabic) — handle both digit systems
  const m = text.match(/من\s*([\d٠-٩]+)\s*(?:إلى|الى|لـ|ل)\s*([\d٠-٩]+)/);
  if (!m) return null;
  const norm = (s) => parseInt(s.replace(/[٠-٩]/g, d => ARABIC_DIGITS.indexOf(d)) || s, 10);
  return { from: norm(m[1]), to: norm(m[2]) };
}

// Split a sentence into list items by common separators
function splitList(text) {
  // common Arabic list separators: و، — ، ،
  return text
    .split(/[،,]|\s+و\s+|\s+ثم\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 1 && s.length < 40);
}

// ─────────────────────────────────────────────────────────────
//  selectMotionForText
// ─────────────────────────────────────────────────────────────
export function selectMotionForText(text, opts = {}) {
  const t = (text || "").trim();
  if (!t) return fallback(opts);

  // 0) QURAN / HADITH — sacred text takes absolute priority. Caller MUST provide
  // the correctly-tashkeeled verse/hadith text in opts.sacredText (or enrich
  // via AI afterwards); the selector just routes to the right pattern.
  const hasQuran = QURAN_MARKERS.some(w => t.includes(w));
  const hasHadith = HADITH_MARKERS.some(w => t.includes(w));
  if (hasQuran || hasHadith) {
    return {
      pattern: hasQuran ? "quran" : "hadith",
      props: {
        motionType: hasQuran ? "quran" : "hadith",
        kind: hasQuran ? "quran" : "hadith",
        text: opts.sacredText || t,         // replace with tashkeeled version upstream
        source: opts.sacredSource || "",
        bgSeed: opts.bgSeed ?? 0,
      },
      needsSacredEnrichment: !opts.sacredText, // hint to caller: fetch correct text
      reason: hasQuran ? "آية قرآنية → Quran motion" : "حديث نبوي → Hadith motion",
    };
  }

  // 1) CRITICAL MOMENT — warnings, danger, strong alerts
  const critHits = countMatches(t, CRITICAL_WORDS);
  if (critHits >= 1 && t.length < 80) {
    const words = t.split(/\s+/).filter(Boolean).slice(0, 5);
    return {
      pattern: "critical_moment",
      props: { words, bgSeed: opts.bgSeed ?? 0 },
      reason: `نص فيه كلمة تحذير (${critHits}) → Critical Moment`,
    };
  }

  // 1b) TEASER / جملة فاصلة — نهاية غامضة أو وعد («حيفرق معك»، «من هون حتتغير
  // حياتك»، سؤال تشويق قبل السالفة). نفس أوفرلي الشاشة السوداء كلمة-كلمة، لكن
  // build-motion-template يضبط نافذته على آخر ٤-٧ كلمات من الجملة (teaser:true).
  if (TEASER_RE.test(t)) {
    const words = t.split(/\s+/).filter(Boolean).slice(-7);
    return {
      pattern: "critical_moment",
      props: { words, teaser: true, bgSeed: opts.bgSeed ?? 0 },
      reason: "جملة تشويق/فاصلة → شاشة سوداء كلمة-كلمة على آخر كلماتها",
    };
  }

  // 2) NUMBER TRANSITION — "من X إلى Y"
  const transition = extractNumberTransition(t);
  if (transition) {
    return {
      pattern: "pattern_big_number",
      props: {
        accent: "تحول",
        number: transition.to,
        from: transition.from,
        suffix: HAS_PERCENT.test(t) ? "%" : "",
        support: t.replace(/من\s*[\d٠-٩]+\s*(?:إلى|الى|لـ|ل)\s*[\d٠-٩]+/, "").trim(),
        bgSeed: opts.bgSeed ?? 0,
        animate: true,
      },
      reason: `تحول رقمي من ${transition.from} إلى ${transition.to} → Big Number`,
    };
  }

  // 3a) DISCOUNT / OFFER — user ask: DO NOT generate a motion graphic for discount.
  // Instead, the discount gets its own oversized banner layer in VideoComposition
  // (rendered where the caption would appear). Return null so proposeMotion skips it.
  const hasDiscount = countMatches(t, DISCOUNT_WORDS) > 0;
  const hasFree = countMatches(t, FREE_WORDS) > 0;
  const pct = extractPercent(t);

  if (hasDiscount || hasFree) {
    return {
      pattern: null,   // signal: no motion
      skipMotion: true,
      reason: hasFree ? "عرض/مجاناً — banner layer يعرضه مكان الكابشن" : "خصم — banner layer يعرضه مكان الكابشن",
    };
  }

  // 3b) PERCENTAGE / STAT — 97%, ٩٠٪, نسبة (no discount wording)
  if (pct && (HAS_PERCENT.test(t) || pct.value >= 10)) {
    return {
      pattern: "pattern_big_number",
      props: {
        accent: HAS_PERCENT.test(t) ? "نسبة" : "",
        number: pct.value,
        suffix: HAS_PERCENT.test(t) ? "%" : "",
        support: t.replace(pct.raw, "").replace(/[%٪]/g, "").trim().slice(0, 40),
        bgSeed: opts.bgSeed ?? 0,
        animate: true,
      },
      reason: `رقم/نسبة ${pct.value} → Big Number`,
    };
  }

  // 4) BEFORE/AFTER — explicit pair words
  for (const [a, b] of COMPARISON_PAIRS) {
    if (t.includes(a) && t.includes(b)) {
      const parts = t.split(new RegExp(`${a}|${b}`)).map(s => s.trim()).filter(Boolean);
      return {
        pattern: "pattern_split_focus",
        props: {
          title: "",
          leftLabel: a, leftValue: parts[0]?.slice(0, 20) || a,
          rightLabel: b, rightValue: parts[1]?.slice(0, 20) || b,
          winner: "right",
          subtitle: "",
          bgSeed: opts.bgSeed ?? 0,
        },
        reason: `مقارنة ${a}/${b} → Split Focus`,
      };
    }
  }

  // 5) LIST / ENUMERATION — bullets, commas, sequence words
  const enumHits = countMatches(t, ENUMERATORS);
  const listItems = splitList(t);
  if (enumHits >= 2 || (listItems.length >= 3 && listItems.length <= 6)) {
    return {
      pattern: "pattern_stacked_lines",
      props: {
        accent: "نقاط",
        lines: listItems.slice(0, 5).map(s => ({ text: s, highlight: false })),
        bgSeed: opts.bgSeed ?? 0,
      },
      reason: `تعداد (${listItems.length} نقاط) → Circle Dots`,
    };
  }

  // 6) QUOTE — contains quote markers
  const quoteHits = countMatches(t, QUOTE_MARKERS);
  if (quoteHits >= 1 && t.length < 200) {
    return {
      pattern: "pattern_centered_focal",
      props: {
        title: t.slice(0, 60),
        subtitle: "",
        imageUrl: opts.imageUrl,
        shape: "circle",
        bgSeed: opts.bgSeed ?? 0,
      },
      reason: `اقتباس → Centered Focal`,
    };
  }

  // 7) SINGLE EMPHATIC WORD — very short text (1-3 words)
  const wordCount = t.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 3 && t.length < 30) {
    return {
      pattern: "pattern_highlighted",
      props: {
        highlighted: t,
        imageUrl: opts.imageUrl,
        bgSeed: opts.bgSeed ?? 0,
      },
      reason: `كلمة مفصلية قصيرة → Highlighted Word`,
    };
  }

  // 8) DEFAULT — title + optional image
  return {
    pattern: "pattern_top_focal",
    props: {
      title: t.split(/[،.]/)[0].trim().slice(0, 30),
      subtitle: "",
      imageUrl: opts.imageUrl,
      bgSeed: opts.bgSeed ?? 0,
    },
    reason: "نص عام → Top Focal (الافتراضي)",
  };
}

function fallback(opts) {
  return {
    pattern: "pattern_top_focal",
    props: { title: "", bgSeed: opts.bgSeed ?? 0 },
    reason: "نص فاضي — Top Focal",
  };
}

// ─────────────────────────────────────────────────────────────
//  enforceVariation — SKILL Rule 5
//    Ensures consecutive motions differ in ≥2 of 4 attributes:
//      1) pattern type
//      2) bg tone (light/dark)
//      3) hasImage (focal present?)
//      4) hasHighlightBox (pattern-inherent)
//
//    If a pair has only 0-1 differences, we bump bgSeed of the second
//    motion until tone flips, which guarantees ≥1 extra difference.
// ─────────────────────────────────────────────────────────────

// bgSeed → tone map (keep in sync with MotionLibrary BACKGROUNDS)
const BG_TONES = ["light", "dark", "dark", "light", "dark", "dark", "light"];

function bgTone(seed) {
  return BG_TONES[Math.abs(seed || 0) % BG_TONES.length];
}

function hasImage(motion) {
  const p = motion.props || {};
  return !!(p.imageUrl || p.mediaUrl || p.sideImageUrl);
}

// Patterns that inherently show a highlight box behind a word
const HIGHLIGHT_BOX_PATTERNS = new Set([
  "pattern_highlighted",
  "pattern_big_number",
  "pattern_split_focus",
]);

function hasHighlightBox(motion) {
  return HIGHLIGHT_BOX_PATTERNS.has(motion.pattern);
}

function attrDiff(a, b) {
  let n = 0;
  if (a.pattern !== b.pattern) n++;
  if (bgTone(a.props.bgSeed) !== bgTone(b.props.bgSeed)) n++;
  if (hasImage(a) !== hasImage(b)) n++;
  if (hasHighlightBox(a) !== hasHighlightBox(b)) n++;
  return n;
}

// Find the nearest bgSeed that flips tone relative to prev
function nearestToneFlip(currentSeed, prevSeed) {
  const prevTone = bgTone(prevSeed);
  for (let delta = 1; delta < BG_TONES.length; delta++) {
    for (const sign of [1, -1]) {
      const candidate = (currentSeed + delta * sign + BG_TONES.length * 2) % BG_TONES.length;
      if (bgTone(candidate) !== prevTone) return candidate;
    }
  }
  return currentSeed;
}

export function enforceVariation(motions) {
  const out = motions.map(m => ({ ...m, props: { ...m.props } }));
  const warnings = [];
  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    const cur = out[i];
    let diffs = attrDiff(prev, cur);
    if (diffs < 2) {
      // Flip the bg tone on `cur` to gain one more difference
      const newSeed = nearestToneFlip(cur.props.bgSeed ?? 0, prev.props.bgSeed ?? 0);
      warnings.push({
        index: i,
        reason: `موشن ${i} مختلف عن السابق في ${diffs} صفة فقط → غيّرت bgSeed من ${cur.props.bgSeed} إلى ${newSeed} لقلب tone`,
      });
      cur.props.bgSeed = newSeed;
      diffs = attrDiff(prev, cur);
      // If still < 2, note it but don't force further changes (pattern choice was user-driven)
      if (diffs < 2) {
        warnings[warnings.length - 1].reason +=
          ` — لا يزال ${diffs} اختلاف (قد تحتاج تغيير نوع الموشن يدوياً)`;
      }
    }
  }
  return { motions: out, warnings };
}

// ─────────────────────────────────────────────────────────────
//  Convenience: build a full motion plan from an array of texts
// ─────────────────────────────────────────────────────────────
export function planMotions(texts, globalOpts = {}) {
  const raw = texts.map((text, i) =>
    selectMotionForText(text, {
      ...globalOpts,
      bgSeed: (globalOpts.bgSeedStart ?? 0) + i,
    })
  );
  const validated = enforceVariation(raw);
  return validated;
}
