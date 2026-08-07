// Shared overlay timing — the SINGLE source of truth for motion/broll/split
// positions and durations. Consumed by:
//   - Remotion VideoComposition (render)
//   - Editor timeline UI (preview)
// so both always agree on what plays, when, and for how long.
//
// Rules (user spec):
//   1) Motion wins. A user-placed motion must always render.
//   2) When a b-roll or split overlaps a motion, the b-roll/split is SHRUNK
//      (start pushed forward or end pulled back) to not overlap the motion.
//   3) If shrinking leaves the b-roll/split shorter than MIN_OVERLAY_SEC
//      (1.5s), it's dropped entirely.
//   4) B-rolls/splits still overlap-filter against each other (first wins,
//      priority: uploaded > AI broll > AI split).
//   5) Overlays NEVER show on top of removed (gap) regions — if an overlay's
//      time range crosses a segment boundary, it splits into multiple parts,
//      one per kept segment it overlaps. Each part is a contiguous slice that
//      stays entirely inside one kept segment.
//
// Public shape:
//   computeOverlayPlan({ motionCodes, segments, fps }) → {
//     motions:  [{ m, key, startSec, endSec, fromFrame, durFrames, parts: [...] }],
//     brolls:   [{ m, key, startSec, endSec, fromFrame, durFrames, status, parts: [...] }],
//     dropped:  [{ m, key, reason }],
//   }
//
// Each `parts` entry:
//   {
//     startSec, endSec,             // output-time range of this part
//     fromFrame, durFrames,         // same, in frames
//     offsetFrames,                 // frames since the overlay's very first part
//                                   // — used by the renderer to keep inner
//                                   //   animations (video playback, counters,
//                                   //   typewriters) continuous across the gap
//     segmentIndex,                 // which kept segment this part lives in
//   }

export const MOTION_DEFAULT_SEC = 3;      // default motion duration
export const BROLL_DEFAULT_SEC = 3.5;     // default b-roll/split duration
export const BROLL_RENDER_CAP_SEC = 3;    // hard cap for AI b-roll when sized from segment
export const BROLL_BLEED_SEC = 0.5;       // allowable bleed past segment end
export const MIN_OVERLAY_SEC = 1.5;       // B below this after shrinking → dropped
// split-broll: السبلت يغطّي مقطعه حتى لو قصير (لقطته = مدة كلام المتحدث) فلا
// تنكشف لقطة المتحدث كامل الشاشة بين السبلتات. النمط ai يبقى على MIN_OVERLAY_SEC.
export const MIN_SPLIT_SEC = 0.4;
export const MIN_PART_SEC = 0.3;          // slivers smaller than this are dropped

// نضمّن customStartTime/originalStartTime في المفتاح: في الفيديو أحادي الكتلة كل
// الـ overlays لها segmentIndex=0، فبدونه يتكرّر المفتاح (motion||0|) ويحذف React
// عناصر. الوقت الصريح يجعل كل overlay فريداً.
export const keyOf = (m) =>
  `${m.type}|${m.filename || ""}|${m.segmentIndex ?? "?"}|${m.customStartTime ?? m.originalStartTime ?? ""}|${m.chunkIndex ?? ""}`;

// سبلتان فجوتهما ≤ هذا = "ملتصقان" (سلسلة واحدة — المتحدث لا يطلع/ينزل بينهما).
export const SPLIT_MERGE_GAP = 0.35;

// النزول الافتراضي للمتحدث في السبلت (٢٥٪) لو ما توفّر تحليل وجه.
export const SPLIT_DROP_DEFAULT = 0.25;

// نسبة نزول المتحدث في السبلت محسوبة من موضع الوجه عمودياً (centerY 0-1):
// نريد مركز الوجه ينتهي عند ~0.72 (وسط النصف السفلي) بعد النزول، فالنزول =
// 0.72 − centerY، مقيّداً [0.12, 0.55]. بلا وجه → الافتراضي. يُستعمل في المعاينة
// والرندر من نفس المصدر فيتطابق النزول، ويتكيّف مع ارتفاع/انخفاض الوجه في الكادر.
export function splitDropFromFaceCenterY(centerY) {
  if (centerY == null || !(centerY > 0)) return SPLIT_DROP_DEFAULT;
  const drop = 0.72 - centerY;
  return Math.max(0.12, Math.min(0.55, Math.round(drop * 1000) / 1000));
}

