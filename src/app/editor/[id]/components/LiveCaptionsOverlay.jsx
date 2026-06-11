"use client";
import { sfxUrl } from "@/lib/sfx-library";
// Live caption overlay — renders the active caption line directly over the
// <video> in the editor preview (no rendering step). The styling mirrors
// the "creator" caption style used by Remotion at export time so the live
// view matches the final render.
//
// Per the migration plan, captions are also "live in the timeline preview"
// for Phase 1 of the HyperFrames migration. This is plain React DOM (no
// iframe) because captions are simple word stagger + highlight — they don't
// need a separate GSAP timeline.

import { useMemo, useEffect, useRef } from "react";
import { computeOverlayPlan } from "@/lib/overlay-timing";
import { buildDialogueLines, expoOut } from "@/lib/dialogue-pairs";

// ───── Helpers ─────────────────────────────────────────────────
// Map an original-time second to output-time using the project's segments.
// Words/captions outside any kept segment are skipped (return null).
function origToOut(origSec, segments) {
  for (const s of segments) {
    if (origSec >= s.start && origSec <= s.end) {
      return s.outputStart + (origSec - s.start);
    }
  }
  return null;
}

const EMPH_REGEX = /^[\d٠-٩]+$|[!؟?]$/;
function isEmphasized(w) {
  return EMPH_REGEX.test((w || "").trim());
}

// Easing helpers (frame-free — driven by output-time deltas)
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }

// ───── Per-line build ──────────────────────────────────────────
// /api/project returns captions ALREADY in output time (the API rebuilds
// them from segment-aware speech blocks). So `startTime` / `endTime` and
// each word's `globalStart` / `globalEnd` are output-time seconds — no
// further projection is needed. We pass them through.
function projectCaption(cap, _segments) {
  if (cap.endTime == null || cap.startTime == null) return null;
  const words = (cap.words || []).map(w => ({
    content: w.text || w.content,
    outStart: w.globalStart ?? w.startTime ?? cap.startTime,
    outEnd: w.globalEnd ?? w.endTime ?? cap.endTime,
  }));
  return { text: cap.text, outStart: cap.startTime, outEnd: cap.endTime, words };
}

