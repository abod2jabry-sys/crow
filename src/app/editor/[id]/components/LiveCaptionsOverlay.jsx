"use client";
import { sfxUrl } from "@/lib/sfx-library";
// بند ١: طبقة الكابشن الموحّدة — هذا المكوّن لم يعد يرسم الكابشن بنفسه.
// يستضيف iframe يعرض /api/project/caption-layer — **نفس الـ HTML** الذي يدمجه
// الرندر في master عبر data-composition-src (يُبنى من نفس buildCaptionParts
// + نفس ملفات القرص). فما تراه في المعاينة هو حرفياً ما يخرج في الرندر:
// نفس التقسيم، نفس النوافذ، نفس الأحجام بالـ cqh، نفس الحركة.
//
// الباقي هنا شيئان فقط:
//   1. قيادة الـ iframe بالزمن (seek/play/pause postMessage — نمط broll-layer).
//   2. صوت (hit) مع كل كلمة هوك (لوك 1/2) — يُطلق من مشغّل المعاينة (قرار
//      الخطة: مصدر التوقيت واحد، والصوت بالرندر <audio> في master بنفس الأوقات).

import { useEffect, useMemo, useRef } from "react";

export default function LiveCaptionsOverlay({ project, projectId, currentTime, isPlaying, fontId, captionStyle, hookStyle, noHook = false }) {
  const captions = project?.captions || [];

  // ───── صوت hit مع كل كلمة هوك (لوك 1/2) — منطق المعاينة السابق نفسه ─────
  const hookWords = useMemo(() => {
    if (noHook || captionStyle === "dialogue" || hookStyle === 3) return [];
    const cap = captions[0];
    if (!cap || cap.startTime == null) return [];
    return (cap.words || []).map((w) => ({
      outStart: w.globalStart ?? w.startTime ?? cap.startTime,
      outEnd: w.globalEnd ?? w.endTime ?? cap.endTime,
    }));
  }, [captions, noHook, captionStyle, hookStyle]);

  const hookWordIdx = useMemo(() => {
    if (!hookWords.length) return -1;
    return hookWords.findIndex((w, i) => {
      const nextStart = i < hookWords.length - 1 ? hookWords[i + 1].outStart : w.outEnd;
      return currentTime >= w.outStart && currentTime < nextStart;
    });
  }, [hookWords, currentTime]);

  const hookSfxRef = useRef(-1);
  useEffect(() => {
    if (!hookWords.length) { hookSfxRef.current = -1; return; }
    if (hookWordIdx >= 0 && hookWordIdx !== hookSfxRef.current) {
      hookSfxRef.current = hookWordIdx;
      try { const a = new Audio(sfxUrl("hit2.mp3")); a.volume = 0.5; a.play().catch(() => {}); } catch {}
    }
  }, [hookWords, hookWordIdx]);

  // ───── كسر كاش الـ iframe عند تغيّر البيانات/الستايل الفعلي فقط ─────
  const layerVersion = useMemo(() => {
    const motionSig = (project?.motionCodes || [])
      .map((m) => `${m.type}|${m.segmentIndex}|${m.customStartTime ?? ""}|${m.customDuration ?? ""}`)
      .join(",");
    const capSig = captions.map((c) => `${c.startTime}|${c.endTime}|${(c.words || []).length}`).join(",");
    const segSig = (project?.segmentData?.segments || []).map((s) => `${s.outputStart}|${s.outputEnd}`).join(",");
    const hookSig = `${project?.hookEnabled ?? ""}|${(project?.headlines || [])[0] || ""}`;
    const sig = `${capSig}#${motionSig}#${segSig}#${hookSig}`;
    let h = 0;
    for (let i = 0; i < sig.length; i++) h = ((h << 5) - h + sig.charCodeAt(i)) | 0;
    return Math.abs(h);
  }, [captions, project?.motionCodes, project?.segmentData, project?.hookEnabled, project?.headlines]);

  // ───── قيادة الـ iframe (نمط LiveBrollOverlay) ─────
  const iframeRef = useRef(null);
  const ctRef = useRef(currentTime);
  ctRef.current = currentTime;
  const playingRef = useRef(!!isPlaying);
  playingRef.current = !!isPlaying;

  useEffect(() => {
    const onMsg = (e) => {
      if (e.data?.type !== "hf-ready" || e.data?.layer !== "captions") return;
      if (iframeRef.current?.contentWindow !== e.source) return;
      e.source.postMessage({ type: playingRef.current ? "play" : "seek", time: ctRef.current }, "*");
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: currentTime }, "*");
  }, [currentTime]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: isPlaying ? "play" : "pause", time: ctRef.current }, "*"
    );
  }, [isPlaying]);

  if (!projectId || !captions.length) return null;

  const src = `/api/project/caption-layer?id=${projectId}`
    + `&style=${encodeURIComponent(captionStyle || "creator")}`
    + `&hook=${hookStyle || 1}`
    + `&fontId=${encodeURIComponent(fontId || "")}`
    + `&v=${layerVersion}`;

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title="caption-layer"
      style={{
        position: "absolute", inset: 0,
        width: "100%", height: "100%",
        border: "none", background: "transparent",
        zIndex: 7, pointerEvents: "none",
      }}
      sandbox="allow-scripts allow-same-origin"
    />
  );
}
