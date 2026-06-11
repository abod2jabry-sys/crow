"use client";
// Live headline overlay — mirrors the Remotion Headline{Dark,Light,Yellow}
// components so the editor preview shows the headline at output time 0–6s
// just like the rendered video does. Uses cqh/cqw container units for size
// parity with the 1080×1920 export stage.

import { useMemo } from "react";

// Total duration the headline stays on screen — matches HeadlineDark/Light
// (totalDuration = 6 * fps). After this window it fades out and disappears.
const TOTAL_SEC = 6;
const FADE_IN_SEC = 0.17;   // 5 frames @ 30fps
const FADE_OUT_SEC = 0.5;

export default function LiveHeadlineOverlay({ project, currentTime, fontFamily, headlineStyle, headlineYPosition, headlineXPosition, headlineScale, hookStyle }) {
  const headlines = project?.headlines || [];

  // Match VideoComposition.jsx: only the FIRST headline is displayed
  // (`headlines[0]`). The other entries are AI-suggested alternates the
  // user can switch between — never shown all at once.
  // Wrap rule:
  //   1. If the AI inserted explicit `\n` breaks → respect them as authoritative
  //      (and still cap each resulting line at 4 words so long lines re-wrap).
  //   2. Otherwise: ≤4 words → one line; >4 → balanced 2-line split (yellow-style
  //      midpoint); >8 → stack lines of ≤4.
  const lines = useMemo(() => {
    const text = Array.isArray(headlines) && headlines.length > 0 ? headlines[0] : null;
    if (!text) return [];
    const wrapWithinMax = (line) => {
      const ws = line.split(/\s+/).filter(Boolean);
      if (ws.length <= 4) return [ws.join(" ")];
      return ws.reduce((acc, w) => {
        const last = acc[acc.length - 1];
        if (last && last.split(" ").length < 4) acc[acc.length - 1] = last + " " + w;
        else acc.push(w);
        return acc;
      }, []);
    };
    // Explicit AI line breaks win — most headlines come as "سطر١\nسطر٢"
    if (/\r?\n/.test(text)) {
      return text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).flatMap(wrapWithinMax);
    }
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    if (words.length <= 4) return [words.join(" ")];
    if (words.length <= 8) {
      const mid = Math.ceil(words.length / 2);
      return [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
    }
    return wrapWithinMax(text);
  }, [headlines, headlineStyle]);

  if (lines.length === 0) return null;
  if (currentTime < 0 || currentTime >= TOTAL_SEC) return null;

  let opacity = 1;
  if (currentTime < FADE_IN_SEC) opacity = currentTime / FADE_IN_SEC;
  if (currentTime > TOTAL_SEC - FADE_OUT_SEC) {
    opacity = Math.max(0, (TOTAL_SEC - currentTime) / FADE_OUT_SEC);
  }

  // Style families — match the Remotion Headline{Dark,Light,Yellow} look.
  // The TikTok style ID changed from "light" → "white" in the picker but the
  // overlay still checked "light", so selecting TikTok silently fell through
  // to the dark renderer. Accept both spellings for backwards compat.
  const style = headlineStyle || "dark";
  const isLight = style === "white" || style === "light";
  const isYellow = style === "yellow";

  // User transform: free X position + scale on top of the existing
  // headlineYPosition control. Lets the user drag the headline anywhere on
  // the frame and resize it. We compose this into the wrapper transform so
  // the per-style positioning is preserved.
  const xPct = (headlineXPosition || 0);
  const sc = (headlineScale && headlineScale > 0) ? headlineScale : 1;
  const userTransform = (xPct === 0 && sc === 1)
    ? null
    : `translateX(${xPct.toFixed(2)}cqw) scale(${sc.toFixed(3)})`;

  // Yellow has a totally different layout (bottom-right, slide-in stagger,
  // 60px on yellow bg). Branch to its own renderer.
  if (isYellow) {
    // Yellow flushes to the RIGHT (Arabic RTL natural reading start).
    // Force LTR direction on the wrapper so flex-end is right regardless of
    // the editor's inherited dir=rtl, then mirror Remotion's positioning.
    // Bigger size per user feedback: 80px on 1920 = 4.17cqh (was 60px).
    return (
      <div
        style={{
          position: "absolute",
          left: 0, right: 0,
          bottom: "35.4cqh", // 680/1920 ≈ 35.42%
          pointerEvents: "none",
          zIndex: 9,
          direction: "ltr",
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-end", // right edge with direction:ltr
          paddingRight: "5.55cqw", // 60/1080
          gap: "0.6cqh",
          opacity,
          transform: userTransform || undefined,
          transformOrigin: "right center",
        }}
      >
        {lines.map((line, li) => {
          const delay = li * 0.15;
          const progress = Math.min(1, Math.max(0, (currentTime - delay) / 0.67));
          const eased = 1 - Math.pow(1 - progress, 3);
          // Slide IN from the right (positive X then settle at 0). Remotion
          // had translateX -120 because its layout was already right-anchored;
          // we mirror the right-anchored slide-in with positive offset.
          const tx = (1 - eased) * 11.11;
          return (
            <div
              key={li}
              style={{
                transform: `translateX(${tx.toFixed(2)}cqw)`,
                opacity: eased,
              }}
            >
              <span
                style={{
                  display: "inline-block",
                  fontSize: "4.17cqh", // 80/1920 — bigger per user feedback
                  fontWeight: 900,
                  fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
                  color: "#000",
                  background: "#FFE500",
                  padding: "0.42cqh 2.4cqw",
                  borderRadius: "0.31cqh",
                  whiteSpace: "nowrap",
                  lineHeight: 1.1,
                  // Render the Arabic text RTL inside this LTR wrapper so the
                  // characters of the line read in the correct order.
                  direction: "rtl",
                  unicodeBidi: "embed",
                }}
              >
                {line}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  // Y position: HeadlineDark/Light use top: 220 on 1920 stage = 11.46%.
  // headlineYPosition shifts it; keep the same px→cqh ratio.
  // ف١٠: لوك الهوك ٢ يضع العنوان عند تقاطع الفيديوهين (منتصف الشاشة ~44%).
  const baseTopPct = hookStyle === 2
    ? 44 + ((headlineYPosition || 0) / 1920) * 100
    : 11.46 + ((headlineYPosition || 0) / 1920) * 100;

  // Light: white bg + black text, padding 4px 18px → 0.21cqh / 1.67cqw
  // Dark:  white text + dark backdrop strip (45% height behind text bottom)
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 9,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        paddingTop: `${baseTopPct.toFixed(2)}cqh`,
        opacity,
        gap: "0.21cqh", // 4px / 1920
        transform: userTransform || undefined,
        transformOrigin: "center top",
      }}
    >
      {lines.map((line, li) => (
        <div key={li} style={{ display: "inline-block", margin: "0.21cqh 0", position: "relative" }}>
          {/* Dark style: half-height dark backdrop behind the text bottom half */}
          {!isLight && (
            <div
              style={{
                position: "absolute",
                bottom: 0, left: 0, right: 0,
                height: "45%",
                background: "rgba(50,50,50,0.85)",
                zIndex: 0,
              }}
            />
          )}
          <span
            style={{
              position: "relative",
              zIndex: 1,
              // TikTok-style white headline reads better with thicker pill +
              // bolder weight than the literal Remotion padding (4px 18px on
              // 1920 stage looks squished at preview scale and doesn't match
              // how the rendered video reads on phones).
              fontSize: isLight ? "4.17cqh" : "3.54cqh", // light bumped to 80/1920
              fontWeight: isLight ? 900 : 700,
              fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
              color: isLight ? "#000" : "#fff",
              background: isLight ? "#fff" : "transparent",
              padding: isLight ? "0.78cqh 2.4cqw" : "0", // 15/1920 vert, 26/1080 horiz — proper pill
              borderRadius: isLight ? "1cqh" : 0,
              whiteSpace: "nowrap",
              lineHeight: 1.1,
              boxShadow: isLight ? "0 0.42cqh 1cqh rgba(0,0,0,0.25)" : "none",
            }}
          >
            {line}
          </span>
        </div>
      ))}
    </div>
  );
}
