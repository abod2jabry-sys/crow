"use client";
// صفحة مقترحات البودكاست (P1.5): تلفّ على التقدّم، وعند الجاهزية تعرض ٥ كروت.
import { useEffect, useState, useCallback, use } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

const MODE_META = {
  ai:            { label: "AI كامل",   icon: "✨" },
  "split-broll": { label: "سبلت كامل", icon: "▤" },
  "broll-only":  { label: "بيرول كامل", icon: "▦" },
};

function fmtDur(sec) {
  const s = Math.round(sec || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// معرّف يوتيوب من الرابط (للثمبنيل + المعاينة المضمّنة).
function ytId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

export default function PodcastProposalsPage({ params }) {
  const { id } = use(params);
  const router = useRouter();
  const [progress, setProgress] = useState({ progress: 0, status: "processing", label: "" });
  const [data, setData] = useState(null); // { meta, clips }
  const [mode, setMode] = useState("ai");
  const [busyClip, setBusyClip] = useState(null); // clipId قيد التحضير
  const [previewClip, setPreviewClip] = useState(null);

  const loadData = useCallback(async () => {
    const res = await fetch(`/api/podcast/data?id=${id}`);
    const d = await res.json();
    if (!d.error) setData(d);
  }, [id]);

  // polling التقدّم حتى الجاهزية.
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/podcast/progress?id=${id}`);
        const p = await res.json();
        if (stop) return;
        setProgress(p);
        if (p.status === "ready") { await loadData(); return; }
        if (p.status === "failed") return;
      } catch {}
      if (!stop) setTimeout(tick, 2500);
    };
    tick();
    return () => { stop = true; };
  }, [id, loadData]);

  const goEditor = async (clip) => {
    setBusyClip(clip.id);
    try {
      const res = await fetch("/api/podcast/clip", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId: clip.id, mode, action: "editor" }),
      });
      const d = await res.json();
      if (d.error || !d.projectId) throw new Error(d.error || "فشل تحضير المقطع");
      router.push(`/processing/${d.projectId}`);
    } catch (e) { alert("⚠ " + e.message); setBusyClip(null); }
  };

  const download = async (clip) => {
    setBusyClip(clip.id + "-dl");
    try {
      const res = await fetch("/api/podcast/clip", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId: clip.id, action: "download" }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "فشل التحميل"); }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(clip.title || "clip").slice(0, 40)}_9x16.mp4`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { alert("⚠ " + e.message); }
    setBusyClip(null);
  };

  // ───── حالة المعالجة ─────
  if (!data) {
    const failed = progress.status === "failed";
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "24px" }}>
        <div style={{ textAlign: "center", maxWidth: "440px", width: "100%" }}>
          <div style={{ fontSize: "40px", marginBottom: "12px" }}>{failed ? "❌" : "🎙️"}</div>
          <h2 style={{ fontSize: "20px", fontWeight: 800, marginBottom: "8px" }}>
            {failed ? "تعذّرت المعالجة" : "جاري تحليل البودكاست…"}
          </h2>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginBottom: "20px" }}>
            {failed ? (progress.error || "حدث خطأ") : (progress.label || "بدء المعالجة")}
          </p>
          {!failed && (
            <div style={{ height: "8px", background: "var(--bg-tertiary)", borderRadius: "999px", overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${progress.progress || 0}%`, background: "var(--accent)", borderRadius: "999px", transition: "width 0.4s" }} />
            </div>
          )}
          <div style={{ marginTop: "22px", fontSize: "12px" }}>
            <Link href="/podcast/upload" style={{ color: "var(--text-secondary)" }}>← {failed ? "جرّب رابطاً آخر" : "إلغاء"}</Link>
          </div>
        </div>
      </div>
    );
  }

  // ───── المقترحات ─────
  const clips = data.clips || [];
  const vid = ytId(data.meta?.url);
  const thumb = vid ? `https://img.youtube.com/vi/${vid}/hqdefault.jpg` : null;

  return (
    <div style={{ minHeight: "100vh", padding: "32px 24px 56px", maxWidth: "1100px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap", marginBottom: "8px" }}>
        <div>
          <h1 style={{ fontSize: "26px", fontWeight: 800, marginBottom: "4px" }}>✂️ أقوى {clips.length} مقاطع</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px" }}>{data.meta?.title || "بودكاست"} · اختر مقطعاً وحوّله شورت طولي</p>
        </div>
        {/* اختيار نمط المونتاج للمشروع الناتج */}
        <div style={{ display: "flex", gap: "6px", alignItems: "center", background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: "12px", padding: "6px" }}>
          {Object.entries(MODE_META).map(([m, meta]) => (
            <button key={m} onClick={() => setMode(m)}
              style={{
                padding: "7px 12px", borderRadius: "8px", fontSize: "12.5px", fontWeight: 700, cursor: "pointer", border: "none",
                background: mode === m ? "var(--accent)" : "transparent", color: mode === m ? "#fff" : "var(--text-secondary)",
              }}>
              {meta.icon} {meta.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))", gap: "16px", marginTop: "18px" }}>
        {clips.map((c, i) => {
          const busy = busyClip === c.id;
          const dling = busyClip === c.id + "-dl";
          const isPreview = previewClip === c.id;
          return (
            <div key={c.id} style={{ background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: "16px", overflow: "hidden", display: "flex", flexDirection: "column" }}>
              {/* معاينة / ثمبنيل (بالعرض — خفيف) */}
              <div style={{ position: "relative", width: "100%", aspectRatio: "16/9", background: "#000", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
                {isPreview && vid ? (
                  <iframe
                    title={c.title}
                    src={`https://www.youtube.com/embed/${vid}?start=${Math.floor(c.startSec)}&end=${Math.ceil(c.endSec)}&autoplay=1&rel=0`}
                    style={{ width: "100%", height: "100%", border: "none" }}
                    allow="autoplay; encrypted-media"
                  />
                ) : (
                  <>
                    {thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={thumb} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", opacity: 0.85 }} />
                    ) : (
                      <span style={{ fontSize: "32px", opacity: 0.4 }}>🎙️</span>
                    )}
                    {vid && (
                      <button onClick={() => setPreviewClip(c.id)}
                        style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.25)", border: "none", cursor: "pointer", color: "#fff", fontSize: "34px" }}>
                        ▶
                      </button>
                    )}
                    <span style={{ position: "absolute", bottom: "8px", insetInlineEnd: "8px", fontSize: "11px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px", background: "rgba(0,0,0,0.75)", color: "#fff" }}>
                      ⏱ {fmtDur(c.endSec - c.startSec)}
                    </span>
                    <span style={{ position: "absolute", top: "8px", insetInlineStart: "8px", fontSize: "11px", fontWeight: 800, padding: "3px 9px", borderRadius: "999px", background: "rgba(139,92,246,0.92)", color: "#fff" }}>
                      🔥 {c.score}
                    </span>
                  </>
                )}
              </div>

              {/* النص */}
              <div style={{ padding: "14px", display: "flex", flexDirection: "column", gap: "8px", flex: 1 }}>
                <h3 style={{ fontSize: "16px", fontWeight: 800, lineHeight: 1.4 }}>{i + 1}. {c.title}</h3>
                {c.hook && <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.6, margin: 0 }}>“{c.hook}”</p>}
                {c.reason && (
                  <p style={{ fontSize: "12px", color: "var(--text-tertiary)", lineHeight: 1.6, margin: 0, padding: "6px 10px", background: "var(--bg-tertiary)", borderRadius: "8px" }}>
                    💡 {c.reason}
                  </p>
                )}
                <div style={{ display: "flex", gap: "8px", marginTop: "auto", paddingTop: "6px" }}>
                  <button onClick={() => goEditor(c)} disabled={busy || dling} className="btn btn-primary" style={{ flex: 1, padding: "9px", fontSize: "13px", fontWeight: 700 }}>
                    {busy ? "⏳ جاري التحضير…" : "🎬 الذهاب للمحرر"}
                  </button>
                  <button onClick={() => download(c)} disabled={busy || dling} className="btn btn-secondary" style={{ padding: "9px 12px", fontSize: "13px" }} title="تحميل المقطع الطولي مباشرة">
                    {dling ? "⏳" : "⬇️"}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ textAlign: "center", marginTop: "32px", fontSize: "12px" }}>
        <Link href="/podcast/upload" style={{ color: "var(--text-secondary)" }}>← بودكاست آخر</Link>
        <span style={{ margin: "0 10px", color: "var(--text-tertiary)" }}>·</span>
        <Link href="/projects" style={{ color: "var(--text-secondary)" }}>المشاريع</Link>
      </div>
    </div>
  );
}
