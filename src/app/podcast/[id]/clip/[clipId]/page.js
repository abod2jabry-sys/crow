"use client";
// صفحة معاينة وضبط التأطير (P3/P4) — **معاينة CSS فورية**:
// نشغّل المقطع الأفقي الأصلي ونقصّ 9:16 بالـ CSS (نزيح الفيديو أفقياً ليتمركز
// على وجه المتكلم الحالي). الكادر يقفز لحظياً عند حدود التبديل، وأي ضبط للخط
// الزمني ينعكس **فوراً** بلا إعادة ترميز. الترميز يصير مرة واحدة فقط عند
// «المحرر» أو «التحميل».
import { useEffect, useState, useCallback, useRef, use } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

const MODE_META = {
  ai: { label: "AI كامل", icon: "✨" },
  "split-broll": { label: "سبلت", icon: "▤" },
  "broll-only": { label: "بيرول", icon: "▦" },
};
const FACE_COLORS = ["#3b82f6", "#f59e0b", "#10b981"];

function fmt(t) {
  const s = Math.max(0, Math.round(t || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function ClipReframePage({ params }) {
  const { id, clipId } = use(params);
  const router = useRouter();
  const videoRef = useRef(null);
  const cropRef = useRef(null);
  const barRef = useRef(null);
  const segsRef = useRef([]);     // أحدث segments للـ rAF (بلا re-render)
  const [state, setState] = useState(null);
  const [segments, setSegments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);
  const [mode, setMode] = useState("ai");
  const [playhead, setPlayhead] = useState(0);

  // لونان ثابتان حسب الجهة (يسار/يمين) — يبقى لونين مهما تعددت مواضع المتحدث
  // بين اللقطات (مع كتات الكاميرا). أبسط وأوضح.
  const colorOf = (cx) => (cx < 0.5 ? FACE_COLORS[0] : FACE_COLORS[1]);
  const sides = [];
  if ((segments || []).some((s) => s.centerX < 0.5)) sides.push({ color: FACE_COLORS[0], label: "الأيسر" });
  if ((segments || []).some((s) => s.centerX >= 0.5)) sides.push({ color: FACE_COLORS[1], label: "الأيمن" });
  const dur = state?.clipDuration || 0;
  const mainCX = state?.mainCenterX ?? 0.5;
  segsRef.current = segments;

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
    } catch (e) { setErr(e.message); }
    setLoading(false);
  }, [id, clipId]);

  useEffect(() => { preview(); }, [preview]);

  // حفظ segments للخادم (لحظي — بلا ترميز). يُستدعى عند انتهاء أي تعديل.
  const persist = useCallback(async (segs) => {
    try {
      await fetch("/api/podcast/reframe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId, action: "apply", segments: segs }),
      });
    } catch {}
  }, [id, clipId]);

  // ───── حلقة rAF: قصّ CSS حسب المتكلم الحالي + مزامنة المؤشر ─────
  useEffect(() => {
    if (!state) return;
    let raf;
    const tick = () => {
      const v = videoRef.current, crop = cropRef.current;
      if (v && crop && state.srcW && state.srcH) {
        const t = v.currentTime || 0;
        setPlayhead(t);
        const segs = segsRef.current;
        let cx = mainCX;
        if (segs.length) {
          const seg = segs.find((s) => t >= s.start && t < s.end) || segs[segs.length - 1];
          cx = seg.centerX;
        }
        const ch = crop.clientHeight, cw = crop.clientWidth;
        const vw = ch * (state.srcW / state.srcH); // عرض الفيديو المُقاس لارتفاع الحاوية
        let left = cw / 2 - cx * vw;
        left = Math.max(cw - vw, Math.min(0, left));
        v.style.height = ch + "px"; v.style.width = vw + "px";
        v.style.left = left + "px"; v.style.top = "0px";
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state, mainCX]);

  // ───── سحب حدود التبديل ─────
  const draggingRef = useRef(null);
  const onHandleDown = (i) => (e) => {
    e.preventDefault();
    draggingRef.current = i;
    const move = (ev) => {
      const bar = barRef.current; if (!bar || draggingRef.current == null) return;
      const rect = bar.getBoundingClientRect();
      const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
      let ratio = (clientX - rect.left) / rect.width;
      if (getComputedStyle(bar).direction === "rtl") ratio = 1 - ratio;
      ratio = Math.max(0, Math.min(1, ratio));
      const t = ratio * dur;
      setSegments((segs) => {
        const k = draggingRef.current;
        const next = segs.map((s) => ({ ...s }));
        const lo = next[k].start + 0.4, hi = next[k + 1].end - 0.4;
        const nt = Math.max(lo, Math.min(hi, t));
        next[k].end = nt; next[k + 1].start = nt;
        return next;
      });
    };
    const up = () => {
      draggingRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      persist(segsRef.current);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // نقر الخط الزمني → قفز بالفيديو لذلك الوقت (RTL-aware).
  const seekBar = (e) => {
    const bar = barRef.current, v = videoRef.current; if (!bar || !v) return;
    const rect = bar.getBoundingClientRect();
    let ratio = (e.clientX - rect.left) / rect.width;
    if (getComputedStyle(bar).direction === "rtl") ratio = 1 - ratio;
    v.currentTime = Math.max(0, Math.min(dur, ratio * dur));
  };

  const goEditor = async () => {
    setBusy("editor");
    try {
      await persist(segments);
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
      await persist(segments);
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
          <p style={{ color: "var(--text-secondary)" }}>جاري تحضير المقطع… (تنزيل اللقطة، قد يأخذ دقيقة)</p>
        </div>
      </div>
    );
  }

  const rawSrc = `/api/podcast/file?id=${id}&name=${state?.rawFile || `seg_${clipId}.mp4`}`;
  const hasSwitch = (segments?.length || 0) > 1;

  return (
    <div style={{ minHeight: "100vh", padding: "24px", maxWidth: "960px", margin: "0 auto" }}>
      <div style={{ marginBottom: "16px" }}>
        <Link href={`/podcast/${id}`} style={{ color: "var(--text-secondary)", fontSize: "13px" }}>← رجوع للمقاطع</Link>
        <h1 style={{ fontSize: "22px", fontWeight: 800, marginTop: "6px" }}>🎬 معاينة وضبط التأطير</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px" }}>
          {hasSwitch ? "الكادر يلاحق المتكلم — اسحب نقاط التبديل لضبطها (المعاينة فورية)، أو اضغط مقطعاً لتبديل المتحدث." : "لقطة بمتحدث واحد — كادر ثابت عليه."}
        </p>
      </div>

      {err && <div style={{ padding: "12px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "10px", color: "#ef4444", marginBottom: "14px", fontSize: "13px" }}>⚠ {err}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,280px) 1fr", gap: "20px", alignItems: "start" }}>
        {/* مشغّل بقصّ CSS فوري */}
        <div ref={cropRef} style={{ position: "relative", width: "100%", aspectRatio: "9/16", background: "#000", borderRadius: "14px", overflow: "hidden" }}>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video ref={videoRef} src={rawSrc} controls playsInline
            style={{ position: "absolute", maxWidth: "none" }} />
        </div>

        {/* الضبط */}
        <div>
          {hasSwitch && (
            <div style={{ display: "flex", gap: "14px", marginBottom: "10px", flexWrap: "wrap" }}>
              {sides.map((sd, i) => (
                <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--text-secondary)" }}>
                  <span style={{ width: "12px", height: "12px", borderRadius: "3px", background: sd.color }} />
                  المتحدث {sd.label}
                </span>
              ))}
            </div>
          )}

          {hasSwitch ? (
            <>
              {/* الخط الزمني: ألوان المتحدثين (عرض فقط) + مقابض سحب لنقاط التبديل
                  + النقر يقفز بالفيديو. لا تبديل متحدث بالنقر (auto يحدّده). */}
              <div ref={barRef} dir="rtl" onClick={seekBar} style={{ position: "relative", height: "54px", borderRadius: "10px", overflow: "hidden", background: "var(--bg-tertiary)", userSelect: "none", touchAction: "none", cursor: "pointer" }}>
                {segments.map((s, i) => {
                  const leftPct = (s.start / dur) * 100, wPct = ((s.end - s.start) / dur) * 100;
                  return (
                    <div key={i} style={{ position: "absolute", top: 0, bottom: 0, right: `${leftPct}%`, width: `${wPct}%`,
                      background: colorOf(s.centerX), opacity: 0.9, pointerEvents: "none",
                      display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: "11px", fontWeight: 700 }}>
                      {fmt(s.end - s.start)}
                    </div>
                  );
                })}
                {segments.slice(0, -1).map((s, i) => (
                  <div key={`h${i}`} onPointerDown={onHandleDown(i)} onClick={(e) => e.stopPropagation()}
                    style={{ position: "absolute", top: "-3px", bottom: "-3px", right: `calc(${(s.end / dur) * 100}% - 8px)`, width: "16px", cursor: "ew-resize", zIndex: 5, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <div style={{ width: "4px", height: "100%", background: "#fff", borderRadius: "2px", boxShadow: "0 0 0 1px rgba(0,0,0,0.4)" }} />
                  </div>
                ))}
                <div style={{ position: "absolute", top: 0, bottom: 0, right: `${(playhead / dur) * 100}%`, width: "2px", background: "#fff", pointerEvents: "none", opacity: 0.9 }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-tertiary)", marginTop: "4px" }}>
                <span>0:00</span><span>{fmt(dur)}</span>
              </div>
              <p style={{ fontSize: "11.5px", color: "var(--text-tertiary)", marginTop: "8px", lineHeight: 1.6 }}>
                💡 التأطير تلقائي — اسحب الخط الأبيض يمين/يسار لتعديل متى يبدّل الكادر (فوري). النقر يقفز بالفيديو.
              </p>
            </>
          ) : (
            <div style={{ padding: "16px", background: "var(--bg-tertiary)", borderRadius: "10px", fontSize: "13px", color: "var(--text-secondary)" }}>
              لا توجد نقاط تبديل (متحدث واحد) — الكادر ثابت عليه.
            </div>
          )}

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
