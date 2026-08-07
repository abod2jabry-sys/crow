"use client";
// hookStyle 4 — "accumulating hook". The first caption's words reveal one-by-one
// in sync with speech, rising from below with a long slow tail, right-aligned on
// 2–3 lines (middle/bottom line biggest), staying until the hook ends then the
// whole block leaves at once. Emphasis words (AI-chosen, stored) = yellow +
// kashida-stretched. mix-blend-mode: difference. Shares math with the render via
// src/lib/accum-hook.js so preview == render.
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { sfxUrl } from "@/lib/sfx-library";
import { ACCUM, easeOutQuint, stretchEmph, buildHookLines } from "@/lib/accum-hook";

export default function LiveAccumHookOverlay({ project, currentTime, fontFamily }) {
  const captions = project?.captions || [];
  const hook = useMemo(() => buildHookLines(captions[0]), [captions]);
  const wrapRef = useRef(null);
  const lineRefs = useRef([]);

  const end = hook?.end ?? 0;
  const blockEnd = end + ACCUM.BLOCK_OUT;
  const inWindow = !!hook && currentTime >= hook.start && currentTime < blockEnd;

  // Auto-fit each line into the safe area (never touch the side margins).
  const fit = () => {
    const wrap = wrapRef.current; if (!wrap) return;
    const cs = getComputedStyle(wrap);
    const maxW = (wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) * 0.98;
    lineRefs.current.forEach((line) => {
      if (!line) return;
      line.style.fontSize = line.dataset.base || "";
      let fs = parseFloat(getComputedStyle(line).fontSize);
      let g = 0;
      while (line.scrollWidth > maxW && fs > 8 && g++ < 400) { fs -= 0.5; line.style.fontSize = fs + "px"; }
    });
  };
  useLayoutEffect(() => {
    fit();
    const ro = new ResizeObserver(fit);
    if (wrapRef.current) ro.observe(wrapRef.current);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit).catch(() => {});
    return () => ro.disconnect();
  }, [hook, fontFamily]);

  // per-word SFX (hit2) as each word appears
  const lastFired = useRef(-1);
  const flat = useMemo(() => (hook ? hook.lines.flatMap((l) => l.words) : []), [hook]);
  useEffect(() => {
    if (!inWindow) { lastFired.current = -1; return; }
    let idx = -1;
    for (let i = 0; i < flat.length; i++) if (currentTime >= flat[i].outStart) idx = i;
    if (idx > lastFired.current) {
      lastFired.current = idx;
      try { const a = new Audio(sfxUrl("hit.wav")); a.volume = 0.5; a.play().catch(() => {}); } catch {}
    } else if (idx < lastFired.current) {
      lastFired.current = idx;
    }
  }, [currentTime, inWindow, flat]);

  if (!inWindow) return null;

  const blockOut = currentTime > end ? Math.min(1, (currentTime - end) / ACCUM.BLOCK_OUT) : 0;

  return (
    <div
      ref={wrapRef}
      style={{
        position: "absolute", left: 0, right: 0, bottom: `${ACCUM.BOTTOM_PCT}%`,
        display: "flex", flexDirection: "column", alignItems: "flex-start",
        gap: "0.18em", padding: `0 ${ACCUM.SIDE_PAD_PCT}%`, direction: "rtl",
        zIndex: 9, pointerEvents: "none", opacity: 1 - blockOut,
        // blend on the WRAPPER (its z-index makes it a stacking context, so the
        // blend must live here to reach the video — not on the inner lines).
        mixBlendMode: "difference",
      }}
    >
      {hook.lines.map((line, li) => (
        <div
          key={li}
          ref={(el) => (lineRefs.current[li] = el)}
          data-base={`${(line.big ? ACCUM.FONT_BIG_CQH : ACCUM.FONT_SMALL_CQH) * (hook.fontScale || 1)}cqh`}
          style={{
            fontSize: `${(line.big ? ACCUM.FONT_BIG_CQH : ACCUM.FONT_SMALL_CQH) * (hook.fontScale || 1)}cqh`,
            display: "flex", flexDirection: "row", justifyContent: "flex-start",
            gap: "0.32em", direction: "rtl", maxWidth: "100%", whiteSpace: "nowrap",
          }}
        >
          {line.words.map((w, wi) => {
            const vis = currentTime >= w.outStart;
            const fp = Math.max(0, Math.min(1, (currentTime - w.outStart) / ACCUM.WORD_FADE));
            const dur = Math.max(0.9, end - w.outStart);
            const e = easeOutQuint((currentTime - w.outStart) / dur);
            const y = (1 - e) * ACCUM.RISE_CQH; // rise offset in cqh
            return (
              <span
                key={wi}
                style={{
                  display: "inline-block", fontWeight: 900, lineHeight: 1.08,
                  WebkitTextStroke: "0.5px currentColor", paintOrder: "stroke fill",
                  fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
                  color: w.emph ? "#FFD700" : "#fff",
                  letterSpacing: w.emph ? "0.02em" : "normal",
                  opacity: vis ? fp : 0,
                  transform: `translateY(${vis ? y.toFixed(2) : ACCUM.RISE_CQH}cqh)`,
                  filter: `blur(${vis ? ((1 - fp) * 8).toFixed(1) : 8}px)`,
                }}
              >
                {w.emph ? stretchEmph(w.content) : w.content}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}
