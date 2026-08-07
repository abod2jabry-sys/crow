"use client";
// الراسم الوحيد لإشعارات وحوارات الموقع (مثبَّت في layout.js مرّة واحدة).
// المصدر والـAPI في src/lib/notify.js — لا ترسم توست في أي مكان آخر.
import { useCallback, useEffect, useRef, useState } from "react";
import { registerNotifier } from "@/lib/notify";

const ICON = { success: "✓", error: "✕", warning: "!", info: "i" };

export default function Notifications() {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const idRef = useRef(0);
  const inputRef = useRef(null);

  const dismiss = useCallback((id) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)));
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 260);
  }, []);

  useEffect(() => registerNotifier((e) => {
    if (e.kind === "toast") {
      const id = ++idRef.current;
      setToasts((prev) => [...prev, { ...e, id, exiting: false }].slice(-4)); // ٤ كحد أقصى
      setTimeout(() => dismiss(id), e.duration || 3200);
    } else if (e.kind === "dialog") {
      setDialog(e);
    }
  }), [dismiss]);

  // تركيز حقل الإدخال + Enter/Escape — لازم الحوار يشتغل بالكيبورد مثل نافذة المتصفح.
  useEffect(() => {
    if (!dialog) return;
    if (dialog.mode === "prompt") {
      const t = setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 30);
      return () => clearTimeout(t);
    }
  }, [dialog]);

  const close = useCallback((value) => {
    setDialog((d) => { d?.resolve?.(value); return null; });
  }, []);

  useEffect(() => {
    if (!dialog) return;
    const onKey = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); close(dialog.mode === "prompt" ? null : false); }
      else if (ev.key === "Enter" && dialog.mode !== "prompt") { ev.preventDefault(); close(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, close]);

  return (
    <>
      <div className="toast-container" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.type}${t.exiting ? " toast-exit" : ""}`}>
            <span className="toast-icon">{ICON[t.type] || ICON.info}</span>
            <span className="toast-message">{t.message}</span>
            <button className="toast-close" onClick={() => dismiss(t.id)} aria-label="إغلاق">✕</button>
          </div>
        ))}
      </div>

      {dialog && (
        <div className="app-dialog-backdrop" onPointerDown={(e) => {
          // الضغط خارج الصندوق = إلغاء (مثل سلوك النوافذ المعتاد)
          if (e.target === e.currentTarget) close(dialog.mode === "prompt" ? null : false);
        }}>
          <div className="app-dialog" role="dialog" aria-modal="true">
            {dialog.title && <div className="app-dialog-title">{dialog.title}</div>}
            {dialog.message && <div className="app-dialog-message">{dialog.message}</div>}
            {dialog.mode === "prompt" && (
              <input
                ref={inputRef}
                className="app-dialog-input"
                defaultValue={dialog.defaultValue}
                placeholder={dialog.placeholder}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter") { ev.preventDefault(); close(inputRef.current?.value ?? ""); }
                }}
              />
            )}
            {/* الزر الأساسي أولاً = جهة البداية (يمين في RTL) — أقرب لإبهام القارئ العربي */}
            <div className="app-dialog-actions">
              <button
                className={`app-dialog-btn app-dialog-btn-primary${dialog.danger ? " app-dialog-btn-danger" : ""}`}
                onClick={() => close(dialog.mode === "prompt" ? (inputRef.current?.value ?? "") : true)}
              >
                {dialog.confirmText}
              </button>
              <button className="app-dialog-btn" onClick={() => close(dialog.mode === "prompt" ? null : false)}>
                {dialog.cancelText}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
