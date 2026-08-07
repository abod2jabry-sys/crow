"use client";
import { memo } from "react";

function ExportPanel({ projectId, captionStyle, captionTick, captionYPosition, captionScale, captionBlend, hlText, hlBg, hookStyle, backgroundOverlay, headlineYPosition, headlineXPosition, headlineScale, headlineStyle, fontId, logoUrl, logoPosition, rendering, setRendering, renderProgress, setRenderProgress, exportStage, setExportStage, exportedVideoUrl, setExportedVideoUrl, toast, colorSettings, effectsSettings, hasUnsavedChanges, handleSaveAndRebuild }) {

  const startRender = async (previewOnly = false) => {
    if (rendering) return; // حارس ضد النقر المزدوج — تصدير واحد فقط في كل مرة
    setRendering(true); setRenderProgress(5);
    setExportStage(previewOnly ? "جاري المعاينة..." : "جاري بدء التصدير...");
    toast.info(previewOnly ? "جاري تجهيز معاينة (كابشن + هدلاين + بي رول)..." : "جاري تجهيز الفيديو النهائي...");
    // CRITICAL: render reads JSON state from disk (final_segments, motion_codes,
    // captions). User reported "اذا سويت تعديل مثل قصيت جزء ماتنفذ في الفيديو
    // المرندر" — the previous version only flushed when hasUnsavedChanges was
    // true, but quick edits via the timeline (drag, delete-broll) bypass that
    // flag. Force-flush ALWAYS so what the user sees in preview is what the
    // render reads. The save endpoint short-circuits when nothing changed,
    // so this is cheap when there's nothing to save.
    if (handleSaveAndRebuild) {
      setExportStage("حفظ آخر التعديلات...");
      try { await handleSaveAndRebuild(); } catch {}
    }
    try {
      const res = await fetch("/api/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          step: 7,
          captionStyle,
          captionTick: captionTick || false,
          captionYPosition: captionYPosition || 0,
          captionScale: captionScale || 1,
          captionBlend: captionBlend || "",
          hlText: hlText || "#000000",
          hlBg: hlBg || "#ffffff",
          hookStyle: hookStyle || 1,
          backgroundOverlay: backgroundOverlay || null,
          headlineYPosition: headlineYPosition || 0,
          headlineXPosition: headlineXPosition || 0,
          headlineScale: headlineScale || 1,
          headlineStyle: headlineStyle || "dark",
          fontId: fontId || "ibm-plex",
          logoUrl: logoUrl || null,
          logoPosition: logoPosition || "top-right",
          skipMotion: previewOnly,
          colorSettings: colorSettings || null,
          effectsSettings: effectsSettings || null,
        })
      });
      if (!res.ok) throw new Error("render_start_failed");
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setRenderProgress(10); setExportStage("جاري الرندر...");
    } catch (e) {
      // رسالة ودّية بلا تفاصيل تقنية (تُسجَّل التفاصيل في كونسول المطوّر فقط).
      console.error("[export] start failed:", e);
      toast.error("تعذّر بدء التصدير. حاول مرة ثانية بعد لحظات.");
      setRendering(false);
    }
  };

  return (
    <div className="panel export-panel" style={{ flexShrink: 0 }}>
      <div className="panel-body">
        {!rendering ? (
          <div className="export-actions" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {exportedVideoUrl ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", width: "100%" }}>
                <video src={exportedVideoUrl}
                  style={{ width: "100%", maxHeight: "200px", borderRadius: "8px", border: "1px solid var(--accent)", objectFit: "contain", background: "#000" }}
                  controls playsInline />
                <div style={{ display: "flex", gap: "8px" }}>
                  <a href={exportedVideoUrl} download="SmartEditor_Final.mp4" className="btn btn-primary btn-sm" style={{ flex: 2, background: "linear-gradient(135deg, #2ecc71, #27ae60)", border: "none", textAlign: "center", fontSize: "12px" }}>
                    ⬇️ تحميل
                  </a>
                  {/* 🔄 used to only clear the preview — user reported "اذا
                      جيت بدي اساوي اعادة رندر للفديو مابقدر". Now it kicks
                      off a brand-new render and the rendering progress UI
                      replaces this row automatically. */}
                  <button
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1, fontSize: "11px", background: "var(--accent)", color: "#000" }}
                    onClick={() => startRender(false)}
                    title="ابني MP4 جديد بكل التعديلات الحالية"
                  >🎬 إعادة الرندر</button>
                  <button
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: "11px" }}
                    onClick={() => setExportedVideoUrl(null)}
                    title="إخفاء المعاينة القديمة"
                  >✕</button>
                </div>
              </div>
            ) : (
              <button className="btn btn-primary export-btn-compact" onClick={() => startRender(false)}>
                🎬 تصدير الفيديو النهائي
              </button>
            )}
          </div>
        ) : (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "8px" }}>
              <span style={{ fontSize: "var(--font-sm)", fontWeight: 600 }}>{exportStage || "جاري التركيب..."}</span>
              <span style={{ fontSize: "var(--font-sm)", color: "var(--accent)" }}>{Math.round(renderProgress)}%</span>
            </div>
            <div className="progress-bar"><div className="progress-bar-fill" style={{ width: `${renderProgress}%` }} /></div>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(ExportPanel);