// دمج نوافذ السبلت المتلاصقة في "سلاسل" نزول/طلوع المتحدث — مصدر واحد
// يستهلكه الرندر (tweens على #cut) والمعاينة (transform على فيديو المتحدث)،
// فلا يختلف توقيت نزول المتحدث بين الجهتين أبداً.
export function computeSplitRuns(brolls) {
  const splits = (brolls || [])
    .filter((b) => (b.m?.type ?? b.type) === "split")
    .map((b) => ({ startSec: b.startSec, endSec: b.endSec }))
    .sort((a, b) => a.startSec - b.startSec);
  const runs = [];
  for (const s of splits) {
    const last = runs[runs.length - 1];
    if (last && s.startSec - last.endSec <= SPLIT_MERGE_GAP) last.endSec = Math.max(last.endSec, s.endSec);
    else runs.push({ startSec: s.startSec, endSec: s.endSec });
  }
  return runs;
}

function originalToOutputSec(origTime, segments) {
  for (const seg of segments) {
    if (origTime >= seg.start && origTime <= seg.end) {
      return seg.outputStart + (origTime - seg.start);
    }
  }
  // Fallback: SNAP to the nearest kept-segment boundary. User rule: if a clip
  // was placed on a deleted region (customStartTime inside a gap), anchor it
  // to the closest green segment instead of leaving it floating. We pick the
  // start of the closest segment so the clip begins right where the speaker
  // resumes, not in the middle of a cut.
  let best = null, bestDist = Infinity;
  for (const seg of segments) {
    const dStart = Math.abs(seg.start - origTime);
    if (dStart < bestDist) { bestDist = dStart; best = seg.outputStart; }
    const segEnd = seg.end;
    const segOutEnd = seg.outputEnd ?? (seg.outputStart + (seg.duration || 0));
    const dEnd = Math.abs(segEnd - origTime);
    if (dEnd < bestDist) { bestDist = dEnd; best = segOutEnd; }
  }
  return best;
}

// Find the segment that contains a given original-time, with a small
// tolerance for floating-point drift. Falls back to segments[segmentIndex]
// only if the original-time is clearly far from any segment (>0.3s).
function findSegmentAt(origTime, segmentIndex, segments) {
  if (origTime != null) {
    // Exact containment
    for (const s of segments) {
      if (origTime >= s.start && origTime <= s.end) return s;
    }
    // Near match (0.3s tolerance — handles the case where origTime is
    // slightly outside due to cut alignment)
    let best = null, bestDist = 0.3;
    for (const s of segments) {
      const dist = Math.min(Math.abs(s.start - origTime), Math.abs(s.end - origTime));
      if (dist < bestDist) { bestDist = dist; best = s; }
    }
    if (best) return best;
  }
  // Last resort: segmentIndex
  return segments[segmentIndex] || null;
}

// Cap the duration a b-roll/split can legitimately have so a bogus
// `customDuration` (set by an old drag bug, for example) can't cause the
// clip to span half the video. Keep the cap wider than the render cap so
// user-tuned durations still work, but prevent runaway values.
const BROLL_USER_CAP_SEC = 8;

