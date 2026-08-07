"use client";
// صفحة نتيجة اللبسنق: تقدّم (polling) ثم معاينة + افتح في المحرّر / تحميل.
import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";

export default function LipsyncResultPage() {
  const { id } = useParams();
  const router = useRouter();
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState("processing");
  const [label, setLabel] = useState("بدء المعالجة");
  const [error, setError] = useState(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (!id) return;
    let active = true;
    const poll = async () => {
      try {
        const r = await fetch(`/api/lipsync/progress?id=${id}`);
        const d = await r.json();
        if (!active) return;
        setProgress(d.progress || 0);
        setStatus(d.status || "processing");
        if (d.label) setLabel(d.label);
        if (d.status === "failed") { setError(d.error || "فشل التوليد"); return; }
        if (d.status === "ready") return;
      } catch {}
      if (active) setTimeout(poll, 2500);
    };
    poll();
    return () => { active = false; };
  }, [id]);

  const openEditor = async () => {
    setOpening(true); setError(null);
    try {
      const r = await fetch("/api/lipsync/clip", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lipsyncId: id }),
      });
      const d = await r.json();
      if (d.error || !d.projectId) throw new Error(d.error || "فشل إنشاء المشروع");
      router.push(`/processing/${d.projectId}`);
    } catch (e) { setError(e.message); setOpening(false); }
  };

  return (
    <div style={{ minHeight: "100vh", padding: "48px 24px", maxWidth: "640px", margin: "0 auto" }}>
      <div style={{ textAlign: "center", marginBottom: "28px" }}>
        <div style={{ fontSize: "40px", marginBottom: "8px" }}>🗣️</div>
        <h1 style={{ fontSize: "26px", fontWeight: 800 }}>توليد اللبسنق</h1>
      </div>

      {error && (
        <div style={{ padding: "14px 16px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "12px", color: "#ef4444", marginBottom: "16px", fontSize: "14px" }}>
          ⚠ {error}
          <div style={{ marginTop: "10px" }}>
            <Link href="/lipsync/upload" style={{ color: "#ef4444", fontWeight: 700 }}>← حاول من جديد</Link>
          </div>
        </div>
      )}

      {status !== "ready" && !error && (
        <div style={{ background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: "16px", padding: "28px 22px", textAlign: "center" }}>
          <div style={{ height: "10px", background: "var(--bg-tertiary)", borderRadius: "999px", overflow: "hidden", marginBottom: "14px" }}>
            <div style={{ height: "100%", width: `${progress}%`, background: "#10b981", borderRadius: "999px", transition: "width 0.4s" }} />
          </div>
          <div style={{ fontSize: "14px", fontWeight: 700 }}>{label}…</div>
          <div style={{ fontSize: "12.5px", color: "var(--text-tertiary)", marginTop: "6px" }}>{progress}%</div>
        </div>
      )}

      {status === "ready" && (
        <div>
          <video
            src={`/api/lipsync/file?id=${id}&name=result.mp4`}
            controls autoPlay
            style={{ width: "100%", borderRadius: "16px", background: "#000", marginBottom: "16px" }}
          />
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button onClick={openEditor} disabled={opening} className="btn btn-primary"
              style={{ flex: 1, minWidth: "200px", padding: "14px", fontWeight: 800, fontSize: "15px", borderRadius: "12px" }}>
              {opening ? "⏳ جاري..." : "🎬 افتح في المحرّر"}
            </button>
            <a href={`/api/lipsync/file?id=${id}&name=result.mp4`} download="lipsync.mp4"
              className="btn" style={{ padding: "14px 18px", fontWeight: 700, border: "1px solid var(--border)", borderRadius: "12px", textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
              ⬇️ تحميل
            </a>
          </div>
        </div>
      )}

      <div style={{ textAlign: "center", marginTop: "24px", fontSize: "12px" }}>
        <Link href="/projects" style={{ color: "var(--text-secondary)" }}>← الرجوع للمشاريع</Link>
      </div>
    </div>
  );
}
