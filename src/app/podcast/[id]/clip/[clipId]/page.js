"use client";
// صفحة معاينة وضبط التأطير (P3/P4) — **معاينة CSS فورية**:
// نشغّل المقطع الأفقي الأصلي ونقصّ 9:16 بالـ CSS (نزيح الفيديو أفقياً ليتمركز
// على وجه المتكلم الحالي). الكادر يقفز لحظياً عند حدود التبديل، وأي ضبط للخط
// الزمني ينعكس فوراً بلا إعادة ترميز. الترميز يصير مرة واحدة عند «المحرر»/«التحميل».
// التخطيط: المقاطع الأخرى المقترحة على اليسار (تنقّل سريع) + المحرر على اليمين.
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
function ytId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:v=|youtu\.be\/|\/embed\/|\/shorts\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

export default function ClipReframePage({ params }) {
  const { id, clipId } = use(params);
  const router = useRouter();
  const videoRef = useRef(null);
  const cropRef = useRef(null);
  const barRef = useRef(null);
  const segsRef = useRef([]);
  const [state, setState] = useState(null);
  const [segments, setSegments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);
  const [mode, setMode] = useState("ai");
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [allClips, setAllClips] = useState([]);     // المقاطع الأخرى (sidebar)
  const [podMeta, setPodMeta] = useState(null);

  // لونان ثابتان حسب الجهة (يسار/يمين) — يبقى لونين مهما تعددت المواضع مع الكتات.
  const colorOf = (cx) => (cx < 0.5 ? FACE_COLORS[0] : FACE_COLORS[1]);
  const sides = [];
  if ((segments || []).some((s) => s.centerX < 0.5)) sides.push({ color: FACE_COLORS[0], label: "الأيسر" });
  if ((segments || []).some((s) => s.centerX >= 0.5)) sides.push({ color: FACE_COLORS[1], label: "الأيمن" });
  const dur = state?.clipDuration || 0;
  const mainCX = state?.mainCenterX ?? 0.5;
  segsRef.current = segments;

  // قائمة المقاطع الأخرى للـ sidebar.
  useEffect(() => {
    (async () => {
      try {
        const d = await fetch(`/api/podcast/data?id=${id}`).then((r) => r.json());
        if (!d.error) { setAllClips(d.clips || []); setPodMeta(d.meta || null); }
      } catch {}
    })();
  }, [id]);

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

  const persist = useCallback(async (segs) => {
    try {
      await fetch("/api/podcast/reframe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ podcastId: id, clipId, action: "apply", segments: segs }),
      });
    } catch {}
  }, [id, clipId]);

  // حلقة rAF: قصّ CSS حسب المتكلم الحالي + تحديث المؤشر.
  useEffect(() => {
    if (!state) return;
    let raf;
    const tick = () => {
      const v = videoRef.current, crop = cropRef.current;
      if (v && crop && state.srcW && state.srcH) {
        setPlayhead(v.currentTime || 0);
        const segs = segsRef.current;
        let cx = mainCX;
        if (segs.length) {
          const seg = segs.find((s) => v.currentTime >= s.start && v.currentTime < s.end) || segs[segs.length - 1];
          cx = seg.centerX;
        }
        const ch = crop.clientHeight, cw = crop.clientWidth;
        const vw = ch * (state.srcW / state.srcH);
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

  // أحداث التشغيل.
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    const onP = () => setIsPlaying(true), onPa = () => setIsPlaying(false);
    v.addEventListener("play", onP); v.addEventListener("pause", onPa);
    return () => { v.removeEventListener("play", onP); v.removeEventListener("pause", onPa); };
  }, [state]);

  const togglePlay = () => { const v = videoRef.current; if (!v) return; v.paused ? v.play() : v.pause(); };
  const toggleMute = () => { const v = videoRef.current; if (!v) return; v.muted = !v.muted; setMuted(v.muted); };

  // ───── سحب حدود التبديل (LTR) ─────
  const draggingRef = useRef(null);
  const onHandleDown = (i) => (e) => {
    e.preventDefault(); e.stopPropagation();
    draggingRef.current = i;
    const move = (ev) => {
      const bar = barRef.current; if (!bar || draggingRef.current == null) return;
      const rect = bar.getBoundingClientRect();
      const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
      let ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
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

  // نقر شريط التبديل أو شريط الفيديو → قفز (LTR).
  const seekFromEvent = (e, ref) => {
    const bar = ref.current, v = videoRef.current; if (!bar || !v) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    v.currentTime = ratio * dur;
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

  const vid = ytId(podMeta?.url);
  const thumb = vid ? `https://img.youtube.com/vi/${vid}/mqdefault.jpg` : null;

  // ───── الشريط الجانبي: المقاطع الأخرى ─────
  const sidebar = (
    <aside style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
      <div style={{ fontSize: "13px", fontWeight: 800, marginBottom: "2px" }}>المقاطع المقترحة</div>
      {allClips.map((c, i) => {
        const active = c.id === clipId;
        return (
          <button key={c.id} onClick={() => { if (!active) router.push(`/podcast/${id}/clip/${c.id}`); }}
            style={{
              display: "flex", gap: "8px", alignItems: "center", textAlign: "right",
              padding: "8px", borderRadius: "10px", cursor: active ? "default" : "pointer",
              background: active ? "rgba(139,92,246,0.15)" : "var(--bg-secondary)",
              border: active ? "1.5px solid var(--accent)" : "1px solid var(--border)",
            }}>
            <div style={{ position: "relative", width: "52px", height: "52px", flexShrink: 0, borderRadius: "8px", overflow: "hidden", background: "#000", display: "flex", alignItems: "center", justifyContent: "center" }}>
              {thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumb} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", opacity: 0.85 }} />
              ) : <span style={{ fontSize: "18px", opacity: 0.5 }}>🎬</span>}
              <span style={{ position: "absolute", bottom: "2px", insetInlineEnd: "2px", fontSize: "9px", fontWeight: 700, padding: "1px 4px", borderRadius: "4px", background: "rgba(0,0,0,0.8)", color: "#fff" }}>{fmt(c.endSec - c.startSec)}</span>
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: "12px", fontWeight: 700, color: active ? "#a78bfa" : "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{i + 1}. {c.title}</div>
              <div style={{ fontSize: "10px", color: "var(--text-tertiary)" }}>🔥 {c.score}</div>
            </div>
          </button>
        );
      })}
    </aside>
  );

  const rawSrc = `/api/podcast/file?id=${id}&name=${state?.rawFile || `seg_${clipId}.mp4`}`;
  const hasSwitch = (segments?.length || 0) > 1;

  return (
    <div style={{ minHeight: "100vh", padding: "24px", maxWidth: "1180px", margin: "0 auto" }}>
      <div style={{ marginBottom: "16px" }}>
        <Link href={`/podcast/${id}`} style={{ color: "var(--text-secondary)", fontSize: "13px" }}>← رجوع للمقاطع</Link>
        <h1 style={{ fontSize: "22px", fontWeight: 800, marginTop: "6px" }}>🎬 معاينة وضبط التأطير</h1>
      </div>

      {err && <div style={{ padding: "12px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "10px", color: "#ef4444", marginBottom: "14px", fontSize: "13px" }}>⚠ {err}</div>}

      {/* RTL: العمود الأول يمين. نضع المحرر أولاً (يمين) والمقاطع ثانياً (يسار). */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 210px", gap: "20px", alignItems: "start" }}>
        {/* يمين: المحرر */}
        {loading ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "50vh" }}>
            <div style={{ textAlign: "center" }}>
              <div className="spinner" style={{ width: 34, height: 34, margin: "0 auto 12px", borderWidth: 3 }} />
              <p style={{ color: "var(--text-secondary)", fontSize: "13px" }}>جاري تحضير المقطع… (قد يأخذ دقيقة)</p>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0,260px) 1fr", gap: "20px", alignItems: "start" }}>
            {/* المشغّل + تحكّم مخصص */}
            <div>
              <div ref={cropRef} style={{ position: "relative", width: "100%", aspectRatio: "9/16", background: "#000", borderRadius: "14px 14px 0 0", overflow: "hidden" }}>
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video ref={videoRef} src={rawSrc} playsInline onClick={togglePlay}
                  style={{ position: "absolute", maxWidth: "none", cursor: "pointer" }} />
              </div>
              {/* تحكّم مخصص (الأصلي مقصوص بسبب القصّ) */}
              <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", background: "var(--bg-tertiary)", borderRadius: "0 0 14px 14px" }}>
                <button onClick={togglePlay} style={{ width: "30px", height: "30px", borderRadius: "50%", border: "none", cursor: "pointer", background: "var(--accent)", color: "#fff", fontSize: "13px", flexShrink: 0 }}>{isPlaying ? "⏸" : "▶"}</button>
                <div onClick={(e) => seekFromEvent(e, { current: e.currentTarget })} style={{ flex: 1, height: "5px", borderRadius: "3px", background: "rgba(255,255,255,0.18)", cursor: "pointer", position: "relative" }}>
                  <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${dur ? (playhead / dur) * 100 : 0}%`, background: "var(--accent)", borderRadius: "3px" }} />
                </div>
                <span style={{ fontSize: "10px", color: "var(--text-secondary)", fontFamily: "monospace", flexShrink: 0 }}>{fmt(playhead)}/{fmt(dur)}</span>
                <button onClick={toggleMute} style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: "15px", flexShrink: 0 }} title={muted ? "تشغيل الصوت" : "كتم"}>{muted ? "🔇" : "🔊"}</button>
              </div>
            </div>

            {/* الضبط */}
            <div>
              <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: 0, marginBottom: "10px" }}>
                {hasSwitch ? "الكادر يلاحق المتكلم تلقائياً — اسحب الخط الأبيض لتعديل متى يبدّل الكادر." : "لقطة بمتحدث واحد — كادر ثابت عليه."}
              </p>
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
                  <div ref={barRef} onClick={(e) => seekFromEvent(e, barRef)} style={{ position: "relative", height: "54px", borderRadius: "10px", overflow: "hidden", background: "var(--bg-tertiary)", userSelect: "none", touchAction: "none", cursor: "pointer" }}>
                    {segments.map((s, i) => {
                      const leftPct = (s.start / dur) * 100, wPct = ((s.end - s.start) / dur) * 100;
                      return (
                        <div key={i} style={{ position: "absolute", top: 0, bottom: 0, left: `${leftPct}%`, width: `${wPct}%`,
                          background: colorOf(s.centerX), opacity: 0.9, pointerEvents: "none",
                          display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: "11px", fontWeight: 700 }}>
                          {fmt(s.end - s.start)}
                        </div>
                      );
                    })}
                    {segments.slice(0, -1).map((s, i) => (
                      <div key={`h${i}`} onPointerDown={onHandleDown(i)}
                        style={{ position: "absolute", top: "-3px", bottom: "-3px", left: `calc(${(s.end / dur) * 100}% - 8px)`, width: "16px", cursor: "ew-resize", zIndex: 5, display: "flex", alignItems: "center", justifyContent: "center" }}>
                        <div style={{ width: "4px", height: "100%", background: "#fff", borderRadius: "2px", boxShadow: "0 0 0 1px rgba(0,0,0,0.4)" }} />
                      </div>
                    ))}
                    <div style={{ position: "absolute", top: 0, bottom: 0, left: `${(playhead / dur) * 100}%`, width: "2px", background: "#fff", pointerEvents: "none", opacity: 0.9 }} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-tertiary)", marginTop: "4px" }}>
                    <span>0:00</span><span>{fmt(dur)}</span>
                  </div>
                  <p style={{ fontSize: "11.5px", color: "var(--text-tertiary)", marginTop: "8px", lineHeight: 1.6 }}>
                    💡 التأطير تلقائي — اسحب الخط الأبيض لتعديل لحظة التبديل (فوري). النقر يقفز بالفيديو.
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
        )}

        {/* يسار: المقاطع الأخرى المقترحة */}
        {sidebar}
      </div>
    </div>
  );
}