// Compute raw (pre-collision) range for a motion clip.
function rawMotionRange(m, segments) {
  let startSec = null;
  // customStartTime = الموضع الصريح الذي يضعه المستخدم (سحب من مكتبة الموشن،
  // أو تحريك موشن موجود على التايم لاين). يفوز على originalStartTime وعلى
  // segmentIndex — نفس أولوية البيرول (rawBrollRangeClean). قبل هذا التصحيح
  // كان الموشن يتجاهل customStartTime كلياً ويسقط على segments[segmentIndex]
  // .outputStart، وبما أن إفلات القالب يثبّت segmentIndex على أول مقطع صالح
  // (٢)، كانت كل الموشنات المضافة تنزل على نفس الثانية (شكوى المستخدم).
  if (m.customStartTime != null) {
    startSec = originalToOutputSec(m.customStartTime, segments);
  }
  if (startSec == null && m.originalStartTime != null) {
    startSec = originalToOutputSec(m.originalStartTime, segments);
  }
  if (startSec == null) {
    const seg = segments[m.segmentIndex];
    if (seg) startSec = seg.outputStart;
  }
  if (startSec == null) return null;
  const dur = (m.customDuration != null && m.customDuration > 0)
    ? m.customDuration
    : MOTION_DEFAULT_SEC;
  // بداية الكليب = لحظة بدء ظهور الموشن (بلا تقديم leadSec). كان التقديم يجعل
  // الكليب يبدأ قبل ظهور الموشن بثانية تقريباً (شكوى المستخدم)؛ الآن البداية
  // مطابقة للحظة الجملة/المحتوى. يُطبّق على المعاينة والرندر معاً (مصدر واحد).
  return { startSec, endSec: startSec + dur };
}

// Compute raw (pre-collision) range for a b-roll or split clip.
// allSplit (النمط split-broll): السبلت يغطّي **كامل مدة مقطعه** (لا cap 3ث) فتصير
// السبلتات متلاصقة تغطّي الفيديو كله — يصلح التايم لاين + المعاينة + الرندر من مصدر واحد.
function rawBrollRangeClean(m, segments, allSplit = false) {
  // شريحة سبلت (split-broll): المقطع الطويل مقسّم لـ chunkCount لقطات. نحسب
  // نافذتها من المقطع **الحالي** بالوقت الناتج وقت العرض — فتتبع المقطع مهما
  // تغيّر (تعديل التايم لاين)، تقسّمه بالضبط، ولا تتجاوزه ولا تترك فجوة. أمتن
  // من تخزين وقت مطلق (الذي ينكسر لو تغيّرت أو تداخلت المقاطع).
  // استثناء: سحب المستخدم (customStartTime) يفوز حتى على الشريحة — وإلا تحريك
  // شريحة سبلت من التايم لاين يرتد بصمت (نفس مبدأ إصلاح الموشن).
  if (m.chunkCount > 1 && m.chunkIndex != null && m.customStartTime == null) {
    const seg = segments[m.segmentIndex];
    if (!seg) return null;
    const segOutEnd = seg.outputEnd ?? (seg.outputStart + (seg.duration || 0));
    const chunkDur = (segOutEnd - seg.outputStart) / m.chunkCount;
    const startSec = seg.outputStart + m.chunkIndex * chunkDur;
    return { startSec, endSec: startSec + chunkDur };
  }
  if (m.customStartTime != null) {
    const outStart = originalToOutputSec(m.customStartTime, segments);
    if (outStart == null) return null;
    // Cap user-placed duration at BROLL_USER_CAP_SEC so a drag bug or a
    // stale value can't let the clip span multiple segments and paint over
    // removed regions.
    const requested = m.customDuration || BROLL_DEFAULT_SEC;
    const dur = Math.min(requested, BROLL_USER_CAP_SEC);
    return { startSec: outStart, endSec: outStart + dur };
  }
  // AI-placed clip — use findSegmentAt with tolerance so a 0.1s drift on
  // originalStartTime doesn't fall through to the wrong segmentIndex.
  const seg = findSegmentAt(m.originalStartTime, m.segmentIndex, segments);
  if (!seg) return null;
  const segOutEnd = seg.outputEnd ?? (seg.outputStart + (seg.duration || 0));
  const segDur = segOutEnd - seg.outputStart;
  let dur;
  if (m.customDuration != null && m.customDuration > 0) {
    dur = Math.min(m.customDuration, BROLL_USER_CAP_SEC);
  } else if (allSplit && m.type === "split") {
    // النمط split-broll: غطِّ مدة المقطع كاملة (بلا cap) فتتلاصق السبلتات.
    dur = segDur;
  } else {
    dur = Math.min(segDur + BROLL_BLEED_SEC, BROLL_RENDER_CAP_SEC);
  }
  return { startSec: seg.outputStart, endSec: seg.outputStart + dur };
}

