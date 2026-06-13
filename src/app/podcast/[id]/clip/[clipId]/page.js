"use client";
// صفحة معاينة وضبط التأطير (P3.3): مشغّل المقطع المؤطّر + خط زمني ملوّن يبيّن
// متى تبدّل الكادر بين المتحدثين، مع سحب نقاط التبديل (تطويل/تقصير) وتبديل
// المتحدث لأي مقطع، ثم «المحرر» أو «تحميل بأعلى جودة».
import { useEffect, useState, useCallback, useRef, use } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

const MODE_META = {
  ai: { label: "AI كامل", icon: "✨" },
  "split-broll": { label: "سبلت", icon: "▤" },
  "broll-only": { label: "بيرول", icon: "▦" },
};
const FACE_COLORS = ["#3b82f6", "#f59e0b", "#10b981"]; // يسار/يمين/ثالث

function fmt(t) {
  const s = Math.max(0, Math.round(t || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function ClipReframePage({ params }) {
  const { id, clipId } = use(params);
  const router = useRouter();
  const videoRef = useRef(null);
  const barRef = useRef(null);
  const [state, setState] = useState(null);      // {srcW,srcH,faces,segments,clipDuration,...}
  const [segments, setSegments] = useState([]);  // قابلة للتعديل محلياً
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [applying, setApplying] = useState(false);
  const [busy, setBusy] = useState(null);        // editor|download
  const [mode, setMode] = useState("ai");
  const [ver, setVer] = useState(0);             // كسر كاش الفيديو بعد apply
  const [playhead, setPlayhead] = useState(0);
  const [dirty, setDirty] = useState(false);

  // الوجوه مرتّبة يسار→يمين → فهرس/لون لكل centerX.
  const faces = (state?.faces || []).slice().sort((a, b) => a.centerX - b.centerX);
  const faceIndexOf = (cx) => {
    let bi = 0, bd = Infinity;
    faces.forEach((f, i) => { const d = Math.abs(f.centerX - cx); if (d < bd) { bd = d; bi = i; } });
    return bi;
  };
  const dur = state?.clipDuration || 0;

  const preview = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const res = await fetch("/api/podcast/reframe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId, action: "preview" }),
      });
      const d = await res.json();
      if (d.error) throw new Error(d.error);
      setState(d);
      setSegments(d.segments || []);
      setVer((v) => v + 1);
    } catch (e) { setErr(e.message); }
    setLoading(false);
  }, [id, clipId]);

  useEffect(() => { preview(); }, [preview]);

  // مزامنة المؤشر مع الفيديو.
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    const on = () => setPlayhead(v.currentTime);
    v.addEventListener("timeupdate", on);
    return () => v.removeEventListener("timeupdate", on);
  }, [ver]);

  // ───── سحب حدود التبديل ─────
  const draggingRef = useRef(null);
  const onHandleDown = (i) => (e) => {
    e.preventDefault();
    draggingRef.current = i; // الحد بين segment i و i+1
    const move = (ev) => {
      const bar = barRef.current; if (!bar || draggingRef.current == null) return;
      const rect = bar.getBoundingClientRect();
      const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
      // RTL: اليسار = وقت أكبر؟ لا — نستخدم نسبة فيزيائية ثم نطابقها مع dir.
      let ratio = (clientX - rect.left) / rect.width;
      if (document.dir === "rtl" || getComputedStyle(bar).direction === "rtl") ratio = 1 - ratio;
      ratio = Math.max(0, Math.min(1, ratio));
      const t = ratio * dur;
      setSegments((segs) => {
        const k = draggingRef.current;
        const next = segs.map((s) => ({ ...s }));
        const lo = next[k].start + 0.5;
        const hi = next[k + 1].end - 0.5;
        const nt = Math.max(lo, Math.min(hi, t));
        next[k].end = nt; next[k + 1].start = nt;
        return next;
      });
      setDirty(true);
    };
    const up = () => { draggingRef.current = null; window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // تبديل المتحدث لمقطع (تصحيح لو الكشف غلط).
  const cycleFace = (i) => {
    if (faces.length < 2) return;
    setSegments((segs) => {
      const next = segs.map((s) => ({ ...s }));
      const cur = faceIndexOf(next[i].centerX);
      const nf = faces[(cur + 1) % faces.length];
      next[i].centerX = nf.centerX;
      return next;
    });
    setDirty(true);
  };

  const applyEdits = async () => {
    setApplying(true); setErr(null);
    try {
      const res = await fetch("/api/podcast/reframe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId, action: "apply", segments }),
      });
      const d = await res.json();
      if (d.error) throw new Error(d.error);
      setState((s) => ({ ...s, segments: d.segments }));
      setVer((v) => v + 1);
      setDirty(false);
    } catch (e) { setErr(e.message); }
    setApplying(false);
  };

  const goEditor = async () => {
    if (dirty) { if (!confirm("فيه تعديلات ما طبّقتها — تكمّل بدونها؟")) return; }
    setBusy("editor");
    try {
      const res = await fetch("/api/podcast/clip", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId, mode, action: "editor" }),
      });
      const d = await res.json();
      if (d.error || !d.projectId) throw new Error(d.error || "فشل");
      router.push(`/processing/${d.projectId}`);
    } catch (e) { setErr(e.message); setBusy(null); }
  };

  const downloadHQ = async () => {
    setBusy("download");
    try {
      const res = await fetch("/api/podcast/reframe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId, action: "download" }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "فشل التحميل"); }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `clip_${clipId}_9x16_HQ.mp4`; a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { setErr(e.message); }
    setBusy(null);
  };

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center" }}>
          <div className="spinner" style={{ width: 36, height: 36, margin: "0 auto 14px", borderWidth: 3 }} />
          <p style={{ color: "var(--text-secondary)" }}>جاري تحضير المقطع المؤطّر… (قد يأخذ دقيقة)</p>
        </div>
      </div>
    );
  }

  const videoSrc = `/api/podcast/file?id=${id}&name=${state?.reframedFile || `reframed_${clipId}.mp4`}&v=${ver}`;
  const hasSwitch = (segments?.length || 0) > 1;

  return (
    <div style={{ minHeight: "100vh", padding: "24px", maxWidth: "960px", margin: "0 auto" }}>
      <div style={{ marginBottom: "16px" }}>
        <Link href={`/podcast/${id}`} style={{ color: "var(--text-secondary)", fontSize: "13px" }}>← رجوع للمقاطع</Link>
        <h1 style={{ fontSize: "22px", fontWeight: 800, marginTop: "6px" }}>🎬 معاينة وضبط التأطير</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px" }}>
          {hasSwitch ? "الكادر يلاحق المتكلم — اسحب نقاط التبديل لضبط توقيتها، أو اضغط مقطعاً لتبديل المتحدث." : "لقطة بمتحدث واحد — كادر ثابت عليه."}
        </p>
      </div>

      {err && <div style={{ padding: "12px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "10px", color: "#ef4444", marginBottom: "14px", fontSize: "13px" }}>⚠ {err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,300px) 1fr", gap: "20px", alignItems: "start" }}>
        {/* المشغّل */}
        <div style={{ background: "#000", borderRadius: "14px", overflow: "hidden", aspectRatio: "9/16" }}>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video ref={videoRef} key={ver} src={videoSrc} controls playsInline style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }} />
        </div>

        {/* الضبط */}
        <div>
          {/* وسيلة الإيضاح */}
          {hasSwitch && (
            <div style={{ display: "flex", gap: "14px", marginBottom: "10px", flexWrap: "wrap" }}>
              {faces.map((f, i) => (
                <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--text-secondary)" }}>
                  <span style={{ width: "12px", height: "12px", borderRadius: "3px", background: FACE_COLORS[i % FACE_COLORS.length] }} />
                  المتحدث {i === 0 ? "الأيسر" : i === 1 ? "الأيمن" : `#${i + 1}`}
                </span>
              ))}
            </div>
          )}

          {/* الخط الزمني */}
          {hasSwitch ? (
            <>
              <div ref={barRef} dir="rtl" style={{ position: "relative", height: "54px", borderRadius: "10px", overflow: "hidden", background: "var(--bg-tertiary)", userSelect: "none", touchAction: "none" }}>
                {segments.map((s, i) => {
                  const fi = faceIndexOf(s.centerX);
                  const leftPct = (s.start / dur) * 100;
                  const wPct = ((s.end - s.start) / dur) * 100;
                  return (
                    <button key={i} onClick={() => cycleFace(i)} title="اضغط لتبديل المتحدث"
                      style={{ position: "absolute", top: 0, bottom: 0, right: `${leftPct}%`, width: `${wPct}%`,
                        background: FACE_COLORS[fi % FACE_COLORS.length], border: "none", cursor: "pointer",
                        opacity: 0.88, display: "flex", alignItems: "center", justifyContent: "center",
                        color: "#fff", fontSize: "11px", fontWeight: 700 }}>
                      {fmt(s.end - s.start)}
                    </button>
                  );
                })}
                {/* مقابض السحب بين المقاطع */}
                {segments.slice(0, -1).map((s, i) => (
                  <div key={`h${i}`} onPointerDown={onHandleDown(i)}
                    style={{ position: "absolute", top: "-3px", bottom: "-3px", right: `calc(${(s.end / dur) * 100}% - 7px)`, width: "14px", cursor: "ew-resize", zIndex: 5, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <div style={{ width: "4px", height: "100%", background: "#fff", borderRadius: "2px", boxShadow: "0 0 0 1px rgba(0,0,0,0.4)" }} />
                  </div>
                ))}
                {/* المؤشر */}
                <div style={{ position: "absolute", top: 0, bottom: 0, right: `${(playhead / dur) * 100}%`, width: "2px", background: "#fff", pointerEvents: "none", opacity: 0.9 }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-tertiary)", marginTop: "4px" }}>
                <span>0:00</span><span>{fmt(dur)}</span>
              </div>

              <button onClick={applyEdits} disabled={applying || !dirty}
                style={{ marginTop: "12px", width: "100%", padding: "10px", borderRadius: "10px", fontWeight: 700, fontSize: "13px", cursor: dirty ? "pointer" : "default",
                  background: dirty ? "var(--accent)" : "var(--bg-tertiary)", color: dirty ? "#fff" : "var(--text-tertiary)", border: "none" }}>
                {applying ? "⏳ جاري إعادة التوليد…" : dirty ? "↻ طبّق التعديلات على المعاينة" : "✓ المعاينة محدّثة"}
              </button>
            </>
          ) : (
            <div style={{ padding: "16px", background: "var(--bg-tertiary)", borderRadius: "10px", fontSize: "13px", color: "var(--text-secondary)" }}>
              لا توجد نقاط تبديل (متحدث واحد).
            </div>
          )}

          {/* نمط المشروع + الأزرار */}
          <div style={{ marginTop: "18px", paddingTop: "16px", borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "8px" }}>نمط المونتاج للمشروع:</div>
            <div style={{ display: "flex", gap: "6px", marginBottom: "14px" }}>
              {Object.entries(MODE_META).map(([m, meta]) => (
                <button key={m} onClick={() => setMode(m)}
                  style={{ flex: 1, padding: "8px", borderRadius: "8px", fontSize: "12px", fontWeight: 700, cursor: "pointer", border: "none",
                    background: mode === m ? "var(--accent)" : "var(--bg-tertiary)", color: mode === m ? "#fff" : "var(--text-secondary)" }}>
                  {meta.icon} {meta.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: "8px" }}>
              <button onClick={goEditor} disabled={!!busy} className="btn btn-primary" style={{ flex: 1, padding: "11px", fontWeight: 700 }}>
                {busy === "editor" ? "⏳ جاري…" : "🎬 افتح في المحرر"}
              </button>
              <button onClick={downloadHQ} disabled={!!busy} className="btn btn-secondary" style={{ padding: "11px 16px", fontWeight: 700 }} title="تحميل بأعلى جودة">
                {busy === "download" ? "⏳" : "⬇️ أعلى جودة"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
