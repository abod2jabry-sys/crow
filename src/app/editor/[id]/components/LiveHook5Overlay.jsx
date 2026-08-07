"use client";
// hookStyle 5 — "الشخص المعزول فوق B-roll". خلال نافذة الهوك (أول جملة) يُعرض
// فيديو hook5.mp4 (الشخص مقصوص فوق لقطة B-roll، مبنيّ مسبقاً في
// generate-hook-cutout) فوق الفيديو الأصلي، والجملة تظهر كلمة-بكلمة كبيرة في
// أعلى الإطار فوق الشخص. بعد انتهاء الهوك يختفي كل شي ويكمل الفيديو طبيعي.
//
// يشارك منطق الكلمات/التوقيت مع الرندر عبر buildHookLines (accum-hook) فتبقى
// المعاينة == الرندر. الفيديو نفسه ملف واحد يستهلكه الطرفان.
import { useEffect, useMemo, useRef } from "react";
import { buildHookLines, mergeFirstSentence } from "@/lib/accum-hook";

export default function LiveHook5Overlay({ project, projectId, currentTime, isPlaying, fontFamily }) {
  const captions = project?.captions || [];
  const h5 = project?.hook5 || null;
  const hook = useMemo(() => buildHookLines(mergeFirstSentence(captions)), [captions]);
  const vref = useRef(null);

  // نافذة الهوك: من 0 حتى مدة الفيديو المبنيّ (أو نهاية الجملة).
  const dur = Number(h5?.durationSec) || hook?.end || 0;
  const inWindow = !!h5 && !!hook && currentTime >= 0 && currentTime < dur;

  // زامن فيديو الهوك مع زمن المعاينة (الهوك يبدأ من output 0، فالزمن متطابق).
  useEffect(() => {
    const v = vref.current;
    if (!v || !inWindow) return;
    if (Math.abs(v.currentTime - currentTime) > 0.12) {
      try { v.currentTime = currentTime; } catch {}
    }
    if (isPlaying && v.paused) v.play().catch(() => {});
    if (!isPlaying && !v.paused) v.pause();
  }, [currentTime, isPlaying, inWindow]);

  if (!inWindow) return null;

  const src = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(h5.video)}&v=${h5.builtAt || 0}`;
  const fontScale = hook.fontScale || 1;

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 6, pointerEvents: "none", overflow: "hidden" }}>
      {/* فيديو الهوك (الشخص فوق B-roll) — يغطّي الإطار */}
      <video
        ref={vref}
        src={src}
        muted
        playsInline
        preload="auto"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
      />
      {/* النص كلمة-بكلمة: كلمة واحدة كبيرة فوق الشخص، تتبدّل مع الكلام
          (تظهر الجديدة وتختفي اللي قبلها — مثل الكابشن كلمة-بكلمة). */}
      {(() => {
        const words = hook.lines.flatMap((l) => l.words);
        let idx = -1;
        for (let i = 0; i < words.length; i++) if (currentTime >= words[i].outStart) idx = i;
        if (idx < 0) return null;
        const w = words[idx];
        const fp = Math.max(0, Math.min(1, (currentTime - w.outStart) / 0.14));
        return (
          <div style={{
            position: "absolute", top: "32%", left: 0, right: 0,
            display: "flex", justifyContent: "center", padding: "0 6%", direction: "rtl",
          }}>
            <span style={{
              display: "inline-block", fontWeight: 900, whiteSpace: "nowrap",
              fontSize: `${9 * fontScale}cqh`, lineHeight: 1.1,
              fontFamily: fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif",
              color: w.emph ? "#FFD23F" : "#fff",
              WebkitTextStroke: "1.5px rgba(0,0,0,0.6)", paintOrder: "stroke fill",
              textShadow: "0 3px 16px rgba(0,0,0,0.65)",
              opacity: fp,
              transform: `scale(${0.8 + 0.2 * fp})`,
            }}>
              {w.content}
            </span>
          </div>
        );
      })()}
    </div>
  );
}