// Subtract motion ranges from a single b-roll range. Returns the largest
// remaining contiguous slice (or null if nothing ≥ MIN_OVERLAY_SEC survives).
function subtractMotions(range, motionRanges) {
  const motions = motionRanges
    .filter(mr => mr.endSec > range.startSec && mr.startSec < range.endSec)
    .sort((a, b) => a.startSec - b.startSec);
  if (motions.length === 0) return { ...range, shrunk: false };

  const free = [];
  let cursor = range.startSec;
  for (const mr of motions) {
    if (mr.startSec > cursor) free.push({ startSec: cursor, endSec: Math.min(mr.startSec, range.endSec) });
    cursor = Math.max(cursor, mr.endSec);
  }
  if (cursor < range.endSec) free.push({ startSec: cursor, endSec: range.endSec });

  let best = null;
  for (const f of free) {
    const d = f.endSec - f.startSec;
    if (!best || d > (best.endSec - best.startSec)) best = f;
  }
  if (!best) return null;
  const bestDur = best.endSec - best.startSec;
  if (bestDur + 1e-6 < MIN_OVERLAY_SEC) return null;
  return { ...best, shrunk: true };
}

// Split a single output-time range into one or more parts, each entirely
// inside one kept segment. This is what enforces the user rule "overlay is
// only shown on green, never on gray". The sum of parts may be shorter than
// the input range (we drop the slices that would fall inside inter-segment
// gaps — those gaps are physically removed from the output anyway, so nothing
// is actually clipped; we just stop the overlay from redrawing over the cut).
function splitAcrossKeepSegments(range, segments, fps) {
  const F = (sec) => Math.round(sec * fps);
  const raw = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const segStart = seg.outputStart;
    const segEnd = seg.outputEnd ?? (segStart + (seg.duration || 0));
    const partStart = Math.max(range.startSec, segStart);
    const partEnd = Math.min(range.endSec, segEnd);
    const partDur = partEnd - partStart;
    if (partDur + 1e-6 >= MIN_PART_SEC) {
      raw.push({
        startSec: partStart,
        endSec: partEnd,
        segmentIndex: i,
      });
    }
  }
  // Assign offsetFrames so inner-animation frames stay continuous across gaps.
  // Each part's offset = total frames of all previous parts summed.
  let offset = 0;
  return raw.map(p => {
    const fromFrame = F(p.startSec);
    const durFrames = F(p.endSec) - fromFrame;
    const part = {
      ...p,
      fromFrame,
      durFrames,
      offsetFrames: offset,
    };
    offset += durFrames;
    return part;
  });
}

