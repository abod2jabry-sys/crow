"use client";
import { memo, useState, useEffect, useRef } from "react";
import { useEditorLang } from "@/lib/editor-i18n";
import HoverFlyout from "./HoverFlyout";
import { CREDIT_COSTS, ensureCredits, refreshCredits } from "@/lib/credits-client";

const GRADIENT_PRESETS = [
  { id: "black",        label: "أسود" },
  { id: "gray",         label: "رصاصي" },
  { id: "blue",         label: "أزرق" },
  { id: "blue-light",   label: "أزرق فاتح" },
  { id: "yellow",       label: "أصفر" },
  { id: "yellow-light", label: "أصفر فاتح" },
];

// خانة مؤثّر بمفتاح تفعيل ظاهر فوراً (بلا سهم يخفيه) + قائمة تخصيص تنبثق على
// يسار الخانة عند مرور الماوس (لا تُنزل المحتوى تحتها) — عبر HoverFlyout المشترك.
function FlyoutField({ icon, title, desc, accent, on, onToggle, children }) {
  const trigger = (
    <div style={{
      background: on ? `${accent}1f` : "rgba(255,255,255,0.02)",
      border: `1px solid ${on ? accent + "55" : "var(--border)"}`,
      borderRadius: "8px", padding: "10px 12px",
      display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px",
      transition: "background 0.15s, border-color 0.15s",
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: "13px", fontWeight: 700, color: on ? accent : "var(--text-secondary)", display: "flex", alignItems: "center", gap: "6px" }}>
          <span>{icon}</span><span>{title}</span>
        </div>
        <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "2px 0 0" }}>{desc}</p>
        {on && (
          <p style={{ fontSize: "9px", color: accent, margin: "3px 0 0", opacity: 0.9 }}>⚙️ مرّر للتخصيص ←</p>
        )}
      </div>
      <label style={{ position: "relative", width: "36px", height: "20px", cursor: "pointer", flexShrink: 0 }}>
        <input type="checkbox" checked={on} onChange={(e) => onToggle(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
        <span style={{ position: "absolute", inset: 0, borderRadius: "10px", background: on ? accent : "rgba(255,255,255,0.15)", transition: "0.2s" }}>
          <span style={{ position: "absolute", top: "2px", left: on ? "18px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "0.2s" }} />
        </span>
      </label>
    </div>
  );

  return (
    <HoverFlyout
      trigger={trigger} active={on} side="left" accent={accent}
      title={title} icon={icon} rowStyle={{ marginBottom: "8px" }}
    >
      {children}
    </HoverFlyout>
  );
}

function EffectsSidebar({ effectsSettings, setEffectsSettings, backgroundOverlay, setBackgroundOverlay, project, setProject, setVideoKey, projectId, toast }) {
  const es = effectsSettings || {};
  const update = (key, value) => setEffectsSettings(prev => ({ ...prev, [key]: value }));
  const bg = backgroundOverlay || { enabled: true, gradientId: "black" };
  const pickGradient = (gradientId) => setBackgroundOverlay({ enabled: !!gradientId, gradientId });

  // م١١: حالة تحسين الصوت الاحترافي (resemble-enhance) — مهمة خلفية + طابور.
  const { t: tI18n } = useEditorLang();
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
  // فحص الحالة عند فتح اللوحة — بدونه: المستخدم يبدأ التحسين، يتنقّل بالمحرّر
  // أو يعيد فتحه، فيرجع الزر كأن شيئاً لم يكن (والمهمة شغّالة بالخلفية) فيضغط
  // مرة ثانية. وأيضاً لو خلص التحسين وهو برّا اللوحة، تظهر أزرار المقارنة فوراً.
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/project/enhance-resemble?id=${projectId}`);
        const d = await r.json();
        if (cancelled || !d.status) return;
        setResembleState(d.status);
        const st = d.status.status;
        if ((st === "running" || st === "queued") && !resemblePoll.current) {
          resemblePoll.current = setInterval(pollResemble, 3000);
        }
      } catch {}
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => () => { if (resemblePoll.current) clearInterval(resemblePoll.current); }, []);
  const startResemble = async () => {
    try {
      // خصم كردت تحسين الصوت قبل البدء.
      const credit = await ensureCredits(CREDIT_COSTS.audioEnhance);
      if (!credit.ok) { toast.error(`رصيد الكردت غير كافٍ — يحتاج ${CREDIT_COSTS.audioEnhance} كردت.`); return; }
      setResembleState({ status: "running", message: "يبدأ…" });
      const r = await fetch("/api/project/enhance-resemble", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const d = await r.json();
      refreshCredits();
      if (d.error) { toast.error(d.error); setResembleState(null); return; }
      setResembleState(d.status || { status: "running" });
      if (!resemblePoll.current) resemblePoll.current = setInterval(pollResemble, 3000);
    } catch (e) { toast.error("تعذّر بدء التحسين"); setResembleState(null); }
  };
  const resembleBusy = resembleState?.status === "running" || resembleState?.status === "queued";

  // الزمن المنقضي — التحسين على المعالج (بلا GPU) يأخذ دقائق طويلة للفيديو
  // الطويل، وبلا عدّاد يظن المستخدم أن الزر ما اشتغل ويعيد الضغط.
  const [nowTick, setNowTick] = useState(Date.now());
  useEffect(() => {
    if (!resembleBusy) return;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [resembleBusy]);
  const elapsedLabel = (() => {
    const st = resembleState?.startedAt;
    if (!st || !resembleBusy) return "";
    const sec = Math.max(0, Math.floor((nowTick - st) / 1000));
    const m = Math.floor(sec / 60);
    return m > 0 ? `(${m}:${String(sec % 60).padStart(2, "0")})` : `(${sec}ث)`;
  })();

  // ── زر الصوت المحسّن ──
  // المستخدم ما بغى مشغّل «قبل/بعد» منفصل: بغى مفتاحاً يطفيه ويشغّله ويسمع
  // الفرق من **فيديو المعاينة نفسه**. التبديل يغيّر مصدر الفيديو على السيرفر
  // (activeInputPath) فيسري على المعاينة والتصدير معاً.
  const [useEnhanced, setUseEnhanced] = useState(!!project?.useEnhancedAudio);
  useEffect(() => { setUseEnhanced(!!project?.useEnhancedAudio); }, [project?.useEnhancedAudio]);
  const [togglingAudio, setTogglingAudio] = useState(false);
  const hasEnhanced = !!project?.enhancedAudioAt || !!project?.useEnhancedAudio;
  const toggleEnhanced = async (next) => {
    setTogglingAudio(true);
    setUseEnhanced(next);                       // تفاؤلي — الزر يستجيب فوراً
    try {
      const r = await fetch("/api/project/enhance-resemble", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, enabled: next }),
      });
      const d = await r.json();
      if (d.error) { toast.error(d.error); setUseEnhanced(!next); return; }
      if (setProject) setProject((p) => ({ ...p, useEnhancedAudio: next }));
      // إعادة تحميل عنصر الفيديو ليقرأ المصدر الجديد — بلاها يبقى المتصفح
      // على النسخة المخزّنة ولا يُسمع أي فرق.
      if (setVideoKey) setVideoKey(Date.now());
      toast.success(next ? "الصوت المحسّن مفعّل" : "رجعنا للصوت الأصلي");
    } catch {
      toast.error("تعذّر التبديل");
      setUseEnhanced(!next);
    } finally { setTogglingAudio(false); }
  };


  // تحسين ffmpeg التلقائي (es.audioEnhance) يبقى مفعّلاً افتراضياً عند الرندر —
  // أُزيل توغله من الواجهة (طلب المستخدم: اكتفِ بزر تحسين AI).

  return (
    <div style={{ padding: "4px 0" }}>

            {/* الأيقونات المتحركة صارت من تبويب «الإعدادات» فقط (كانت مكرّرة
                هنا كـ Lottie ميتة لا تُرسَم في الفيديو — حُذفت). */}

            {/* === Background Blur === مفتاح ظاهر فوراً + تخصيص ينبثق يسار الخانة */}
      <FlyoutField
        icon="🌫️" title="Background Blur" accent="#cbd5e1"
        desc="بلور الخلفية مع إبقاء المتكلم واضح"
        on={!!es.bgBlur} onToggle={(v) => update("bgBlur", v)}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
              <span>درجة البلور</span><span>{es.blurAmount || 8}px</span>
            </div>
            <input type="range" min="1" max="25" step="1" value={es.blurAmount || 8}
              onChange={(e) => update("blurAmount", parseInt(e.target.value))}
              style={{ width: "100%", accentColor: "#cbd5e1", height: "3px" }} />
          </div>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
              <span>حجم المنطقة الواضحة</span><span>{es.clearZoneSize || 60}%</span>
            </div>
            <input type="range" min="30" max="90" step="5" value={es.clearZoneSize || 60}
              onChange={(e) => update("clearZoneSize", parseInt(e.target.value))}
              style={{ width: "100%", accentColor: "#cbd5e1", height: "3px" }} />
          </div>
          <div style={{ position: "relative", width: "100%", height: "60px", borderRadius: "6px", overflow: "hidden", background: "#1a1a2e" }}>
            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)", filter: `blur(${(es.blurAmount || 8) / 3}px)` }} />
            <div style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)", width: `${es.clearZoneSize || 60}%`, height: "80%", background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)", borderRadius: "50%", border: "1px solid rgba(255,255,255,0.3)" }} />
            <div style={{ position: "absolute", bottom: "2px", right: "4px", fontSize: "7px", color: "rgba(255,255,255,0.5)" }}>معاينة المنطقة الواضحة</div>
          </div>
        </div>
      </FlyoutField>

      {/* === Auto Zoom === */}
      <FlyoutField
        icon="🔍" title="Auto Zoom" accent="#cbd5e1"
        desc="تكبير تلقائي عند اللحظات المهمة"
        on={!!es.autoZoom} onToggle={(v) => update("autoZoom", v)}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
              <span>قوة الزوم</span><span>{es.zoomIntensity?.toFixed(1) || "1.2"}x</span>
            </div>
            <input type="range" min="1.05" max="1.5" step="0.05" value={es.zoomIntensity || 1.2}
              onChange={(e) => update("zoomIntensity", parseFloat(e.target.value))}
              style={{ width: "100%", accentColor: "#cbd5e1", height: "3px" }} />
          </div>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-secondary)" }}>
              <span>سرعة الحركة</span><span>{es.zoomSpeed || 2}s</span>
            </div>
            <input type="range" min="0.5" max="5" step="0.5" value={es.zoomSpeed || 2}
              onChange={(e) => update("zoomSpeed", parseFloat(e.target.value))}
              style={{ width: "100%", accentColor: "#cbd5e1", height: "3px" }} />
          </div>
        </div>
      </FlyoutField>

            {/* === Background gradient (auto-enabled, default = black) === */}
      <details className="sidebar-accordion acc-pink">
        <summary>{tI18n.sections.overlay}</summary>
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

            {/* === تحسين الصوت (AI) === زر صغير ظاهر بلا أكورديون؛ يصير سبنر
                يدور لين يخلص (resemble-enhance، مهمة خلفية على الـ GPU + طابور).
                تحسين ffmpeg التلقائي يبقى مفعّلاً افتراضياً بلا توغل في الواجهة. */}
      <div style={{ marginTop: "6px" }}>
        <button
          onClick={startResemble}
          disabled={resembleBusy}
          data-credit-cost={CREDIT_COSTS.audioEnhance}
          title="معالجة عميقة بـ resemble-enhance: إزالة ضوضاء + استعادة وضوح"
          style={{
            width: "100%", fontSize: "12px", fontWeight: 700, padding: "9px 10px",
            borderRadius: "8px", cursor: resembleBusy ? "default" : "pointer",
            display: "flex", alignItems: "center", justifyContent: "center", gap: "8px",
            background: resembleBusy ? "rgba(45,212,191,0.10)" : "rgba(45,212,191,0.14)",
            color: resembleBusy ? "#7dd3c8" : "#2dd4bf",
            border: "1px solid rgba(45,212,191,0.35)",
          }}
        >
          {resembleBusy ? (
            <>
              <span style={{ width: 13, height: 13, border: "2px solid rgba(45,212,191,0.35)", borderTopColor: "#2dd4bf", borderRadius: "50%", animation: "spin 0.8s linear infinite", display: "inline-block" }} />
              <span>
                {resembleState?.status === "queued"
                  ? `بالطابور — ترتيبك ${resembleState?.position ?? ""}`
                  : `جاري التحسين… ${elapsedLabel}`}
              </span>
            </>
          ) : (
            <span>✨ تحسين الصوت (AI)</span>
          )}
        </button>
        {resembleState?.message && (
          <p style={{ fontSize: "9px", color: resembleState.status === "error" ? "#f87171" : resembleState.status === "done" ? "#34d399" : "var(--text-tertiary)", margin: "5px 0 0", textAlign: "center" }}>
            {resembleState.message}
          </p>
        )}

        {/* مفتاح الصوت المحسّن — يظهر بعد أول تحسين ناجح. */}
        {hasEnhanced && (
          <div style={{ marginTop: "8px", padding: "8px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-secondary)" }}>الصوت المحسّن</div>
              <div style={{ fontSize: "9px", color: "var(--text-tertiary)" }}>
                {useEnhanced ? "شغّل المعاينة تسمعه" : "المعاينة على الصوت الأصلي"}
              </div>
            </div>
            <button
              onClick={() => toggleEnhanced(!useEnhanced)}
              disabled={togglingAudio}
              title="تبديل بين الصوت المحسّن والأصلي — يسري على المعاينة والتصدير"
              style={{
                position: "relative", width: 44, height: 24, flexShrink: 0,
                borderRadius: 12, cursor: togglingAudio ? "default" : "pointer",
                background: useEnhanced ? "#2dd4bf" : "rgba(255,255,255,0.12)",
                border: "1px solid " + (useEnhanced ? "#2dd4bf" : "var(--border)"),
                transition: "background 0.15s",
              }}
            >
              <span style={{
                position: "absolute", top: 2, left: useEnhanced ? 22 : 2,
                width: 18, height: 18, borderRadius: "50%", background: "#fff",
                transition: "left 0.15s",
              }} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(EffectsSidebar);
