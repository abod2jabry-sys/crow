import { NextResponse } from "next/server";
import { readFile, writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { selectMotionForText } from "@/lib/motion-selector";
import { buildMotionTemplate, isKnownTemplate, TEMPLATE_REGISTRY } from "@/lib/motion-builder";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";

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

    // Big number / percentage / stat → circle-reveal-split: a "study screenshot"
    // card with bar chart + the speaker shrinking into a circle. Perfect for stats.
    case "pattern_big_number": {
      const num = p.number != null ? `${p.number}${p.suffix || ""}` : "";
      const support = pickWords(p.support || segmentText, 6).join(" ");
      const headline = `${num ? num + " " : ""}${support}`.trim() || pickWords(segmentText, 6).join(" ");
      return {
        template: "circle-reveal-split",
        cfg: { headline, source: p.source || "" },
      };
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

// Templates that need no external image — the only ones we can freely swap between
// for variety on arbitrary spoken text. (The image/circle templates need a real
// image, so they're not interchangeable substitutes.)
const IMAGE_FREE = ["icon-callout", "quote-paper"];

function defaultCfgFor(template, segmentText) {
  if (template === "quote-paper") return { words: pickWords(segmentText, 8), source: "" };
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
        // Variety: if this template was used by either of the last two motions,
        // swap to an image-free alternative that wasn't (prefer avoiding prev1).
        if (IMAGE_FREE.includes(template) && (template === prev1 || template === prev2)) {
          const alt = IMAGE_FREE.find((t) => t !== template && t !== prev1 && t !== prev2)
            || IMAGE_FREE.find((t) => t !== prev1)
            || IMAGE_FREE.find((t) => t !== template);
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
    const projectDir = join(process.cwd(), "projects", projectId);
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
        await writeJsonAtomic(motionPath, motionCodes);
        return NextResponse.json({ success: true, engine: "critical", critical: true });
      }

      // Pick the template with cross-motion variety (no adjacent repeat),
      // computed deterministically over all motions so concurrent builds agree.
      const segsForVariety = existsSync(segPath)
        ? (JSON.parse(await readFile(segPath, "utf-8")).segments || [])
        : [];
      const assigned = assignTemplatesWithVariety(motionCodes, segsForVariety)[motionIndex];
      if (assigned) {
        ({ template, cfg, fallbackFrom } = assigned);
      } else {
        ({ template, cfg, fallbackFrom } = mapToTemplate(sel, segmentText));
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
    motion.sceneVideo = !!t.sceneVideo; // needs embedSrc/embedBase on the iframe URL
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
