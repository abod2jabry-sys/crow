"use client";
// معاينة الموشن العلوي المتواصل — نمط «سبلت موشن».
//
// iframe واحد يغطي النصف العلوي طوال الفيديو، مصدره hyperframes/topmotion.html
// (يبنيه src/lib/topmotion.js — نفس الملف الذي يحمّله الرندر، معاينة == رندر).
// القيادة بنفس بروتوكول الموشن: postMessage { type: "seek", time } بوقت الإخراج
// مباشرة (المدى 0 → النهاية فلا إزاحة). لو الملف لم يتولّد بعد (فشل step 5 مثلاً)
// نولّده تلقائياً مرة واحدة ونعرض placeholder حتى يجهز.

import { useEffect, useRef } from "react";
import { SPLIT_TOP_PCT, SPLIT_TOP_SHIFT_PCT } from "@/lib/broll-layer";

export default function LiveTopMotionOverlay({ project, projectId, currentTime }) {
  const iframeRef = useRef(null);
  const requestedRef = useRef(false);
  const compW = project?.videoInfo?.width || 1080;
  const compH = project?.videoInfo?.height || 1920;
  const tm = project?.topMotion;
  const ready = !!tm?.htmlPath && !tm?.error;

  // توليد تلقائي لو مفقود/فاشل — مرة واحدة بالجلسة، ثم hf:project-changed
  // يجعل صفحة المحرر تعيد جلب المشروع فيركب الـiframe.
  useEffect(() => {
    if (!projectId || ready || requestedRef.current) return;
    if (project?.mode !== "split-motion") return;
    requestedRef.current = true;
    fetch("/api/project/generate-topmotion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    })
      .then((r) => r.json())
      .then((j) => {
        if (j?.error) {
          console.warn("[topmotion] auto-gen failed", j.error);
          requestedRef.current = false;
        } else {
          window.dispatchEvent(new CustomEvent("hf:project-changed"));
        }
      })
      .catch((e) => {
        console.warn("[topmotion] auto-gen network error", e);
        requestedRef.current = false;
      });
  }, [projectId, ready, project?.mode]);

  // دفع الـ playhead — وقت الإخراج مباشرة (الموشن يغطي 0 → النهاية).
  const ctRef = useRef(currentTime);
  useEffect(() => { ctRef.current = currentTime; }, [currentTime]);
  useEffect(() => {
    const onMsg = (e) => {
      const d = e.data;
      if (!d || typeof d !== "object" || d.type !== "hf-ready") return;
      if (iframeRef.current?.contentWindow !== e.source) return;
      iframeRef.current.contentWindow.postMessage({ type: "seek", time: Math.max(0, ctRef.current) }, "*");
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: Math.max(0, currentTime) }, "*");
  }, [currentTime]);

  if (project?.mode !== "split-motion") return null;

  return (
    <div
      style={{
        position: "absolute", inset: 0, pointerEvents: "none", zIndex: 5,
        display: "flex", alignItems: "center", justifyContent: "center",
      }}
    >
      <div style={{ position: "relative", height: "100%", aspectRatio: `${compW} / ${compH}`, maxWidth: "100%" }}>
        <div style={{ position: "absolute", top: `-${SPLIT_TOP_SHIFT_PCT}%`, left: 0, right: 0, height: `${SPLIT_TOP_PCT}%`, overflow: "hidden" }}>
          {ready ? (
            <iframe
              ref={iframeRef}
              src={`/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(tm.htmlPath)}&v=${tm.generatedAt || 0}`}
              title="topmotion"
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: "none", background: "transparent", pointerEvents: "none" }}
              sandbox="allow-scripts allow-same-origin"
            />
          ) : (
            <div style={{
              position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center",
              background: "rgba(15,17,23,0.85)", borderBottom: "1px dashed rgba(226,232,240,0.25)",
            }}>
              <div style={{
                color: "#e2e8f0", background: "rgba(0,0,0,0.55)", padding: "8px 16px", borderRadius: 999,
                fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 8,
                fontFamily: "'IBM Plex Sans Arabic', Arial, sans-serif",
              }}>
                <span style={{
                  width: 10, height: 10, borderRadius: "50%",
                  border: "2px solid rgba(226,232,240,0.3)", borderTopColor: "#e2e8f0",
                  animation: "tm-spin 0.8s linear infinite",
                }} />
                جاري تصميم الموشن العلوي…
              </div>
              <style>{`@keyframes tm-spin { to { transform: rotate(360deg); } }`}</style>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
