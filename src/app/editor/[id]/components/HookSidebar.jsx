"use client";
// م١٢: لوحة «الهوك» — اختيار ستايل افتتاحية الفيديو (اللوك). ٣ خيارات،
// كل واحد بمرجع بصري مصغّر يشرح شكله. أيقونة/إعدادات الهدلاين تظهر فقط
// للوكات التي تحتوي هدلاين (1 و2). اللوك 3 بدون هدلاين.
import { memo, useState } from "react";

const HOOK_LOOKS = [
  {
    id: 1,
    name: "هدلاين + كابشن هوك",
    desc: "الشكل الكلاسيكي — عنوان ثابت أعلى + كابشن الهوك كلمة-بكلمة تحت.",
    hasHeadline: true,
  },
  {
    id: 2,
    name: "سبلت + هدلاين بالنص",
    desc: "المتحدث تحت وفيديو معبّر فوق، والعنوان عند خط تقاطع الفيديوهين. (يستخدم لقطة سبلت في بداية الفيديو.)",
    hasHeadline: true,
  },
  {
    id: 3,
    name: "شاشة سوداء + كلمة بالنص",
    desc: "شاشة سوداء شفافة 45% وكابشن الهوك كلمة-بكلمة كبير في منتصف الشاشة (حتى 7 كلمات) ثم تختفي ويكمل الفيديو. بدون هدلاين.",
    hasHeadline: false,
  },
  {
    id: 4,
    name: "هوك متراكم",
    desc: "زوم-اوت بالبداية + الجملة الأولى تظهر كلمة-بكلمة من تحت لفوق، أسطر محاذاة يمين (الأوسط/السفلي أكبر)، الكلمات المميزة صفراء وممطوطة، وصوت مع كل كلمة. بدون هدلاين.",
    hasHeadline: false,
  },
];

// مرجع بصري مصغّر لكل لوك (تخطيط بسيط يحاكي الشكل).
function LookPreview({ id }) {
  const frame = { position: "relative", width: "100%", aspectRatio: "9/16", background: "linear-gradient(160deg,#2b2b2e,#161618)", borderRadius: "6px", overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)" };
  if (id === 1) {
    return (
      <div style={frame}>
        <div style={{ position: "absolute", top: "12%", left: "10%", right: "10%", height: "12%", background: "rgba(255,255,255,0.9)", borderRadius: "3px" }} />
        <div style={{ position: "absolute", bottom: "14%", left: "22%", right: "22%", height: "7%", background: "#FFD23F", borderRadius: "3px" }} />
      </div>
    );
  }
  if (id === 2) {
    return (
      <div style={frame}>
        <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "50%", background: "rgba(96,165,250,0.35)" }} />
        <div style={{ position: "absolute", top: "44%", left: "12%", right: "12%", height: "10%", background: "#fff", borderRadius: "3px" }} />
        <div style={{ position: "absolute", bottom: "8%", left: "30%", right: "30%", height: "26%", background: "rgba(255,255,255,0.18)", borderRadius: "50% 50% 6px 6px" }} />
      </div>
    );
  }
  if (id === 4) {
    return (
      <div style={frame}>
        {/* lower-third, right-aligned stacked lines; middle bigger; one yellow */}
        <div style={{ position: "absolute", bottom: "28%", right: "14%", width: "60%", height: "5%", background: "rgba(255,255,255,0.85)", borderRadius: "3px" }} />
        <div style={{ position: "absolute", bottom: "20%", right: "14%", width: "72%", height: "7%", background: "#FFD23F", borderRadius: "3px" }} />
        <div style={{ position: "absolute", bottom: "13%", right: "14%", width: "50%", height: "5%", background: "rgba(255,255,255,0.85)", borderRadius: "3px" }} />
      </div>
    );
  }
  return (
    <div style={frame}>
      <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.45)" }} />
      <div style={{ position: "absolute", top: "44%", left: "18%", right: "18%", height: "12%", background: "#fff", borderRadius: "4px" }} />
    </div>
  );
}