// Mirror of CaptionStyles.jsx splitCaptionIntoLines — keep behavior in sync
// so the live preview renders the SAME sub-lines the Remotion render does.
// Long captions (e.g. 10+ words) become multiple sub-lines of up to 4 words,
// each timed to its words' globalStart/End. Without this, a long caption
// would only show its first 4 words and the rest would never appear live.
function splitIntoSubLines(cap, maxWords = 4) {
  const words = cap.words || [];
  if (words.length === 0) return [cap];
  const isSentenceEnd = (t) => /[؟?!.؛]$/.test(t || "");
  const isSoftBreak = (t) => /[،,]$/.test(t || "");
  const out = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    out.push({
      text: buf.map(w => w.content).join(" "),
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
    // طلب المستخدم: حد maxWords صارم — لا يتجاوز أبداً (كان فيه استثناء يسمح
    // بكلمة خامسة لتفادي سطر بكلمة يتيمة؛ أُزيل عشان الكونتنت ≤4 دايماً).
    // يطابق splitIntoSubLines في render-hyperframes (golden rule: preview==render).
    if (buf.length >= maxWords) {
      flush();
    }
  }
  flush();
  // Bridge tiny gaps + cap final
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

export default function LiveCaptionsOverlay({ project, currentTime, fontFamily, captionStyle, hookStyle, noHook = false }) {
  const segments = project?.segmentData?.segments || [];
  const captions = project?.captions || [];
  const motionCodes = project?.motionCodes || [];
  const fps = project?.videoInfo?.fps || 30;

  // Pre-project all captions to output time once per captions/segments change.
  const outCaptions = useMemo(
    () => captions.map(c => projectCaption(c, segments)).filter(Boolean),
    [captions, segments]
  );

  // Compute motion windows so we can hide the caption while a motion is on
  // screen — matches the existing Remotion CaptionsLayer behavior where
  // captions yield to motions to keep the frame uncluttered.
  const motionWindows = useMemo(() => {
    const plan = computeOverlayPlan({ motionCodes, segments, fps });
    return plan.motions.map(mm => ({ start: mm.startSec, end: mm.endSec }));
  }, [motionCodes, segments, fps]);

  const insideMotion = useMemo(
    () => motionWindows.some(w => currentTime >= w.start && currentTime < w.end),
    [motionWindows, currentTime]
  );

  // م١٩: ستايل Dialogue — أسطر بأزواج (سطرين فوق بعض) تظهر معاً. يُحسب من كل
  // الكابشن مستقلاً عن نموذج السطر-الواحد. shared helper مع الرندر.
  const dialogueLines = useMemo(
    () => (captionStyle === "dialogue" ? buildDialogueLines(outCaptions, 0.4) : []),
    [outCaptions, captionStyle]
  );

  // Build the SAME sub-line list Remotion renders: hook (caption[0]) is one
  // line, every other caption is split into ≤4-word sub-lines via the same
  // sentence/comma/pause/length rules. Without this, captions with more than
  // 4 words would only show the first 4 in the live preview and the rest
  // would silently disappear.
  const subLines = useMemo(() => {
    const out = [];
    outCaptions.forEach((c, i) => {
      // النمطان الجديدان (noHook): أول كابشن يُقسَّم ككابشن عادي (≤4) بدل أسلوب الهوك.
      if (i === 0 && !noHook) { out.push({ ...c, _isHook: true }); return; }
      for (const sub of splitIntoSubLines(c, 4)) out.push({ ...sub, _isHook: false });
    });
    return out;
  }, [outCaptions, noHook]);

  // Find the active caption for the current playhead, plus its index so we
  // know whether to render hook style (first caption only) or creator.
  const activeIndex = useMemo(() => {
    return subLines.findIndex(c => currentTime >= c.outStart && currentTime < c.outEnd);
  }, [subLines, currentTime]);
  const active = activeIndex >= 0 ? subLines[activeIndex] : null;
  const isHook = !!active?._isHook;

  // ك٥: صوت (hit) مع كل كلمة في كابشن الهوك (لوك 1/2 — word-by-word). لوك 3
  // له صوته في LiveHookOverlay. الرايزر من auto-sfx.
  const hookWordIdx = (active && isHook && active.words)
    ? active.words.findIndex((w, i) => {
        const nextStart = i < active.words.length - 1 ? active.words[i + 1].outStart : w.outEnd;
        return currentTime >= w.outStart && currentTime < nextStart;
      })
    : -1;
  const hookSfxRef = useRef(-1);
  useEffect(() => {
    const onHook = active && isHook && captionStyle !== "dialogue" && hookStyle !== 3;
    if (!onHook) { hookSfxRef.current = -1; return; }
    if (hookWordIdx >= 0 && hookWordIdx !== hookSfxRef.current) {
      hookSfxRef.current = hookWordIdx;
      try { const a = new Audio(sfxUrl("hit2.mp3")); a.volume = 0.5; a.play().catch(() => {}); } catch {}
    }
  }, [active, isHook, hookWordIdx, captionStyle, hookStyle]);

  // === Style: dialogue (جملتين-جملتين) — يعرض زوج الأسطر النشط ===
  if (captionStyle === "dialogue") {
    if (insideMotion) return null;
    let activeLines = dialogueLines.filter(
      (l) => currentTime >= l.lineStart && currentTime < l.pairEnd
    );
    // ف١٤: في هوك الشاشة السوداء (لوك ٣) يملك LiveHookOverlay عرض الهوك،
    // فما نعرض كابشن الـ dialogue داخل نافذة الهوك (أول كابشن).
    if (hookStyle === 3) {
      const hookEnd = outCaptions[0]?.outEnd ?? 0;
      activeLines = activeLines.filter((l) => l.lineStart >= hookEnd - 0.05);
    }
    if (!activeLines.length) return null;
    return (
      <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 8, direction: "rtl" }}>
        {activeLines.map((l, i) => {
          // bottom: slot0=540px, slot1=420px على مسرح 1920 → cqh.
          const bottomCqh = l.slot === 0 ? 28.125 : 21.875;
          const t = expoOut((currentTime - l.lineStart) / 1.8); // ف١٣: حركة أبطأ وأطول (1.8s)
          // الدخول: right → x من -24.07cqw؛ bottom → y من +5.73cqh.
          const tx = l.enter === "right" ? -24.07 * (1 - t) : 0;
          const ty = l.enter === "bottom" ? 5.73 * (1 - t) : 0;
          return (
            <div
              key={i}
              style={{
                position: "absolute", left: "6%", width: "88%", bottom: `${bottomCqh}cqh`,
                textAlign: "center",
                fontSize: "4.583cqh", fontWeight: 900, lineHeight: 1.0,
                fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
                color: l.color || "#fff",
                textShadow: "0 0.36cqh 0 rgba(0,0,0,0.92)",
                transform: `translate(${tx.toFixed(2)}cqw, ${ty.toFixed(2)}cqh)`,
                opacity: t,
              }}
            >
              {l.text}
            </div>
          );
        })}
      </div>
    );
  }

  if (!active || insideMotion) return null;

  // === Style: wordbyword ===
  // One word at a time (whichever word is being spoken right now), centered
  // and very large. User picked this style → ignore the multi-word sub-line
  // rendering below and show only the active word.
  if (captionStyle === "wordbyword" && !isHook) {
    const wIdx = active.words.findIndex((w, i) => {
      const nextStart = i < active.words.length - 1 ? active.words[i + 1].outStart : w.outEnd;
      return currentTime >= w.outStart && currentTime < nextStart;
    });
    const w = wIdx >= 0 ? active.words[wIdx] : active.words[0];
    if (!w) return null;
    const elapsed = Math.max(0, currentTime - w.outStart);
    const t = Math.min(1, elapsed / 0.12);
    const eased = 1 - Math.pow(1 - t, 3);
    const scale = 0.85 + 0.15 * eased;
    return (
      <div
        style={{
          position: "absolute", inset: 0, pointerEvents: "none", zIndex: 7,
          display: "flex", alignItems: "flex-end", justifyContent: "center",
          paddingLeft: "6cqw", paddingRight: "6cqw",
          paddingBottom: "23.4cqh",
        }}
      >
        <span
          style={{
            fontSize: "6.5cqh",
            fontWeight: 900,
            fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
            color: "#fff",
            textShadow: "0 4px 24px rgba(0,0,0,0.85), 0 2px 8px rgba(0,0,0,0.6)",
            transform: `scale(${scale.toFixed(3)})`,
            opacity: eased,
            whiteSpace: "nowrap",
            lineHeight: 1.1,
          }}
        >
          {w.content}
        </span>
      </div>
    );
  }

  // === Style: netflix ===
  // Single line on a translucent dark pill — closest to subtitle look. The
  // sub-line splitter still groups words, but no per-word stagger / blur.
  if (captionStyle === "netflix" && !isHook) {
    return (
      <div
        style={{
          position: "absolute", inset: 0, pointerEvents: "none", zIndex: 7,
          display: "flex", alignItems: "flex-end", justifyContent: "center",
          paddingLeft: "6cqw", paddingRight: "6cqw",
          paddingBottom: "23.4cqh",
        }}
      >
        <span
          style={{
            fontSize: "3.4cqh",
            fontWeight: 700,
            fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
            color: "#fff",
            background: "rgba(0,0,0,0.65)",
            padding: "0.6cqh 1.5cqw",
            borderRadius: "0.6cqh",
            direction: "rtl",
            maxWidth: "85cqw",
            textAlign: "center",
            lineHeight: 1.2,
          }}
        >
          {active.text || active.words.map(w => w.content).join(" ")}
        </span>
      </div>
    );
  }

  // م١٢: اللوك ٣ يستبدل كابشن الهوك بـ LiveHookOverlay (شاشة سوداء مركزية)،
  // فنكتم كابشن الهوك العادي هنا حتى لا يظهر الاثنان معاً.
  if (isHook && (hookStyle === 3 || hookStyle === 4)) return null;

  // === Hook style — bigger, single-word-at-a-time, bottom 400 ===
  if (isHook) {
    // Find the hook word that's currently spoken.
    const wIdx = active.words.findIndex((w, i) => {
      const nextStart = i < active.words.length - 1 ? active.words[i + 1].outStart : w.outEnd;
      return currentTime >= w.outStart && currentTime < nextStart;
    });
    const w = wIdx >= 0 ? active.words[wIdx] : null;
    if (!w) return null;
    const elapsed = Math.max(0, currentTime - w.outStart);
    const t = Math.min(1, elapsed / 0.15);
    const eased = 1 - Math.pow(2, -10 * t);
    const translateY = (1 - eased) * 50;
    const emph = isEmphasized(w.content);
    // Sizes mirror Remotion HookWord on a 1920-tall stage:
    //   90px → 4.69% of stage height   →  4.69cqh
    //  108px → 5.63% of stage height   →  5.63cqh
    // The player container has containerType:size (VideoPlayer.jsx), so cqh
    // is a fraction of the rendered video area, matching the Remotion render.
    return (
      <div
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          zIndex: 8, // hook above creator captions
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
          paddingLeft: "6cqw", paddingRight: "6cqw",
          paddingBottom: "20.8cqh", // matches Remotion HookWord bottom: 400 on 1920
        }}
      >
        <span
          style={{
            fontSize: `${emph ? 5.63 : 4.69}cqh`,
            fontWeight: emph ? 900 : 700,
            fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
            color: emph ? "#FFD700" : "#fff",
            textShadow: "0 4px 24px rgba(0,0,0,0.85), 0 2px 8px rgba(0,0,0,0.6)",
            transform: `translateY(${translateY * 0.026}cqh)`, // 50px / 1920 ≈ 2.6%
            whiteSpace: "nowrap",
            lineHeight: 1.1,
          }}
        >
          {w.content}
        </span>
      </div>
    );
  }

  // Creator style — show ALL words of this sub-line (already capped at 4 by
  // splitIntoSubLines). Stagger over the first 0.3s + blur ramp.
  const displayWords = active.words;
  const STAGGER_TOTAL = 0.3;
  const stagger = displayWords.length > 1 ? STAGGER_TOTAL / displayWords.length : 0;

  // Creator style sizes mirror Remotion's CaptionStyles ContentCreatorCaption
  // on a 1080×1920 stage:
  //   72px  → 3.75% of stage height  → 3.75cqh
  //   86px  → 4.48% of stage height  → 4.48cqh
  //   gap 12px → 1.11% of stage width → 1.11cqw
  //   bottom: 450 → 23.4% from bottom
  //   translateY 60px → 3.13% (cqh)
  //   arc offset 12px → 0.625% (cqh)
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 7, // above motion overlay (6) so captions never sit under a motion
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        paddingLeft: "6cqw", paddingRight: "6cqw",
        paddingBottom: "23.4cqh",
      }}
    >
      <div
        style={{
          display: "flex",
          gap: "1.11cqw",
          flexWrap: "nowrap",
          justifyContent: "center",
          maxWidth: "88cqw",
          direction: "rtl",
        }}
      >
        {displayWords.map((w, i) => {
          const wordStart = active.outStart + i * stagger;
          const elapsed = Math.max(0, currentTime - wordStart);
          const t = Math.min(1, elapsed / 1.0);
          const eased = easeOutCubic(t);
          const translateY = (1 - eased) * 3.13; // cqh
          const blurT = Math.min(1, elapsed / 0.3);
          const blur = (1 - blurT) * 8;
          const arcStrength = 1 - eased;
          const arcOffset = (i * i) * 0.625 * arcStrength; // cqh
          const visible = elapsed > 0;
          const emph = isEmphasized(w.content);
          return (
            <span
              key={i}
              style={{
                fontSize: `${emph ? 4.48 : 3.75}cqh`,
                fontWeight: emph ? 900 : 700,
                fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
                color: emph ? "#FFD700" : "#fff",
                textShadow: visible ? "0 4px 24px rgba(0,0,0,0.85), 0 2px 8px rgba(0,0,0,0.6)" : "none",
                transform: `translateY(${(translateY + arcOffset).toFixed(2)}cqh)`,
                filter: `blur(${blur}px)`,
                opacity: visible ? blurT : 0,
                whiteSpace: "nowrap",
                lineHeight: 1.1,
              }}
            >
              {w.content}
            </span>
          );
        })}
      </div>
    </div>
  );
}
