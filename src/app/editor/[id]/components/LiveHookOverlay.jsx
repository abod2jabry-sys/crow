"use client";
import { sfxUrl } from "@/lib/sfx-library";
// م١٢ — اللوك ٣: شاشة سوداء شفافة 45% فوق الفيديو، يظهر فوقها كابشن الهوك
// (أول كابشن) كلمة-بكلمة في منتصف الشاشة، أكبر شوي، مع خلفية round للكلمة.
// بحد أقصى 7 كلمات؛ بعدها تختفي الشاشة والكابشن ويكمل الفيديو عادي. بدون هدلاين.

import { useEffect, useMemo, useRef } from "react";
import { hookWordCount } from "@/lib/caption-layer";

const FADE = 0.25; // ثانية fade للشاشة السوداء

export default function LiveHookOverlay({ project, currentTime, fontFamily }) {
  const captions = project?.captions || [];

  // أول كابشن (الهوك) → أول 7 كلمات بتوقيت الإخراج.
  const hook = useMemo(() => {
    const cap = captions[0];
    if (!cap || cap.startTime == null) return null;
    const words = (cap.words || [])
      .slice(0, hookWordCount(cap.words))
      .map((w) => ({
        content: w.text || w.content,
        outStart: w.globalStart ?? w.startTime ?? cap.startTime,
        outEnd: w.globalEnd ?? w.endTime ?? cap.endTime,
      }))
      .filter((w) => w.content);
    if (!words.length) return null;
    const start = words[0].outStart;
    const end = words[words.length - 1].outEnd;
    return { words, start, end };
  }, [captions]);

  const inWindow = !!hook && currentTime >= hook.start && currentTime < hook.end + FADE;

  // الكلمة المنطوقة حالياً (تختفي السابقة مع كل كلمة).
  const wIdx = hook ? hook.words.findIndex((w, i) => {
    const nextStart = i < hook.words.length - 1 ? hook.words[i + 1].outStart : w.outEnd;
    return currentTime >= w.outStart && currentTime < nextStart;
  }) : -1;

  // ك٥: صوت (hit) مع كل كلمة جديدة. الرايزر يأتي من auto-sfx (لكل الهوكات)
  // فلا نكرّره هنا حتى لا يتضاعف.
  const sfx = useRef({ lastWord: -1 });
  useEffect(() => {
    if (!hook || !inWindow) { sfx.current.lastWord = -1; return; }
    if (wIdx >= 0 && wIdx !== sfx.current.lastWord) {
      sfx.current.lastWord = wIdx;
      try { const a = new Audio(sfxUrl("hit.wav")); a.volume = 0.5; a.play().catch(() => {}); } catch {}
    }
  }, [hook, inWindow, wIdx]);

  if (!hook || !inWindow) return null;

  // آخر كلمة تبقى ظاهرة خلال ذيل الـfade (currentTime >= hook.end) فتنتهي الكلمات
  // مع نهاية الشاشة/الهوك بدل أن تختفي قبلها بـ FADE ثانية.
  const w = wIdx >= 0 ? hook.words[wIdx] : (currentTime >= hook.end ? hook.words[hook.words.length - 1] : hook.words[0]);

  // ف١٢: شفافية الشاشة السوداء 60% (ذروة 0.60)، fade-in ثم fade-out.
  const fadeIn = Math.min(1, Math.max(0, currentTime - hook.start) / FADE);
  const fadeOut = Math.min(1, Math.max(0, hook.end + FADE - currentTime) / FADE);
  const screenOpacity = 0.60 * Math.max(0, Math.min(fadeIn, fadeOut));

  // حركة دخول الكلمة (تكبير + ظهور سريع).
  let wordEl = null;
  if (w) {
    const elapsed = Math.max(0, currentTime - w.outStart);
    const t = Math.min(1, elapsed / 0.14);
    const eased = 1 - Math.pow(1 - t, 3);
    const scale = 0.8 + 0.2 * eased;
    wordEl = (
      <span
        style={{
          display: "inline-block",
          fontSize: "7cqh", // أكبر شوي من الهوك العادي
          fontWeight: 900,
          fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
          color: "#fff",
          // ف١١: بدون هايلايت/خلفية — نص فقط مع ظل.
          textShadow: "0 4px 24px rgba(0,0,0,0.9), 0 2px 8px rgba(0,0,0,0.7)",
          transform: `scale(${scale.toFixed(3)})`,
          opacity: eased,
          whiteSpace: "nowrap",
          lineHeight: 1.1,
        }}
      >
        {w.content}
      </span>
    );
  }

  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 9 }}>
      {/* الشاشة السوداء 45% */}
      <div style={{ position: "absolute", inset: 0, background: "#000", opacity: screenOpacity }} />
      {/* الكلمة في منتصف الشاشة */}
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", direction: "rtl", paddingLeft: "6cqw", paddingRight: "6cqw" }}>
        {wordEl}
      </div>
    </div>
  );
}