export function computeOverlayPlan({ motionCodes, segments, fps, allSplit = false }) {
  const out = { motions: [], brolls: [], dropped: [] };
  if (!Array.isArray(motionCodes) || !Array.isArray(segments) || segments.length === 0) {
    return out;
  }
  const F = (sec) => Math.round(sec * fps);

  // 1) Motions first — always accepted.
  const motionRanges = [];
  for (const m of motionCodes) {
    if (m.type !== "motion") continue;
    const r = rawMotionRange(m, segments);
    if (!r) { out.dropped.push({ m, key: keyOf(m), reason: "no-segment" }); continue; }
    motionRanges.push(r);
    const parts = splitAcrossKeepSegments(r, segments, fps);
    if (parts.length === 0) {
      // motion fell entirely inside gaps — shouldn't happen, but guard.
      out.dropped.push({ m, key: keyOf(m), reason: "no-overlap-with-kept-segments" });
      continue;
    }
    out.motions.push({
      m, key: keyOf(m),
      startSec: r.startSec, endSec: r.endSec,
      fromFrame: F(r.startSec), durFrames: F(r.endSec - r.startSec),
      parts,
    });
  }

  // 2) B-rolls/splits — subtract motions, then overlap-filter among themselves.
  const priority = (m) => m.uploaded ? 0 : (m.type === "broll" ? 1 : 2);
  const candidates = motionCodes
    .filter(m => (m.type === "broll" || m.type === "split") && m.filename)
    .map(m => ({ m, raw: rawBrollRangeClean(m, segments, allSplit) }))
    .filter(x => {
      if (!x.raw) out.dropped.push({ m: x.m, key: keyOf(x.m), reason: "no-segment" });
      return !!x.raw;
    })
    .sort((a, b) => {
      const p = priority(a.m) - priority(b.m);
      return p !== 0 ? p : a.raw.startSec - b.raw.startSec;
    });

  const acceptedRanges = [];
  for (const c of candidates) {
    const afterMotion = subtractMotions(c.raw, motionRanges);
    if (!afterMotion) {
      out.dropped.push({ m: c.m, key: keyOf(c.m), reason: "collides-with-motion" });
      continue;
    }
    // EPS tolerance: adjacent split chunks share a boundary (chunk N ends where
    // chunk N+1 starts). Floating-point drift in the output-time mapping can make
    // that shared edge overlap by ~1e-5, which would wrongly drop the next chunk
    // and leave a gap (speaker full-screen). A 20ms tolerance treats touching
    // edges as non-overlapping while still catching any real overlap.
    const EPS = 0.02;
    const overlapsAccepted = acceptedRanges.some(a =>
      !(afterMotion.endSec <= a.startSec + EPS || afterMotion.startSec >= a.endSec - EPS)
    );
    if (overlapsAccepted) {
      out.dropped.push({ m: c.m, key: keyOf(c.m), reason: "collides-with-broll" });
      continue;
    }
    const dur = afterMotion.endSec - afterMotion.startSec;
    // split-broll: لا تُسقط السبلت القصير — نبي تغطية كاملة لكل المقاطع.
    const minOverlay = (allSplit && c.m.type === "split") ? MIN_SPLIT_SEC : MIN_OVERLAY_SEC;
    if (dur + 1e-6 < minOverlay) {
      out.dropped.push({ m: c.m, key: keyOf(c.m), reason: "too-short" });
      continue;
    }
    const parts = splitAcrossKeepSegments(afterMotion, segments, fps);
    if (parts.length === 0) {
      out.dropped.push({ m: c.m, key: keyOf(c.m), reason: "no-overlap-with-kept-segments" });
      continue;
    }
    acceptedRanges.push({ startSec: afterMotion.startSec, endSec: afterMotion.endSec });
    out.brolls.push({
      m: c.m, key: keyOf(c.m),
      startSec: afterMotion.startSec, endSec: afterMotion.endSec,
      fromFrame: F(afterMotion.startSec), durFrames: F(dur),
      status: afterMotion.shrunk ? "shrunk" : "accepted",
      shrunkFrom: afterMotion.shrunk ? { startSec: c.raw.startSec, endSec: c.raw.endSec } : undefined,
      parts,
    });
  }

  // ملاحظة: أُزيلت قاعدة "تمديد السلاسل" القديمة. كانت تمدّد كل سبلت ليبتلع فجوات
  // المقاطع المُسقطة (فتصير لقطة واحدة تتجاوز 9ث — يخالف قاعدة "بالكثير 3ث").
  // الآن التغطية الكاملة تأتي ضمنياً: كل مقطع مغطّى بسبلت = مدته (أو عدة شرائح ≤3ث
  // عند المعالجة)، والمقاطع متتالية في الوقت الناتج بلا فجوات، والقصيرة لم تعد
  // تُسقط (MIN_SPLIT_SEC). فالسبلتات متلاصقة 0→النهاية تلقائياً، وأقصر، ومتطابقة
  // في المعاينة والرندر (مصدر واحد).

  return out;
}
