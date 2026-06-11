"use client";
import { useState, useEffect, useRef } from "react";

// "لقطاتي الخاصة" — user uploads their own clips (≤ 10 files, ≤ 8s each).
// After uploading, they hit "دع الـ AI يضعها" which analyses each clip with
// Vision AI and places it on the timeline at the best-matching caption.
export default function UserBrollsPanel({ projectId, toast, refreshProject }) {
  const [clips, setClips] = useState([]);
  const [max, setMax] = useState(10);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef(null);

  const MAX_CLIP_SEC = 8.0;

  const reload = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/project/upload-user-broll?projectId=${projectId}`);
      const data = await res.json();
      setClips(data.userBrolls || []);
      setMax(data.max ?? 10);
    } catch (e) {
      console.error(e);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (expanded) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, projectId]);

  // Client-side duration check using <video> metadata — avoids sending 60MB to
  // the server just to get rejected.
  const getClipDuration = (file) => new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.src = url;
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(v.duration);
    };
    v.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
  });

  // Shared upload loop used by both the file picker and drag-and-drop.
  const uploadFiles = async (rawFiles) => {
    const files = Array.from(rawFiles || []).filter(f =>
      f.type?.startsWith("video/") || /\.(mp4|mov|webm|mkv|m4v)$/i.test(f.name || "")
    );
    if (files.length === 0) {
      toast.error("ما في ملفات فيديو في اللي سحبته");
      return;
    }

    const remainingSlots = max - clips.length;
    if (remainingSlots <= 0) {
      toast.error(`الحد الأقصى ${max} لقطات — احذف واحدة أولاً`);
      return;
    }
    const toUpload = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      toast.warning(`تقدر ترفع ${remainingSlots} بس — الباقي تم تجاهله`);
    }

    setUploading(true);
    let accepted = 0, rejected = 0;
    for (const file of toUpload) {
      // Pre-flight duration check (runs in the browser — avoids wasting bandwidth)
      const dur = await getClipDuration(file);
      if (dur != null && dur > MAX_CLIP_SEC + 0.05) {
        toast.error(`${file.name}: مدتها ${dur.toFixed(1)}s — أقصى ${MAX_CLIP_SEC}s`);
        rejected++;
        continue;
      }
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("file", file);
      try {
        const res = await fetch("/api/project/upload-user-broll", { method: "POST", body: fd });
        const data = await res.json();
        if (data.error) {
          toast.error(`${file.name}: ${data.error}`);
          rejected++;
        } else {
          accepted++;
        }
      } catch (err) {
        toast.error(`${file.name}: ${err.message}`);
        rejected++;
      }
    }
    setUploading(false);
    if (accepted > 0) toast.success(`رُفعت ${accepted} لقطة${rejected > 0 ? ` — رُفضت ${rejected}` : ""}`);
    reload();
  };

  const onPickFiles = async (e) => {
    const files = e.target.files;
    if (fileInputRef.current) fileInputRef.current.value = "";
    await uploadFiles(files);
  };

  const onDrop = async (e) => {
    e.preventDefault();
    setDragActive(false);
    // Expand the panel automatically if the user drops files on the collapsed header.
    if (!expanded) setExpanded(true);
    await uploadFiles(e.dataTransfer?.files);
  };

  const deleteClip = async (clipId) => {
    try {
      const res = await fetch(`/api/project/upload-user-broll?projectId=${projectId}&clipId=${clipId}`, { method: "DELETE" });
      const data = await res.json();
      if (data.error) { toast.error(data.error); return; }
      toast.success("تم الحذف");
      reload();
      refreshProject?.();
    } catch (e) { toast.error(e.message); }
  };

  const analyzeAndPlace = async () => {
    if (clips.length === 0) { toast.warning("ارفع لقطات أولاً"); return; }
    setAnalyzing(true);
    try {
      const res = await fetch("/api/project/analyze-place-user-brolls", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const data = await res.json();
      if (data.error) { toast.error(data.error); setAnalyzing(false); return; }

      const placedCount = data.placed?.length || 0;
      const skippedCount = data.skipped?.length || 0;
      if (placedCount > 0 && skippedCount > 0) {
        toast.success(`وُضعت ${placedCount} لقطة ✓ — تم تخطي ${skippedCount} غير مناسبة`);
      } else if (placedCount > 0) {
        toast.success(`وُضعت ${placedCount} لقطة على التايم لاين`);
      } else if (skippedCount > 0) {
        toast.warning(`لم توضع أي لقطة — ${skippedCount} لقطات غير مناسبة للنص`);
      } else {
        toast.info("لم يتم تحليل أي لقطة");
      }
      reload();
      refreshProject?.();
    } catch (e) { toast.error(e.message); }
    setAnalyzing(false);
  };

  const counter = `${clips.length}/${max}`;

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); if (!dragActive) setDragActive(true); }}
      onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
      onDrop={onDrop}
      style={{
        marginBottom: "14px",
        padding: "10px",
        background: dragActive ? "rgba(16,185,129,0.18)" : "rgba(16,185,129,0.06)",
        borderRadius: "8px",
        border: dragActive ? "1px dashed #10b981" : "1px solid rgba(16,185,129,0.25)",
        transition: "background 0.15s, border-color 0.15s",
      }}>
      <button className="btn btn-sm" style={{ width: "100%", fontSize: "12px", background: "transparent", color: "#10b981", border: "none", padding: "2px 0", display: "flex", justifyContent: "space-between", alignItems: "center" }}
        onClick={() => setExpanded(v => !v)}>
        <span style={{ fontWeight: 700 }}>{expanded ? "▼" : "◀"} 📹 لقطاتي الخاصة</span>
        <span style={{ fontSize: "10px", color: "#10b981" }}>{counter}</span>
      </button>

      {expanded && (
        <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "8px" }}>
          <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: 0 }}>
            ارفع لغاية {max} مقاطع فيديو من جهازك (أقصى {MAX_CLIP_SEC}s لكل مقطع).
            اسحب الملفات هنا مباشرة أو اضغط الزر. الـ AI يحللها ويضعها على التايم لاين.
          </p>

          {/* Drop zone visual cue — activated while a drag is over the panel */}
          {dragActive && (
            <div style={{ padding: "12px", textAlign: "center", color: "#10b981", fontSize: "12px", fontWeight: 700, border: "2px dashed #10b981", borderRadius: "6px", background: "rgba(16,185,129,0.1)" }}>
              أفلت الملفات هنا للرفع
            </div>
          )}

          <input ref={fileInputRef} type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska" multiple
            style={{ display: "none" }} onChange={onPickFiles} />
          <button className="btn btn-sm" disabled={uploading || clips.length >= max}
            style={{ fontSize: "11px", background: "rgba(16,185,129,0.15)", color: "#10b981", border: "1px solid rgba(16,185,129,0.35)" }}
            onClick={() => fileInputRef.current?.click()}>
            {uploading ? "⏳ جاري الرفع..." : `➕ ارفع لقطات (${counter}) — أو اسحب هنا`}
          </button>

          {clips.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "200px", overflowY: "auto" }}>
              {clips.map((clip) => (
                <div key={clip.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 8px", background: "rgba(255,255,255,0.03)", borderRadius: "6px", border: `1px solid ${clip.placed ? "rgba(16,185,129,0.3)" : "var(--border)"}` }}>
                  <div style={{ flex: 1, overflow: "hidden" }}>
                    <div style={{ fontSize: "11px", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {clip.placed && <span style={{ color: "#10b981", marginLeft: "4px" }}>✓</span>}
                      {clip.originalName}
                    </div>
                    <div style={{ fontSize: "9px", color: "var(--text-tertiary)", marginTop: "2px" }}>
                      {clip.duration?.toFixed(1)}s
                      {clip.description && <span style={{ marginRight: "6px" }}> · {clip.description.slice(0, 40)}{clip.description.length > 40 ? "…" : ""}</span>}
                    </div>
                  </div>
                  <button onClick={() => deleteClip(clip.id)} title="حذف"
                    style={{ background: "transparent", border: "none", color: "#ef4444", cursor: "pointer", fontSize: "14px", padding: "0 4px" }}>
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {clips.length > 0 && (
            <button className="btn btn-sm btn-primary" disabled={analyzing}
              style={{ fontSize: "11px" }}
              onClick={analyzeAndPlace}>
              {analyzing ? "⏳ جاري التحليل والتوزيع..." : "🤖 دع الـ AI يضعها تلقائياً"}
            </button>
          )}

          {clips.length === 0 && !loading && (
            <p style={{ fontSize: "10px", color: "var(--text-tertiary)", textAlign: "center", padding: "6px 0", margin: 0 }}>
              لم ترفع أي لقطة بعد
            </p>
          )}
        </div>
      )}
    </div>
  );
}
