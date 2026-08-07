"use client";
// م١٦ — Critical Moment overlay.
// A black screen (opacity 0.85) with the spoken warning revealed word-by-word
// in big type (180px / 9.375cqh), one word at a time, plus a hit2 hit per word.
// Triggered by motions flagged `critical` (selector pattern critical_moment).
// The words + their timing come from the CAPTION word timestamps that fall
// inside the motion's window — so the big words stay in sync with the speaker.
//
// Mirrors LiveHookOverlay's mechanics (black screen + central word-by-word),
// with the Critical Moment params from the skill (docs/03-captions.md): black
// 0.85, 180px word, single visible word, hit2 per word, fade-in 0.25 / out 0.20.
//
// Render parity: render-hyperframes emits the same black div + word spans +
// hit2 audio with matching tweens, so preview == render.

import { useEffect, useMemo, useRef } from "react";
import { computeOverlayPlan } from "@/lib/overlay-timing";
import { sfxUrl } from "@/lib/sfx-library";

const MAX_WORDS = 7;
const MIN_WORDS = 3;
const FADE_IN = 0.25;
const FADE_OUT = 0.20;
const SCREEN_OPACITY = 0.85;

export default function LiveCriticalMomentOverlay({ project, currentTime, fontFamily }) {
  const captions = project?.captions || [];
  const segments = project?.segmentData?.segments || [];
  const fps = project?.videoInfo?.fps || 30;
  const motionCodes = project?.motionCodes || [];

  // Critical motions + the caption words that fall inside each one's window.
  const moments = useMemo(() => {
    const plan = computeOverlayPlan({ motionCodes, segments, fps });
    const allWords = [];
    for (const cap of captions) {
      for (const w of cap.words || []) {
        const outStart = w.globalStart ?? w.startTime ?? cap.startTime;
        const outEnd = w.globalEnd ?? w.endTime ?? cap.endTime;
        if (outStart == null) continue;
        allWords.push({ content: w.text || w.content, outStart, outEnd });
      }
    }
    allWords.sort((a, b) => a.outStart - b.outStart);

    return plan.motions
      .filter((e) => e.m?.critical)
      .map((e) => {
        const words = allWords
          .filter((w) => w.content && w.outStart >= e.startSec - 0.05 && w.outStart < e.endSec)
          .slice(0, MAX_WORDS);
        if (words.length < 1) return null;
        return { words, start: words[0].outStart, end: words[words.length - 1].outEnd };
      })
      .filter(Boolean);
  }, [motionCodes, segments, fps, captions]);

  // The active moment + current word for this frame.
  const active = moments.find((m) => currentTime >= m.start - FADE_IN && currentTime < m.end + FADE_OUT) || null;
  const wIdx = active
    ? active.words.findIndex((w, i) => {
        const nextStart = i < active.words.length - 1 ? active.words[i + 1].outStart : w.outEnd;
        return currentTime >= w.outStart && currentTime < nextStart;
      })
    : -1;

  // hit2 with each new word (preview only; render adds its own audio tracks).
  const sfx = useRef({ lastKey: "" });
  useEffect(() => {
    if (!active) { sfx.current.lastKey = ""; return; }
    const key = `${active.start.toFixed(2)}#${wIdx}`;
    if (wIdx >= 0 && key !== sfx.current.lastKey) {
      sfx.current.lastKey = key;
      try { const a = new Audio(sfxUrl("hit.wav")); a.volume = 0.5; a.play().catch(() => {}); } catch {}
    }
  }, [active, wIdx]);

  if (!active) return null;

  const w = wIdx >= 0 ? active.words[wIdx] : (currentTime < active.start ? active.words[0] : null);

  // Black screen fade-in (0.25) / fade-out (0.20).
  const fadeIn = Math.min(1, Math.max(0, currentTime - active.start) / FADE_IN);
  const fadeOut = Math.min(1, Math.max(0, active.end + FADE_OUT - currentTime) / FADE_OUT);
  const screenOpacity = SCREEN_OPACITY * Math.max(0, Math.min(fadeIn, fadeOut));

  // Word entrance: translateY 25→0 + blur 3px→0 + opacity 0→1 over ~0.18s,
  // cubic-bezier(0.215,0.61,0.355,1) (easeOutCubic-ish).
  let wordEl = null;
  if (w) {
    const elapsed = Math.max(0, currentTime - w.outStart);
    const t = Math.min(1, elapsed / 0.18);
    const eased = 1 - Math.pow(1 - t, 3);
    const ty = 25 * (1 - eased);
    const blur = 3 * (1 - eased);
    wordEl = (
      <span
        style={{
          display: "inline-block",
          fontSize: "6.25cqh", // 120px on a 1920px stage (صُغّر بطلب المستخدم)
          fontWeight: 900,
          fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
          color: "#fff",
          textShadow: "0 6px 30px rgba(0,0,0,0.95), 0 2px 10px rgba(0,0,0,0.8)",
          transform: `translateY(${ty.toFixed(1)}px)`,
          filter: blur > 0.02 ? `blur(${blur.toFixed(2)}px)` : "none",
          opacity: eased,
          whiteSpace: "nowrap",
          lineHeight: 1.05,
        }}
      >
        {w.content}
      </span>
    );
  }

  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 10 }}>
      {/* Black screen 0.85 */}
      <div style={{ position: "absolute", inset: 0, background: "#000", opacity: screenOpacity }} />
      {/* Word at ~42% from top (skill: top 800px / 1920). */}
      <div style={{ position: "absolute", top: "41.7%", left: 0, right: 0, display: "flex", alignItems: "center", justifyContent: "center", direction: "rtl" }}>
        {wordEl}
      </div>
    </div>
  );
}