function HookSidebar({ hookStyle, setHookStyle, headlineStyle, setHeadlineStyle, headlineYPosition, setHeadlineYPosition, headlineXPosition, setHeadlineXPosition, headlineScale, setHeadlineScale, seekTo, project, setProject, projectId, toast }) {
  // ف٥: حفظ نص العنوان (منقول من الإعدادات).
  const saveHeadline = async (text) => {
    try {
      await fetch("/api/project/update-headline", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, headline: text }),
      });
      if (setProject) setProject((prev) => ({ ...prev, headlines: [text, ...((prev.headlines || []).slice(1))] }));
      toast.success("✅ تم حفظ العنوان");
    } catch (e) { toast.error("❌ " + e.message); }
  };
  const current = HOOK_LOOKS.find((l) => l.id === hookStyle) || HOOK_LOOKS[0];
  const headlines = project?.headlines || [];

  const [fetchingSplit, setFetchingSplit] = useState(false);
  const [enablingHook, setEnablingHook] = useState(false); // بند ٤

  const refreshProject = async () => {
    try { const p = await fetch(`/api/project?id=${projectId}`).then((r) => r.json()); if (setProject) setProject(p); } catch {}
  };

  // هل يوجد سبلت في بداية الهوك أصلاً؟ (customStartTime قريب من 0)
  const hasHookSplit = () =>
    (project?.motionCodes || []).some((m) => m.type === "split" && (m.customStartTime ?? m.originalStartTime ?? 99) <= 0.6);

  // ف١٠: لوك ٢ — جلب فيديو Pexels مناسب لموضوع الهوك ووضعه سبلت ببداية الفيديو
  // (نفس آلية السبلت الحالية). الفيديو العلوي معبّر، المتحدث تحت، الهدلاين عند
  // التقاطع.
  const setupHookSplit = async () => {
    // ف١٣: نبني الاستعلام من العنوان + أول جملة منطوقة (سياق أدق)، ونفعّل
    // smart حتى يحوّله الـ AI لزوايا بصرية معبّرة عن الموضوع بدل لقطات عامة.
    const headline = (project?.headlines?.[0] || "").trim();
    const firstSpoken = (project?.captions?.[0]?.text || "").trim();
    const q = `${headline} ${firstSpoken}`.trim().slice(0, 80);
    if (!q) { toast.error("ما فيه نص للهوك بعد — عالج الفيديو أولاً"); return; }
    setFetchingSplit(true);
    try {
      // ف١٥: احذف سبلت الهوك الموجود أولاً (وإلا upload-broll يرفض الاستبدال
      // لأن اللقطة uploaded:true).
      if (hasHookSplit()) await removeHookSplit();
      const r = await fetch("/api/project/unified-search", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, mode: "video", page: 1, smart: true }),
      });
      const d = await r.json();
      const vid = (d.results || []).find((x) => x.kind === "video");
      if (!vid) { toast.error("ما لقيت فيديو مناسب — جرّب تعدّل العنوان"); setFetchingSplit(false); return; }
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("videoUrl", vid.url);
      fd.append("startTime", "0");
      fd.append("duration", "2");
      fd.append("type", "split");
      const ur = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
      const ud = await ur.json();
      if (ud.error) { toast.error(ud.error); }
      else {
        toast.success("✅ تم جلب فيديو الهوك (سبلت)");
        await refreshProject();
        if (seekTo) { try { seekTo(0, { isOutputTime: true }); } catch { seekTo(0); } }
      }
    } catch (e) { toast.error("فشل جلب فيديو الهوك"); }
    setFetchingSplit(false);
  };

  // ف١١: حذف سبلت الهوك (عند التبديل لِلوك غير ٢).
  const removeHookSplit = async () => {
    const codes = project?.motionCodes || [];
    const idx = codes.findIndex((m) => m.type === "split" && (m.customStartTime ?? m.originalStartTime ?? 99) <= 0.6);
    if (idx < 0) return;
    try {
      await fetch("/api/project/update-broll", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: idx, action: "delete" }),
      });
      await refreshProject();
    } catch {}
  };

  // ف٦: عند اختيار لوك، اقفز لبداية الهوك حتى يظهر التغيير فوراً بالمعاينة.
  // ف١٠: لوك ٢ يجلب فيديو سبلت تلقائياً لو ما فيه واحد بالهوك.
  // ف١١: التبديل لِلوك غير ٢ يحذف سبلت الهوك (ما يضل عالق).
  const selectLook = (id) => {
    setHookStyle(id);
    if (seekTo) { try { seekTo(0, { isOutputTime: true }); } catch { seekTo(0); } }
    if (id === 2 && !hasHookSplit() && !fetchingSplit) setupHookSplit();
    if (id !== 2 && hasHookSplit()) removeHookSplit();
    // اللوك ٤: علّم الكلمات المميزة بالـAI مرة وحدة (يُحفظ) ثم حدّث المشروع.
    if (id === 4) {
      const already = (project?.captions?.[0]?.words || []).some((w) => w.emph);
      if (!already) {
        fetch("/api/project/hook-emphasis", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        }).then((r) => r.json()).then(() => refreshProject()).catch(() => {});
      }
    }
  };

  // ف٥: تحكم موضع/حجم العنوان (منقول من الإعدادات إلى الهوك).
  const ySlider = (label, value, set, min, max, step, fmt) => (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
      <span style={{ fontSize: "10px", color: "var(--text-secondary)", minWidth: "42px" }}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value ?? 0}
        onChange={(e) => set && set(parseFloat(e.target.value))}
        style={{ flex: 1, accentColor: "var(--accent)" }} />
      <span style={{ fontSize: "10px", color: "var(--text-tertiary)", fontFamily: "monospace", minWidth: "34px", textAlign: "right" }}>{fmt(value ?? 0)}</span>
    </div>
  );

  // بند ٤: مشاريع split-broll/broll-only افتراضياً بلا هوك — لكنه قابل للإضافة
  // on-demand: زر يولّد هدلاين ويرفع meta.hookEnabled فيظهر فوراً بالمعاينة والرندر.
  const isOverlayMode = project?.mode === "split-broll" || project?.mode === "broll-only";
  const hookOn = project?.hookEnabled === true ? true
    : project?.hookEnabled === false ? false
    : !!(project?.headlines?.[0]);
  const toggleHook = async (enable) => {
    setEnablingHook(true);
    try {
      const r = await fetch("/api/project/update-headline", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, [enable ? "enableHook" : "disableHook"]: true }),
      });
      const d = await r.json();
      if (d.error) toast.error("❌ " + d.error);
      else {
        toast.success(enable ? "✅ أضفت الهوك — يظهر الآن بالمعاينة والرندر" : "تم إيقاف الهوك");
        await refreshProject();
        if (enable && seekTo) { try { seekTo(0, { isOutputTime: true }); } catch { seekTo(0); } }
      }
    } catch (e) { toast.error("❌ " + e.message); }
    setEnablingHook(false);
  };

  if (isOverlayMode && !hookOn) {
    return (
      <div style={{ padding: "10px" }}>
        <p style={{ fontSize: "12px", color: "var(--text-secondary)", margin: "0 0 10px" }}>
          هذا المشروع ({project?.mode === "broll-only" ? "بيرول كامل" : "سبلت"}) بدون هوك افتراضياً — تقدر تضيفه بضغطة وحدة.
        </p>
        <button
          onClick={() => toggleHook(true)}
          disabled={enablingHook}
          style={{
            width: "100%", fontSize: "12px", fontWeight: 800, padding: "10px",
            borderRadius: "8px", cursor: enablingHook ? "default" : "pointer",
            background: enablingHook ? "rgba(124,58,237,0.15)" : "#7c3aed",
            color: enablingHook ? "#a78bfa" : "#fff", border: "none",
          }}
        >
          {enablingHook ? "⏳ جاري توليد الهوك..." : "➕ أضف هوك للفيديو"}
        </button>
      </div>
    );
  }

  return (
    <div style={{ padding: "10px" }}>
      {isOverlayMode && hookOn && (
        <button
          onClick={() => toggleHook(false)}
          disabled={enablingHook}
          style={{
            width: "100%", fontSize: "11px", fontWeight: 700, padding: "7px", marginBottom: "10px",
            borderRadius: "6px", cursor: "pointer",
            background: "rgba(239,68,68,0.12)", color: "#f87171", border: "1px solid rgba(239,68,68,0.3)",
          }}
        >
          🗑 شِل الهوك (يرجع المشروع بدون هوك)
        </button>
      )}
      <p style={{ fontSize: "12px", color: "var(--text-secondary)", margin: "0 0 10px" }}>
        اختر شكل افتتاحية الفيديو (اللوك). كل لوك له طريقة عرض مختلفة للهوك.
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        {HOOK_LOOKS.map((look) => {
          const on = hookStyle === look.id;
          return (
            <button
              key={look.id}
              onClick={() => selectLook(look.id)}
              style={{
                display: "flex", gap: "10px", alignItems: "stretch", textAlign: "right",
                padding: "8px", borderRadius: "8px", cursor: "pointer",
                background: on ? "rgba(124,58,237,0.12)" : "rgba(255,255,255,0.03)",
                border: on ? "2px solid #7c3aed" : "1px solid var(--border)",
              }}
            >
              <div style={{ width: "54px", flexShrink: 0 }}><LookPreview id={look.id} /></div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: "12px", fontWeight: 800, color: on ? "#a78bfa" : "var(--text-primary)", marginBottom: "3px" }}>
                  {on ? "✓ " : ""}{look.name}
                </div>
                {/* ف١١: حُذف الشرح التفصيلي — يبقى الاسم + المرجع البصري فقط. */}
                {!look.hasHeadline && (
                  <div style={{ fontSize: "9px", color: "#f59e0b", marginTop: "4px" }}>بدون هدلاين</div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* ف١٠: لوك ٢ — زر جلب/تغيير فيديو الهوك (سبلت من Pexels حسب العنوان) */}
      {hookStyle === 2 && (
        <div style={{ marginTop: "12px", padding: "10px", borderRadius: "8px", background: "rgba(96,165,250,0.06)", border: "1px solid rgba(96,165,250,0.25)" }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: "#60a5fa", marginBottom: "4px" }}>🎬 فيديو الهوك (السبلت العلوي)</div>
          <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0 0 8px" }}>
            يبحث في Pexels عن فيديو معبّر حسب العنوان ويحطه سبلت في بداية الفيديو، والمتحدث تحته.
          </p>
          <button
            onClick={setupHookSplit}
            disabled={fetchingSplit}
            style={{
              width: "100%", fontSize: "11px", fontWeight: 700, padding: "7px",
              borderRadius: "6px", cursor: fetchingSplit ? "default" : "pointer",
              background: fetchingSplit ? "rgba(96,165,250,0.15)" : "#3b82f6",
              color: fetchingSplit ? "#60a5fa" : "#fff", border: "none",
            }}
          >
            {fetchingSplit ? "⏳ جاري جلب فيديو الهوك..." : hasHookSplit() ? "🔄 غيّر فيديو الهوك" : "🔍 جِب فيديو للهوك"}
          </button>
        </div>
      )}

      {/* الهدلاين — يظهر فقط للوكات التي تحتوي هدلاين (1 و2) */}
      {current.hasHeadline ? (
        <div style={{ marginTop: "14px", paddingTop: "12px", borderTop: "1px solid var(--border)" }}>
          <div style={{ fontSize: "12px", fontWeight: 800, color: "var(--text-primary)", marginBottom: "6px" }}>
            📰 العنوان (الهدلاين)
          </div>
          {/* ف٥: تحرير نص العنوان + الاقتراحات (منقول من الإعدادات) */}
          <textarea
            id="hook-headline-input"
            className="input"
            defaultValue={headlines[0] || ""}
            placeholder="اكتب العنوان هنا..."
            dir="rtl" rows={2}
            style={{ width: "100%", borderColor: "var(--accent)", fontSize: "14px", fontWeight: 700, resize: "vertical", marginBottom: "6px" }}
          />
          <button className="btn btn-sm btn-primary" style={{ width: "100%", fontSize: "11px", marginBottom: "8px" }}
            onClick={() => saveHeadline(document.getElementById("hook-headline-input").value)}>
            💾 حفظ العنوان
          </button>
          {headlines.length > 1 && (
            <div style={{ marginBottom: "10px" }}>
              <span style={{ fontSize: "10px", color: "var(--text-tertiary)" }}>اقتراحات:</span>
              {headlines.map((hl, i) => (
                <div key={i} onClick={() => { const el = document.getElementById("hook-headline-input"); if (el) el.value = hl; }}
                  style={{ padding: "6px", background: "rgba(201,160,78,0.08)", border: "1px solid rgba(201,160,78,0.2)", borderRadius: "4px", fontSize: "12px", cursor: "pointer", marginTop: "4px" }}>
                  {hl}
                </div>
              ))}
            </div>
          )}
          {/* اختيار ستايل الهدلاين */}
          <div style={{ fontSize: "10px", color: "var(--text-secondary)", marginBottom: "5px" }}>ستايل العنوان</div>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px" }}>
            {[
              { id: "dark", label: "غامق" },
              { id: "light", label: "فاتح" },
              { id: "yellow", label: "أصفر" },
            ].map((s) => (
              <button
                key={s.id}
                onClick={() => setHeadlineStyle && setHeadlineStyle(s.id)}
                style={{
                  fontSize: "10px", padding: "5px 12px", borderRadius: "6px", cursor: "pointer",
                  background: headlineStyle === s.id ? "var(--accent)" : "rgba(255,255,255,0.05)",
                  color: headlineStyle === s.id ? "#000" : "var(--text-secondary)",
                  border: "1px solid var(--border)", fontWeight: 700,
                }}
              >{s.label}</button>
            ))}
          </div>
          {/* ف٥: موضع وحجم العنوان (منقول من الإعدادات) */}
          <div style={{ fontSize: "10px", color: "var(--text-secondary)", marginBottom: "5px" }}>موضع وحجم العنوان</div>
          {ySlider("عمودي", headlineYPosition, setHeadlineYPosition, -50, 50, 1, (v) => `${v.toFixed(0)}%`)}
          {ySlider("أفقي", headlineXPosition, setHeadlineXPosition, -50, 50, 1, (v) => `${v.toFixed(0)}%`)}
          {ySlider("الحجم", headlineScale, setHeadlineScale, 0.5, 2, 0.05, (v) => `${(v * 100).toFixed(0)}%`)}
        </div>
      ) : (
        <p style={{ marginTop: "14px", fontSize: "10px", color: "var(--text-tertiary)", textAlign: "center" }}>
          هذا اللوك بدون هدلاين — الكابشن المركزي يلعب دور الافتتاحية.
        </p>
      )}
    </div>
  );
}

export default memo(HookSidebar);
