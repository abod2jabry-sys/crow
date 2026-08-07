"use client";
import { memo, useState, useRef, useEffect } from "react";
import { notify } from "@/lib/notify";

function formatTime(sec) {
  if (sec == null || isNaN(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function CaptionEditor({ project, projectId, refreshProject, seekTo }) {
  const [editingIdx, setEditingIdx] = useState(null);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedIdx, setSavedIdx] = useState(null);
  const inputRef = useRef(null);

  const captions = project?.captions || [];

  useEffect(() => {
    if (editingIdx !== null && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingIdx]);

  const startEdit = (idx, currentText) => {
    setEditingIdx(idx);
    setEditValue(currentText);
  };

  const cancelEdit = () => {
    setEditingIdx(null);
    setEditValue("");
  };

  const commitEdit = async (idx) => {
    if (saving) return;
    const original = captions[idx]?.text || "";
    if (editValue.trim() === original.trim()) {
      cancelEdit();
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/project/update-caption-line", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, captionIndex: idx, newText: editValue }),
      });
      if (res.ok) {
        setSavedIdx(idx);
        setTimeout(() => setSavedIdx(null), 1500);
        if (refreshProject) await refreshProject();
      }
    } catch (e) {
      console.error("Caption update failed:", e);
    } finally {
      setSaving(false);
      setEditingIdx(null);
    }
  };

  const deleteLine = async (idx) => {
    if (saving) return;
    if (!(await notify.confirm({ title: "حذف هذه الكابشن؟", confirmText: "احذف", danger: true }))) return;
    setSaving(true);
    try {
      const res = await fetch("/api/project/update-caption-line", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, captionIndex: idx, newText: "" }),
      });
      if (res.ok && refreshProject) await refreshProject();
    } catch (e) {
      console.error("Caption delete failed:", e);
    } finally {
      setSaving(false);
    }
  };

  if (captions.length === 0) {
    return (
      <div style={{ padding: "20px", textAlign: "center", color: "#636366", fontSize: "13px" }}>
        لا توجد كابشن — تأكد أن المشروع اكتمل.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0", padding: "10px" }}>
      <p style={{ fontSize: "12px", color: "#aeaeb2", marginBottom: "10px", lineHeight: "1.6" }}>
        انقر على أي سطر لتعديله · احذف الكلمات الزيادة أو أضف ما نقص
      </p>

      {captions.map((cap, idx) => {
        const isEditing = editingIdx === idx;
        const isSaved = savedIdx === idx;
        const startTime = cap.startTime ?? cap.start ?? 0;
        const endTime = cap.endTime ?? cap.end ?? 0;

        return (
          <div
            key={idx}
            style={{
              borderBottom: "1px solid rgba(255,255,255,0.06)",
              padding: "8px 4px",
              position: "relative",
            }}
          >
            {/* Time badge + index */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                marginBottom: "4px",
              }}
            >
              <span
                style={{
                  fontSize: "10px",
                  color: "#636366",
                  background: "rgba(255,255,255,0.06)",
                  padding: "1px 6px",
                  borderRadius: "4px",
                  fontVariantNumeric: "tabular-nums",
                  direction: "ltr",
                  cursor: seekTo ? "pointer" : "default",
                }}
                onClick={() => seekTo && seekTo(startTime)}
                title="انقر للذهاب لهذا التوقيت"
              >
                {formatTime(startTime)} – {formatTime(endTime)}
              </span>
              <span style={{ fontSize: "10px", color: "#48484a" }}>#{idx + 1}</span>

              {/* Save feedback */}
              {isSaved && (
                <span style={{ fontSize: "10px", color: "#2ecc71", marginRight: "auto" }}>✓ حُفظ</span>
              )}
            </div>

            {/* Editable text */}
            {isEditing ? (
              <div style={{ display: "flex", gap: "6px", alignItems: "center", direction: "rtl" }}>
                <input
                  ref={inputRef}
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); commitEdit(idx); }
                    if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
                  }}
                  onBlur={() => commitEdit(idx)}
                  style={{
                    flex: 1,
                    background: "rgba(52,152,219,0.15)",
                    border: "1px solid #3498db",
                    borderRadius: "6px",
                    color: "#fff",
                    fontSize: "14px",
                    padding: "6px 10px",
                    outline: "none",
                    direction: "rtl",
                    fontFamily: "inherit",
                  }}
                  disabled={saving}
                />
                <button
                  onMouseDown={(e) => { e.preventDefault(); commitEdit(idx); }}
                  style={{
                    padding: "5px 10px",
                    fontSize: "12px",
                    background: "#3498db",
                    color: "#fff",
                    border: "none",
                    borderRadius: "6px",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {saving ? "..." : "حفظ"}
                </button>
                <button
                  onMouseDown={(e) => { e.preventDefault(); cancelEdit(); }}
                  style={{
                    padding: "5px 8px",
                    fontSize: "12px",
                    background: "rgba(255,255,255,0.08)",
                    color: "#aaa",
                    border: "none",
                    borderRadius: "6px",
                    cursor: "pointer",
                  }}
                >
                  ✕
                </button>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  direction: "rtl",
                  cursor: "pointer",
                  borderRadius: "6px",
                  padding: "4px 6px",
                  transition: "background 0.15s",
                }}
                onClick={() => startEdit(idx, cap.text)}
                title="انقر للتعديل"
                className="caption-edit-row"
              >
                <span
                  style={{
                    flex: 1,
                    fontSize: "14px",
                    color: "#e5e5e7",
                    lineHeight: "1.5",
                    wordBreak: "break-word",
                  }}
                >
                  {cap.text}
                </span>

                {/* Inline action icons — show on hover via CSS class */}
                <div className="caption-row-actions" style={{ display: "flex", gap: "4px", opacity: 0, transition: "opacity 0.15s" }}>
                  <span style={{ fontSize: "12px", color: "#3498db" }} title="تعديل">✏️</span>
                  <span
                    style={{ fontSize: "12px", color: "#e74c3c", cursor: "pointer" }}
                    title="حذف السطر"
                    onClick={(e) => { e.stopPropagation(); deleteLine(idx); }}
                  >
                    🗑
                  </span>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* Hover CSS */}
      <style>{`
        .caption-edit-row:hover {
          background: rgba(255,255,255,0.05) !important;
        }
        .caption-edit-row:hover .caption-row-actions {
          opacity: 1 !important;
        }
      `}</style>
    </div>
  );
}

export default memo(CaptionEditor);
