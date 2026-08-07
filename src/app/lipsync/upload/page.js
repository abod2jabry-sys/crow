"use client";
// صفحة إدخال اللبسنق: تسجيل/رفع صوت + رفع فيديو فيه وجه → ingest → /lipsync/<id>.
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CREDIT_COSTS, ensureCredits, refreshCredits } from "@/lib/credits-client";

// تكلفة اللبسنق بالكردت: ٣٥ كردت لكل دقيقة صوت (بحد أدنى دقيقة).
function creditCost(sec) {
  if (!sec) return CREDIT_COSTS.lipsyncPerMin;
  return CREDIT_COSTS.lipsyncPerMin * Math.max(1, Math.ceil(sec / 60));
}

// تقدير تكلفة latentsync: حتى ٤٠ث = $0.20، وبعدها $0.005/ثانية.
function estimateCost(sec) {
  if (!sec) return null;
  return sec <= 40 ? 0.2 : sec * 0.005;
}
function fmtDur(sec) {
  if (!sec) return "";
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return m ? `${m}:${String(s).padStart(2, "0")}` : `${s}ث`;
}

export default function LipsyncUploadPage() {
  const router = useRouter();
  const [audioBlob, setAudioBlob] = useState(null);
  const [audioName, setAudioName] = useState("");
  const [audioDur, setAudioDur] = useState(0);
  const [audioUrl, setAudioUrl] = useState(null);
  const [videoFile, setVideoFile] = useState(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const mediaRec = useRef(null);
  const chunks = useRef([]);
  const audioInputRef = useRef(null);
  const videoInputRef = useRef(null);

  const measureAudio = (blob) => new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = new Audio();
    a.preload = "metadata";
    a.onloadedmetadata = () => { resolve(a.duration || 0); };
    a.onerror = () => { resolve(0); };
    a.src = url;
  });

  const applyAudio = async (blob, name) => {
    setAudioBlob(blob); setAudioName(name);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(URL.createObjectURL(blob));
    setAudioDur(await measureAudio(blob));
  };

  const startRec = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks.current = [];
      const mr = new MediaRecorder(stream);
      mr.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      mr.onstop = async () => {
        const blob = new Blob(chunks.current, { type: "audio/webm" });
        stream.getTracks().forEach((t) => t.stop());
        await applyAudio(blob, "تسجيل.webm");
      };
      mr.start();
      mediaRec.current = mr;
      setRecording(true);
    } catch (e) { setError("تعذّر الوصول للمايك: " + e.message); }
  };
  const stopRec = () => { mediaRec.current?.stop(); setRecording(false); };

  const submit = async () => {
    if (!audioBlob) { setError("سجّل أو ارفع الصوت أولاً"); return; }
    if (!videoFile) { setError("ارفع فيديو فيه وجهك"); return; }
    // فحص كفاية الرصيد قبل البدء — الخصم الفعلي على السيرفر في /api/lipsync/ingest.
    const needed = creditCost(audioDur);
    const credit = await ensureCredits(needed);
    if (!credit.ok) { setError(`رصيد الكردت غير كافٍ — يحتاج ${needed} كردت.`); return; }
    setBusy(true); setError(null);
    try {
      const fd = new FormData();
      const ext = (audioName.split(".").pop() || "webm").toLowerCase();
      fd.append("audio", audioBlob, `audio.${ext}`);
      fd.append("video", videoFile, videoFile.name);
      const res = await fetch("/api/lipsync/ingest", { method: "POST", body: fd });
      const data = await res.json();
      refreshCredits();
      if (data.error || !data.lipsyncId) throw new Error(data.error || "فشل بدء المعالجة");
      router.push(`/lipsync/${data.lipsyncId}`);
    } catch (e) { setError(e.message); setBusy(false); }
  };

  const cost = estimateCost(audioDur);
  const card = { background: "var(--bg-secondary)", border: "1px solid var(--border)", borderRadius: "16px", padding: "20px", marginBottom: "18px" };
  const label = { fontSize: "14px", fontWeight: 700, display: "block", marginBottom: "10px" };

  return (
    <div style={{ minHeight: "100vh", padding: "48px 24px", maxWidth: "720px", margin: "0 auto" }}>
      <div style={{ textAlign: "center", marginBottom: "32px" }}>
        <div style={{ fontSize: "44px", marginBottom: "8px" }}>🎤 → 🗣️</div>
        <h1 style={{ fontSize: "30px", fontWeight: 800, marginBottom: "8px" }}>لبسنق — صوّتك على فيديوك</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "15px", lineHeight: 1.7 }}>
          ما تبي تصوّر نفسك وأنت تتكلم؟ <b>سجّل صوتك</b> وارفع <b>فيديو فيه وجهك</b> — نركّب الصوت على الوجه ونزامن الشفايف، جاهز للمونتاج.
        </p>
      </div>

      {error && (
        <div style={{ padding: "12px 16px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "10px", color: "#ef4444", marginBottom: "16px", fontSize: "14px" }}>
          ⚠ {error}
        </div>
      )}

      {/* الصوت */}
      <div style={card}>
        <label style={label}>🎙️ الصوت</label>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
          {!recording ? (
            <button onClick={startRec} disabled={busy} className="btn" style={{ padding: "11px 18px", fontWeight: 700, border: "1px solid var(--border)", borderRadius: "10px" }}>● تسجيل بالمايك</button>
          ) : (
            <button onClick={stopRec} className="btn" style={{ padding: "11px 18px", fontWeight: 700, background: "#ef4444", color: "#fff", borderRadius: "10px" }}>■ إيقاف التسجيل</button>
          )}
          <span style={{ color: "var(--text-tertiary)", fontSize: "13px" }}>أو</span>
          <button onClick={() => audioInputRef.current?.click()} disabled={busy} className="btn" style={{ padding: "11px 18px", fontWeight: 700, border: "1px solid var(--border)", borderRadius: "10px" }}>📁 رفع ملف صوتي</button>
          <input ref={audioInputRef} type="file" accept="audio/*" style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) applyAudio(f, f.name); }} />
        </div>
        {audioBlob && (
          <div style={{ marginTop: "12px" }}>
            <audio src={audioUrl} controls style={{ width: "100%" }} />
            <div style={{ fontSize: "12.5px", color: "var(--text-secondary)", marginTop: "6px" }}>
              {audioName} · المدّة ≈ {fmtDur(audioDur)}
            </div>
          </div>
        )}
      </div>

      {/* الفيديو */}
      <div style={card}>
        <label style={label}>🎬 الفيديو (وجه واضح يتحرّك)</label>
        <button onClick={() => videoInputRef.current?.click()} disabled={busy} className="btn" style={{ padding: "11px 18px", fontWeight: 700, border: "1px solid var(--border)", borderRadius: "10px" }}>📁 رفع فيديو</button>
        <input ref={videoInputRef} type="file" accept="video/*" style={{ display: "none" }}
          onChange={(e) => setVideoFile(e.target.files?.[0] || null)} />
        {videoFile && (
          <div style={{ fontSize: "12.5px", color: "var(--text-secondary)", marginTop: "8px" }}>
            ✓ {videoFile.name} · {(videoFile.size / (1024 * 1024)).toFixed(0)}MB
          </div>
        )}
        {videoFile && videoFile.size > 200 * 1024 * 1024 && (
          <div style={{ fontSize: "12.5px", color: "#f59e0b", marginTop: "6px", lineHeight: 1.6 }}>
            ⚠ ملف كبير — رفعه بياخذ وقت طويل. يكفي مقطع قصير بطول صوتك.
          </div>
        )}
        <div style={{ fontSize: "12px", color: "var(--text-tertiary)", marginTop: "8px", lineHeight: 1.6 }}>
          نصيحة: وجه واضح، إضاءة جيدة، شخص واحد. <b>ارفع مقطع قصير بطول صوتك تقريباً</b> — كل ما طال الفيديو صار الرفع والتوليد أبطأ. لو أقصر من الصوت نكرّره تلقائياً.
        </div>
      </div>

      {/* تقدير التكلفة بالكردت */}
      {cost != null && (
        <div style={{ ...card, background: "rgba(203,213,225,0.06)", border: "1px solid rgba(203,213,225,0.3)" }}>
          <div style={{ fontSize: "13.5px", color: "var(--text-secondary)" }}>
            ⚡ التكلفة: <b style={{ color: "#cbd5e1" }}>{creditCost(audioDur)} كردت</b> (لمدّة ≈ {fmtDur(audioDur)} — {CREDIT_COSTS.lipsyncPerMin} كردت لكل دقيقة)
          </div>
          {audioDur > 300 && (
            <div style={{ fontSize: "12.5px", color: "#f59e0b", marginTop: "6px" }}>⚠ الصوت طويل (أكثر من ٥ دقائق) — قد يأخذ وقتاً وتكلفة أعلى.</div>
          )}
        </div>
      )}

      <button onClick={submit} disabled={busy || !audioBlob || !videoFile} className="btn btn-primary"
        data-credit-cost={creditCost(audioDur)}
        style={{ width: "100%", padding: "14px", fontWeight: 800, fontSize: "16px", borderRadius: "12px", opacity: busy || !audioBlob || !videoFile ? 0.5 : 1 }}>
        {busy ? "⏳ جاري بدء التوليد..." : "🚀 أنشئ اللبسنق"}
      </button>

      <div style={{ textAlign: "center", marginTop: "24px", fontSize: "12px" }}>
        <Link href="/projects" style={{ color: "var(--text-secondary)" }}>← الرجوع للمشاريع</Link>
      </div>
    </div>
  );
}
