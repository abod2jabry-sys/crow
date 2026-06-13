"use client";
// صفحة إدخال البودكاست (P1.5): لصق رابط أو رفع ملف → ingest → /podcast/<id>.
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function PodcastUploadPage() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);

  const startUrl = async () => {
    const u = url.trim();
    if (!u) { setError("الصق رابط البودكاست أولاً"); return; }
    if (!/^https?:\/\//i.test(u)) { setError("الرابط لازم يبدأ بـ http"); return; }
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/podcast/ingest", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: u }),
      });
      const data = await res.json();
      if (data.error || !data.podcastId) throw new Error(data.error || "فشل بدء المعالجة");
      router.push(`/podcast/${data.podcastId}`);
    } catch (e) { setError(e.message); setBusy(false); }
  };

  const startFile = async (file) => {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/podcast/ingest", { method: "POST", body: fd });
      const data = await res.json();
      if (data.error || !data.podcastId) throw new Error(data.error || "فشل رفع الملف");
      router.push(`/podcast/${data.podcastId}`);
    } catch (e) { setError(e.message); setBusy(false); }
  };

  return (
    <div style={{ minHeight: "100vh", padding: "48px 24px", maxWidth: "720px", margin: "0 auto" }}>
      <div style={{ textAlign: "center", marginBottom: "32px" }}>
        <div style={{ fontSize: "44px", marginBottom: "8px" }}>🎙️ → 📱</div>
        <h1 style={{ fontSize: "30px", fontWeight: 800, marginBottom: "8px" }}>بودكاست → شورتات طولية</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "15px", lineHeight: 1.7 }}>
          الصق رابط حلقة (يوتيوب/درايف) أو ارفع ملفاً طويلاً — والموقع يقترح لك <b>أقوى ٥ مقاطع</b> ويحوّلها طولية تلاحق المتكلم، جاهزة للتعديل.
        </p>
      </div>

      {error && (
        <div style={{ padding: "12px 16px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "10px", color: "#ef4444", marginBottom: "16px", fontSize: "14px" }}>
          ⚠ {error}
        </div>
      )}

      {/* رابط */}
      <div style={{ background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: "16px", padding: "20px", marginBottom: "18px" }}>
        <label style={{ fontSize: "14px", fontWeight: 700, display: "block", marginBottom: "10px" }}>🔗 رابط الحلقة</label>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input
            type="url"
            dir="ltr"
            placeholder="https://youtube.com/watch?v=..."
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") startUrl(); }}
            disabled={busy}
            style={{ flex: 1, minWidth: "240px", padding: "12px 14px", borderRadius: "10px", border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-primary)", fontSize: "14px" }}
          />
          <button onClick={startUrl} disabled={busy} className="btn btn-primary" style={{ padding: "12px 22px", fontWeight: 700 }}>
            {busy ? "⏳ جاري..." : "ابدأ"}
          </button>
        </div>
      </div>

      <div style={{ textAlign: "center", color: "var(--text-tertiary)", fontSize: "13px", margin: "4px 0 18px" }}>— أو —</div>

      {/* رفع ملف */}
      <div
        onClick={() => !busy && fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); if (!busy) startFile(e.dataTransfer.files?.[0]); }}
        style={{
          border: `2px dashed ${dragOver ? "var(--accent)" : "var(--border)"}`,
          borderRadius: "16px", padding: "40px 20px", textAlign: "center",
          cursor: busy ? "default" : "pointer", background: dragOver ? "rgba(139,92,246,0.08)" : "transparent",
          transition: "border-color 0.15s, background 0.15s",
        }}
      >
        <input ref={fileRef} type="file" accept="video/*,audio/*" style={{ display: "none" }}
          onChange={(e) => startFile(e.target.files?.[0])} disabled={busy} />
        <div style={{ fontSize: "30px", marginBottom: "8px" }}>📁</div>
        <div style={{ fontSize: "15px", fontWeight: 700, marginBottom: "4px" }}>ارفع ملف بودكاست</div>
        <div style={{ fontSize: "13px", color: "var(--text-tertiary)" }}>اسحب الملف هنا أو اضغط للاختيار (فيديو أو صوت)</div>
      </div>

      <div style={{ textAlign: "center", marginTop: "28px", fontSize: "12px" }}>
        <Link href="/projects" style={{ color: "var(--text-secondary)" }}>← الرجوع للمشاريع</Link>
      </div>
    </div>
  );
}
