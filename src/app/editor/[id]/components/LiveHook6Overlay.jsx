"use client";
// hookStyle 6 — "تتبّع وجه + كابشن مضيء". خلال نافذة الهوك يُعرض فيديو hook6.mp4
// (لقطة المتحدث متتبَّعة الوجه، مبنيّ مسبقاً في generate-hook-track) فوق الفيديو.
//
// الكابشن سطرين المضيء + الهايلايت لا يُرسمان هنا — هما جزء من الطبقة الموحّدة
// (caption-layer) فيُعرضان في المعاينة عبر iframe الكابشن (HyperFrames) بنفس
// HTML الرندر تماماً. هذا المكوّن مسؤول فقط عن لقطة الوجه المتتبَّعة (ملف واحد).
import { useEffect, useRef } from "react";

export default function LiveHook6Overlay({ project, projectId, currentTime, isPlaying }) {
  const h6 = project?.hook6 || null;
  const vref = useRef(null);

  const dur = Number(h6?.durationSec) || 0;
  const inWindow = !!h6 && currentTime >= 0 && currentTime < dur;

  // زامن فيديو الهوك مع زمن المعاينة (الهوك يبدأ من output 0 فالزمن متطابق).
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

  const src = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(h6.video)}&v=${h6.builtAt || 0}`;

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 6, pointerEvents: "none", overflow: "hidden" }}>
      <video
        ref={vref}
        src={src}
        muted
        playsInline
        preload="auto"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
      />
    </div>
  );
}
