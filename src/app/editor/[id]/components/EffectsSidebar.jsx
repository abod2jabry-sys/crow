      "use client";
import { memo, useState, useEffect, useRef } from "react";
import { LOTTIE_CATALOG, searchLottie } from "@/lib/lottie-catalog";

const GRADIENT_PRESETS = [
  { id: "black",        label: "أسود" },
  { id: "gray",         label: "رصاصي" },
  { id: "blue",         label: "أزرق" },
  { id: "blue-light",   label: "أزرق فاتح" },
  { id: "yellow",       label: "أصفر" },
  { id: "yellow-light", label: "أصفر فاتح" },
];

function EffectsSidebar({ effectsSettings, setEffectsSettings, backgroundOverlay, setBackgroundOverlay, project, projectId, toast }) {
  const es = effectsSettings || {};
  const update = (key, value) => setEffectsSettings(prev => ({ ...prev, [key]: value }));
  const bg = backgroundOverlay || { enabled: true, gradientId: "black" };
  const pickGradient = (gradientId) => setBackgroundOverlay({ enabled: !!gradientId, gradientId });

  const [generatingIcons, setGeneratingIcons] = useState(false);

  // م١١: حالة تحسين الصوت الاحترافي (resemble-enhance) — مهمة خلفية + طابور.
  const [resembleState, setResembleState] = useState(null); // { status, message, position }
  const resemblePoll = useRef(null);
  const pollResemble = async () => {
    try {
      const r = await fetch(`/api/project/enhance-resemble?id=${projectId}`);
      const d = await r.json();
      setResembleState(d.status || null);
      const st = d.status?.status;
      if (st === "done" || st === "error" || st === "idle") {
        if (resemblePoll.current) { clearInterval(resemblePoll.current); resemblePoll.current = null; }
        if (st === "done") toast.success("تم تحسين الصوت الاحترافي ✓");
        if (st === "error") toast.error("فشل التحسين: " + (d.status?.message || ""));
      }
    } catch {}
  };
  useEffect(() => () => { if (resemblePoll.current) clearInterval(resemblePoll.current); }, []);
  const startResemble = async () => {
    try {
      setResembleState({ status: "running", message: "يبدأ…" });
      const r = await fetch("/api/project/enhance-resemble", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const d = await r.json();
      if (d.error) { toast.error(d.error); setResembleState(null); return; }
      setResembleState(d.status || { status: "running" });
      if (!resemblePoll.current) resemblePoll.current = setInterval(pollResemble, 3000);
    } catch (e) { toast.error("تعذّر بدء التحسين"); setResembleState(null); }
  };
  const resembleBusy = resembleState?.status === "running" || resembleState?.status === "queued";

  const [iconSearchOpen, setIconSearchOpen] = useState(false);
  const [iconSearch, setIconSearch] = useState("");
  const [pickingForWord, setPickingForWord] = useState(""); // word user types, then picks icon for

  // Generate animated-icon suggestions from AI (replaces the old unicode-emoji endpoint).
  // Output shape stays the same (emojiList), so downstream video rendering is unchanged.
  const generateIcons = async () => {
    setGeneratingIcons(true);
    try {
      const res = await fetch("/api/project/generate-lottie-icons", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const data = await res.json();
      if (data.error) { toast.error(data.error); setGeneratingIcons(false); return; }
      if (data.emojiList?.length > 0) {
        update("emojiList", data.emojiList);
        toast.success(`تم توليد ${data.emojiList.length} أيقونة!`);
      } else {
        toast.warning("ما لقيت كلمات مناسبة للأيقونات");
      }
    } catch (e) {
      toast.error("فشل: " + e.message);
    }
    setGeneratingIcons(false);
  };

  // Manual pick: user types a word, then clicks an icon from the catalog.
  const addManualIcon = (word, catalogEntry) => {
    if (!word.trim()) return;
    const existing = Array.isArray(es.emojiList) ? es.emojiList : [];
    update("emojiList", [...existing, {
      word: word.trim(),
      slug: catalogEntry.slug,
      lottieUrl: catalogEntry.url,
      label_ar: catalogEntry.label_ar,
      captionIndex: 0,
    }]);
    setIconSearchOpen(false);
    setIconSearch("");
    setPickingForWord("");
    toast.success(`أضيفت ${catalogEntry.label_ar} على "${word}"`);
  };

  const filteredCatalog = searchLottie(iconSearch);

  // audioEnhance default = true (applied automatically on upload); toggle lets user disable it.
  const audioEnhance = es.audioEnhance !== false;

  return (
    <div style={{ padding: "4px 0" }}>

            {/* === Animated Icons (Lottie) === */}
      <details className="sidebar-accordion acc-green" open>
        <summary>✨ أيقونات متحركة (Lottie)</summary>
        <div className="accordion-content">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <div>
              <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0" }}>
                أيقونات Lottie متحركة فوق الكابشن (بدل الإيموجي)
              </p>
            </div>
            <label style={{ position: "relative", width: "36px", height: "20px", cursor: "pointer" }}>
              <input type="checkbox" checked={es.emoji || false} onChange={(e) => update("emoji", e.target.checked)}
                style={{ opacity: 0, width: 0, height: 0 }} />
              <span style={{ position: "absolute", inset: 0, borderRadius: "10px", background: es.emoji ? "#f59e0b" : "rgba(255,255,255,0.15)", transition: "0.2s" }}>
                <span style={{ position: "absolute", top: "2px", left: es.emoji ? "18px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "0.2s" }} />
              </span>
            </label>
          </div>
          {es.emoji && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <button className="btn btn-sm" disabled={generatingIcons}
                style={{ width: "100%", fontSize: "11px", background: "rgba(245,158,11,0.15)", color: "#f59e0b", border: "1px solid rgba(245,158,11,0.3)" }}
                onClick={generateIcons}>
                {generatingIcons ? "⏳ جاري التحليل..." : "🤖 AI يختار الأيقونات تلقائياً"}
              </button>

              <button className="btn btn-sm btn-secondary" style={{ width: "100%", fontSize: "11px" }}
                onClick={() => setIconSearchOpen(v => !v)}>
                {iconSearchOpen ? "✕ إغلاق" : "➕ إضافة أيقونة يدوياً"}
              </button>

              {iconSearchOpen && (
                <div style={{ padding: "8px", background: "rgba(0,0,0,0.2)", borderRadius: "6px" }}>
                  <input type="text" placeholder="اكتب الكلمة اللي تبي تربط فيها الأيقونة..."
                    value={pickingForWord} onChange={e => setPickingForWord(e.target.value)}
                    style={{ width: "100%", fontSize: "11px", padding: "6px", borderRadius: "4px", border: "1px solid var(--border)", background: "var(--bg-primary)", color: "#fff", marginBottom: "6px" }} />
                  <input type="text" placeholder="ابحث في الأيقونات (نار، قلب، نجمة...)"
                    value={iconSearch} onChange={e => setIconSearch(e.target.value)}
                    style={{ width: "100%", fontSize: "11px", padding: "6px", borderRadius: "4px", border: "1px solid var(--border)", background: "var(--bg-primary)", color: "#fff", marginBottom: "6px" }} />
                  <div style={{ maxHeight: "160px", overflowY: "auto", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(80px, 1fr))", gap: "4px" }}>
                    {filteredCatalog.map(entry => (
                      <button key={entry.slug} className="btn btn-sm" title={entry.label_ar}
                        onClick={() => {
                          if (!pickingForWord.trim()) { toast.warning("اكتب الكلمة أولاً"); return; }
                          addManualIcon(pickingForWord, entry);
                        }}
                        style={{ fontSize: "9px", padding: "4px", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#ccc", cursor: "pointer" }}>
                        {entry.label_ar}
                      </button>
                    ))}
                    {filteredCatalog.length === 0 && (
                      <span style={{ gridColumn: "1/-1", fontSize: "10px", color: "var(--text-tertiary)", textAlign: "center", padding: "10px" }}>
                        ما في أيقونة تطابق "{iconSearch}"
                      </span>
                    )}
                  </div>
                </div>
              )}

              {es.emojiList?.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "4px" }}>
                  {es.emojiList.map((item, i) => {
                    const isLottie = !!item.lottieUrl;
                    const pillLabel = isLottie ? `✨ ${item.label_ar || item.slug || ""} · ${item.word}` : `${item.emoji} ${item.word}`;
                    return (
                      <span key={i} style={{ background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.2)", borderRadius: "6px", padding: "2px 6px", fontSize: "12px", cursor: "pointer" }}
                        onClick={() => {
                          const newList = es.emojiList.filter((_, j) => j !== i);
                          update("emojiList", newList);
                        }}
                        title="اضغط للحذف">
                        {pillLabel}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </details>

            {/* === Background Blur === */}
      <details className="sidebar-accordion acc-purple">
        <summary>🌫️ Background Blur</summary>
        <div className="accordion-content">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <div>
              <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0" }}>بلور الخلفية مع إبقاء المتكلم واضح</p>
            </div>
            <label style={{ position: "relative", width: "36px", height: "20px", cursor: "pointer" }}>
              <input type="checkbox" checked={es.bgBlur || false} onChange={(e) => update("bgBlur", e.target.checked)}
                style={{ opacity: 0, width: 0, height: 0 }} />
              <span style={{ position: "absolute", inset: 0, borderRadius: "10px", background: es.bgBlur ? "#8b5cf6" : "rgba(255,255,255,0.15)", transition: "0.2s" }}>
                <span style={{ position: "absolute", top: "2px", left: es.bgBlur ? "18px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "0.2s" }} />
              </span>
            </label>
          </div>
          {es.bgBlur && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
                  <span>درجة البلور</span><span>{es.blurAmount || 8}px</span>
                </div>
                <input type="range" min="1" max="25" step="1" value={es.blurAmount || 8}
                  onChange={(e) => update("blurAmount", parseInt(e.target.value))}
                  style={{ width: "100%", accentColor: "#8b5cf6", height: "3px" }} />
              </div>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
                  <span>حجم المنطقة الواضحة</span><span>{es.clearZoneSize || 60}%</span>
                </div>
                <input type="range" min="30" max="90" step="5" value={es.clearZoneSize || 60}
                  onChange={(e) => update("clearZoneSize", parseInt(e.target.value))}
                  style={{ width: "100%", accentColor: "#8b5cf6", height: "3px" }} />
              </div>
              <div style={{ position: "relative", width: "100%", height: "60px", borderRadius: "6px", overflow: "hidden", background: "#1a1a2e" }}>
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)", filter: `blur(${(es.blurAmount || 8) / 3}px)` }} />
                <div style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)", width: `${es.clearZoneSize || 60}%`, height: "80%", background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)", borderRadius: "50%", border: "1px solid rgba(255,255,255,0.3)" }} />
                <div style={{ position: "absolute", bottom: "2px", right: "4px", fontSize: "7px", color: "rgba(255,255,255,0.5)" }}>معاينة المنطقة الواضحة</div>
              </div>
            </div>
          )}
        </div>
      </details>

      {/* === Auto Zoom === */}
      <details className="sidebar-accordion acc-blue">
        <summary>🔍 Auto Zoom</summary>
        <div className="accordion-content">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <div>
              <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0" }}>تكبير تلقائي عند اللحظات المهمة</p>
            </div>
            <label style={{ position: "relative", width: "36px", height: "20px", cursor: "pointer" }}>
              <input type="checkbox" checked={es.autoZoom || false} onChange={(e) => update("autoZoom", e.target.checked)}
                style={{ opacity: 0, width: 0, height: 0 }} />
              <span style={{ position: "absolute", inset: 0, borderRadius: "10px", background: es.autoZoom ? "var(--accent)" : "rgba(255,255,255,0.15)", transition: "0.2s" }}>
                <span style={{ position: "absolute", top: "2px", left: es.autoZoom ? "18px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "0.2s" }} />
              </span>
            </label>
          </div>
          {es.autoZoom && (
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
                  <span>قوة الزوم</span><span>{es.zoomIntensity?.toFixed(1) || "1.2"}x</span>
                </div>
                <input type="range" min="1.05" max="1.5" step="0.05" value={es.zoomIntensity || 1.2}
                  onChange={(e) => update("zoomIntensity", parseFloat(e.target.value))}
                  style={{ width: "100%", accentColor: "var(--accent)", height: "3px" }} />
              </div>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
                  <span>سرعة الحركة</span><span>{es.zoomSpeed || 2}s</span>
                </div>
                <input type="range" min="0.5" max="5" step="0.5" value={es.zoomSpeed || 2}
                  onChange={(e) => update("zoomSpeed", parseFloat(e.target.value))}
                  style={{ width: "100%", accentColor: "var(--accent)", height: "3px" }} />
              </div>
            </div>
          )}
        </div>
      </details>

            {/* === Background gradient (auto-enabled, default = black) === */}
      <details className="sidebar-accordion acc-pink">
        <summary>🖼️ خلفية فوق الفيديو</summary>
        <div className="accordion-content">
          <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0 0 8px" }}>تدرّج فوق الفيديو طول المقطع — الفيديو يبان من الأجزاء الشفافة</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
            <button
              onClick={() => pickGradient(null)}
              style={{
                aspectRatio: "9/16", borderRadius: "6px", cursor: "pointer",
                background: "linear-gradient(135deg, rgba(255,255,255,0.05), rgba(255,255,255,0.02))",
                border: !bg.enabled || !bg.gradientId ? "2px solid var(--accent)" : "1px solid var(--border)",
                color: "var(--text-tertiary)", fontSize: "10px",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}
            >بدون</button>
            {GRADIENT_PRESETS.map(g => (
              <button
                key={g.id}
                onClick={() => pickGradient(g.id)}
                title={g.label}
                style={{
                  aspectRatio: "9/16", borderRadius: "6px", cursor: "pointer",
                  backgroundImage: `url(/backgrounds/${g.id}.png)`,
                  backgroundSize: "cover", backgroundPosition: "center",
                  backgroundColor: "#1a1a1a",
                  border: bg.enabled && bg.gradientId === g.id ? "2px solid var(--accent)" : "1px solid var(--border)",
                  padding: 0, position: "relative", overflow: "hidden",
                }}
              >
                <span style={{ position: "absolute", bottom: 0, left: 0, right: 0, fontSize: "9px", padding: "2px", background: "rgba(0,0,0,0.55)", color: "#fff" }}>{g.label}</span>
              </button>
            ))}
          </div>
        </div>
      </details>

            {/* === Audio Enhancement === */}
      <details className="sidebar-accordion acc-teal">
        <summary>🎙 تحسين الصوت (تلقائي)</summary>
        <div className="accordion-content">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
            <div>
              <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0" }}>
                يرفع الصوت الواطي + يشيل الضوضاء + يحوّل المونو للستيريو
              </p>
            </div>
            <label style={{ position: "relative", width: "36px", height: "20px", cursor: "pointer" }}>
              <input type="checkbox" checked={audioEnhance} onChange={(e) => update("audioEnhance", e.target.checked)}
                style={{ opacity: 0, width: 0, height: 0 }} />
              <span style={{ position: "absolute", inset: 0, borderRadius: "10px", background: audioEnhance ? "#10b981" : "rgba(255,255,255,0.15)", transition: "0.2s" }}>
                <span style={{ position: "absolute", top: "2px", left: audioEnhance ? "18px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "0.2s" }} />
              </span>
            </label>
          </div>
          <p style={{ fontSize: "9px", color: "var(--text-tertiary)", margin: "4px 0 0" }}>
            {audioEnhance ? "✅ يطبّق فلتر ffmpeg (highpass + loudnorm + compressor) عند الرندر" : "❌ معطّل — الصوت الأصلي من الكاميرا بدون أي معالجة"}
          </p>

          {/* م١١: تحسين احترافي (AI) — resemble-enhance، يدوي وأقوى. مهمة
              خلفية على الـ GPU مع طابور؛ يكتب enhanced_audio.wav المحسّن. */}
          <div style={{ marginTop: "10px", paddingTop: "10px", borderTop: "1px solid var(--border)" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: "#a78bfa", marginBottom: "2px" }}>
              ✨ تحسين احترافي (AI)
            </div>
            <p style={{ fontSize: "9px", color: "var(--text-tertiary)", margin: "0 0 6px" }}>
              معالجة عميقة بـ resemble-enhance (إزالة ضوضاء + استعادة وضوح). أبطأ — يشتغل بالخلفية.
            </p>
            <button
              onClick={startResemble}
              disabled={resembleBusy}
              style={{
                width: "100%", fontSize: "11px", fontWeight: 700, padding: "7px",
                borderRadius: "6px", cursor: resembleBusy ? "default" : "pointer",
                background: resembleBusy ? "rgba(167,139,250,0.15)" : "#7c3aed",
                color: resembleBusy ? "#a78bfa" : "#fff", border: "none",
              }}
            >
              {resembleBusy
                ? (resembleState?.status === "queued" ? `⏳ بالطابور — ترتيبك ${resembleState?.position ?? ""}` : "⏳ جاري التحسين…")
                : "تحسين الصوت احترافياً"}
            </button>
            {resembleState?.message && (
              <p style={{ fontSize: "9px", color: resembleState.status === "error" ? "#f87171" : resembleState.status === "done" ? "#34d399" : "var(--text-tertiary)", margin: "5px 0 0", textAlign: "center" }}>
                {resembleState.message}
              </p>
            )}
          </div>
        </div>
      </details>

          </div>
  );
}

export default memo(EffectsSidebar);
