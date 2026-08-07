"use client";
// م١٢: لوحة «الهوك» — اختيار ستايل افتتاحية الفيديو (اللوك). ٣ خيارات،
// كل واحد بمرجع بصري مصغّر يشرح شكله. أيقونة/إعدادات الهدلاين تظهر فقط
// للوكات التي تحتوي هدلاين (1 و2). اللوك 3 بدون هدلاين.
import { memo, useState } from "react";
import { buildHookLines, mergeFirstSentence } from "@/lib/accum-hook";
import { CREDIT_COSTS, ensureCredits, refreshCredits } from "@/lib/credits-client";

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
  {
    id: 5,
    name: "الشخص معزول + B-roll",
    desc: "الشخص مقصوص من خلفيته وفوقه لقطة B-roll مناسبة للكلام، والجملة الأولى تظهر كلمة-بكلمة كبيرة فوق الشخص. ينتهي مع نهاية الهوك ويرجع الفيديو طبيعي. بدون هدلاين.",
    hasHeadline: false,
  },
  {
    id: 6,
    name: "تتبّع وجه + كابشن مضيء",
    desc: "لقطة المتحدث تُكبّر وتلاحق وجهه (مسنتر) خلال الهوك، وجملته الأولى تظهر سطرين مضيئين بتوقيت كلامه، وهايلايت رمادي شفاف يُرسم يمين←يسار خلف الكلمة المميزة. مع هدلاين قابل للتعديل.",
    hasHeadline: true,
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
  if (id === 5) {
    return (
      <div style={frame}>
        {/* B-roll خلفية + شخص بالوسط + نص أعلى */}
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(135deg,#3b82f6,#9333ea)" }} />
        <div style={{ position: "absolute", bottom: 0, left: "28%", right: "28%", height: "62%", background: "rgba(0,0,0,0.55)", borderRadius: "44% 44% 0 0" }} />
        <div style={{ position: "absolute", top: "10%", left: "16%", right: "16%", height: "7%", background: "#fff", borderRadius: "3px" }} />
        <div style={{ position: "absolute", top: "19%", left: "26%", right: "26%", height: "6%", background: "#FFD23F", borderRadius: "3px" }} />
      </div>
    );
  }
  if (id === 6) {
    return (
      <div style={frame}>
        {/* وجه مكبّر مسنتر بإطار تتبّع + سطرين مضيئين + شريط رمادي تحت كلمة */}
        <div style={{ position: "absolute", top: "16%", left: "30%", right: "30%", height: "30%", border: "2px solid rgba(255,255,255,0.5)", borderRadius: "8px", boxShadow: "0 0 10px rgba(255,255,255,0.25)" }} />
        <div style={{ position: "absolute", bottom: "26%", left: "16%", right: "16%", height: "6%", background: "#fff", borderRadius: "3px", boxShadow: "0 0 8px rgba(255,255,255,0.7)" }} />
        <div style={{ position: "absolute", bottom: "16%", left: "22%", right: "22%", height: "6%", background: "#fff", borderRadius: "3px", boxShadow: "0 0 8px rgba(255,255,255,0.7)" }} />
        <div style={{ position: "absolute", bottom: "15%", left: "30%", right: "30%", height: "8%", background: "rgba(130,130,130,0.55)", borderRadius: "3px" }} />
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
  const [buildingHook5, setBuildingHook5] = useState(false); // لوك ٥
  const [buildingHook6, setBuildingHook6] = useState(false); // لوك ٦
  const [hook5Query, setHook5Query] = useState(""); // كلمة بحث لقطة الهوك
  const [hook5Results, setHook5Results] = useState([]); // نتائج بحث Pexels للاختيار
  const [searchingHook5, setSearchingHook5] = useState(false);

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
      // مدة لقطة سبلت الهوك = مدة الهوك المنطوق نفسه (حتى نهاية أول جملة، حد أقصى
      // 8 كلمات)، بدل 2ث ثابتة قصيرة. مُقيَّدة 2.5–5ث.
      const hw = (project?.captions?.[0]?.words) || [];
      let hookEnd = 0;
      for (let i = 0; i < Math.min(8, hw.length); i++) {
        const w = hw[i];
        hookEnd = w.globalEnd ?? w.endTime ?? hookEnd;
        if (/[؟?!.؛]$/.test(String(w.text || w.content || "").trim())) break;
      }
      const splitDur = Math.max(2.5, Math.min(5, hookEnd || 4));
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("videoUrl", vid.url);
      fd.append("startTime", "0");
      fd.append("duration", String(splitDur));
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

  // لوك ٥: يبني/يعيد بناء هوك الشخص المعزول. opts:
  //   newBroll: جِب لقطة B-roll جديدة (query مخصص أو auto) — غير ذلك يُعاد استخدام
  //             الموجودة (مثلاً عند تبديل الخط الأبيض فقط، بلا تغيير الخلفية).
  //   outline:  خط أبيض على حدود القص (وإلا يبقى على الحالة الحالية).
  const buildHook5 = async (opts = {}) => {
    // مدة الهوك = نهاية آخر كلمة في الهوك (نفس مصدر النص) + هامش حتى لا تُقطع.
    const hook = buildHookLines(mergeFirstSentence(project?.captions));
    const durationSec = hook ? Math.max(2.5, hook.end + 0.4) : 3.5;
    const outline = opts.outline ?? (project?.hook5?.outline ?? false);
    const firstBuild = !project?.hook5;
    setBuildingHook5(true);
    try {
      const reqBody = { projectId, durationSec, fps: project?.videoInfo?.fps || 30, outline };
      // لقطة مختارة يدوياً من المعرض → استخدمها مباشرة (يعيد الدمج فقط، سريع بالكاش).
      if (opts.brollUrl) {
        reqBody.brollUrl = opts.brollUrl;
      } else if (opts.newBroll || firstBuild) {
        // جلب B-roll تلقائياً (أول بناء أو زر التغيير التلقائي).
        const headline = (project?.headlines?.[0] || "").trim();
        const firstSpoken = (project?.captions?.[0]?.text || "").trim();
        const customQ = (opts.query || "").trim();
        const q = (customQ || `${headline} ${firstSpoken}`).trim().slice(0, 80);
        if (!q) { toast.error("اكتب فكرة للقطة أو عالج الفيديو أولاً"); setBuildingHook5(false); return; }
        const r = await fetch("/api/project/unified-search", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: q, mode: "video", page: 1, smart: !customQ, exact: !!customQ }),
        });
        const d = await r.json();
        const vid = (d.results || []).find((x) => x.kind === "video");
        if (!vid) { toast.error("ما لقيت B-roll مناسب — جرّب فكرة ثانية"); setBuildingHook5(false); return; }
        reqBody.brollUrl = vid.url;
      }
      const cr = await fetch("/api/project/generate-hook-cutout", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqBody),
      });
      const cd = await cr.json();
      if (cd.error) { toast.error("❌ " + cd.error); }
      else {
        toast.success("✅ تم تحديث هوك الشخص المعزول");
        await refreshProject();
        if (seekTo) { try { seekTo(0, { isOutputTime: true }); } catch { seekTo(0); } }
      }
    } catch (e) { toast.error("فشل تحديث هوك الشخص المعزول"); }
    setBuildingHook5(false);
  };

  // لوك ٥: بحث Pexels عن لقطات خلفية للهوك (معرض يختار منه المستخدم لقطة).
  const searchHook5 = async () => {
    const q = (hook5Query || "").trim();
    if (!q) { toast.error("اكتب كلمة بحث للقطة"); return; }
    setSearchingHook5(true);
    try {
      const r = await fetch("/api/project/unified-search", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, mode: "video", page: 1, exact: true }),
      });
      const d = await r.json();
      const vids = (d.results || []).filter((x) => x.kind === "video").slice(0, 12);
      if (!vids.length) toast.error("ما لقيت لقطات — جرّب كلمة ثانية");
      setHook5Results(vids);
    } catch (e) { toast.error("فشل البحث"); }
    setSearchingHook5(false);
  };

  // ف٦: عند اختيار لوك، اقفز لبداية الهوك حتى يظهر التغيير فوراً بالمعاينة.
  // ف١٠: لوك ٢ يجلب فيديو سبلت تلقائياً لو ما فيه واحد بالهوك.
  // ف١١: التبديل لِلوك غير ٢ يحذف سبلت الهوك (ما يضل عالق).
  const selectLook = (id) => {
    setHookStyle(id);
    if (seekTo) { try { seekTo(0, { isOutputTime: true }); } catch { seekTo(0); } }
    if (id === 2 && !hasHookSplit() && !fetchingSplit) setupHookSplit();
    if (id !== 2 && hasHookSplit()) removeHookSplit();
    // لوك ٥: ابنِ hook5.mp4 أول مرة (لو ما فيه واحد جاهز).
    if (id === 5 && !project?.hook5 && !buildingHook5) buildHook5();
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
    // اللوك ٦: علّم الكلمة المميزة (مثل ٤) + ابنِ لقطة تتبّع الوجه (hook6.mp4).
    if (id === 6) {
      const already = (project?.captions?.[0]?.words || []).some((w) => w.emph);
      if (!already) {
        fetch("/api/project/hook-emphasis", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        }).then((r) => r.json()).then(() => refreshProject()).catch(() => {});
      }
      // أعد البناء دائماً عند الاختيار — الـendpoint يتحقّق من توقيع المحتوى
      // (srcSig) فلا يعيد البناء فعلياً إلا إذا تغيّرت بداية الفيديو (قص/حذف).
      if (!buildingHook6) buildHook6();
    }
  };

  // لوك ٦: ابنِ لقطة تتبّع الوجه مرة وحدة (تُحفظ في meta.hook6) ثم حدّث المشروع.
  const buildHook6 = async () => {
    setBuildingHook6(true);
    toast.info("⏳ جاري تتبّع وجه المتحدث للهوك...");
    try {
      const r = await fetch("/api/project/generate-hook-track", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const d = await r.json();
      if (!d?.success) throw new Error(d?.error || "تعذّر بناء الهوك");
      await refreshProject();
      toast.success("✅ جاهز هوك تتبّع الوجه");
    } catch (e) { toast.error("❌ " + e.message); }
    finally { setBuildingHook6(false); }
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
  const isOverlayMode = project?.mode === "split-broll" || project?.mode === "broll-only" || project?.mode === "split-motion";
  const hookOn = project?.hookEnabled === true ? true
    : project?.hookEnabled === false ? false
    : !!(project?.headlines?.[0]);
  const toggleHook = async (enable) => {
    // تفعيل الهوك يولّد هدلاينات بالـAI → يخصم كردت. الإيقاف مجاني.
    if (enable) {
      const credit = await ensureCredits(CREDIT_COSTS.headline);
      if (!credit.ok) { toast.error(`رصيد الكردت غير كافٍ — يحتاج ${CREDIT_COSTS.headline} كردت.`); return; }
    }
    setEnablingHook(true);
    try {
      const r = await fetch("/api/project/update-headline", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, [enable ? "enableHook" : "disableHook"]: true }),
      });
      const d = await r.json();
      refreshCredits();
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
          data-credit-cost={CREDIT_COSTS.headline}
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

      {/* لوك ٥ — بناء/تغيير هوك الشخص المعزول (قص + B-roll) */}
      {hookStyle === 5 && (
        <div style={{ marginTop: "12px", padding: "10px", borderRadius: "8px", background: "rgba(147,51,234,0.06)", border: "1px solid rgba(147,51,234,0.25)" }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: "#a78bfa", marginBottom: "4px" }}>🧍 هوك الشخص المعزول</div>
          <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0 0 8px" }}>
            يقص الشخص من خلفيته ويحطه فوق لقطة B-roll، والجملة تظهر كلمة-بكلمة فوقه. القص يأخذ ثوانٍ.
          </p>
          {/* بحث Pexels عن لقطة الخلفية + معرض اختيار */}
          <div style={{ display: "flex", gap: "5px", marginBottom: "6px" }}>
            <input
              value={hook5Query}
              onChange={(e) => setHook5Query(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") searchHook5(); }}
              placeholder="ابحث عن لقطة (مثلاً: نجاح، لابتوب)"
              dir="rtl"
              style={{
                flex: 1, fontSize: "11px", padding: "6px 8px",
                borderRadius: "6px", border: "1px solid var(--border)",
                background: "rgba(0,0,0,0.2)", color: "var(--text-primary)",
              }}
            />
            <button
              onClick={searchHook5}
              disabled={searchingHook5}
              style={{
                fontSize: "13px", fontWeight: 700, padding: "0 12px",
                borderRadius: "6px", cursor: searchingHook5 ? "default" : "pointer",
                background: searchingHook5 ? "rgba(147,51,234,0.15)" : "#7c3aed",
                color: "#fff", border: "none",
              }}
            >{searchingHook5 ? "⏳" : "🔍"}</button>
          </div>
          {/* معرض نتائج البحث — انقر لقطة لتركيبها خلف الشخص (يعيد الدمج فقط، سريع) */}
          {hook5Results.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "5px", marginBottom: "8px" }}>
              {hook5Results.map((v, i) => (
                <div
                  key={i}
                  onClick={() => { if (!buildingHook5) buildHook5({ brollUrl: v.url }); }}
                  title="اختر هذه اللقطة"
                  style={{
                    aspectRatio: "9/16", borderRadius: "5px", overflow: "hidden",
                    cursor: buildingHook5 ? "default" : "pointer", border: "1px solid var(--border)",
                  }}
                >
                  <img src={v.thumbnail} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </div>
              ))}
            </div>
          )}
          {/* بناء/تغيير تلقائي (يخمّن لقطة مناسبة للكلام) */}
          <button
            onClick={() => buildHook5({ newBroll: true, query: hook5Query })}
            disabled={buildingHook5}
            style={{
              width: "100%", fontSize: "11px", fontWeight: 700, padding: "7px",
              borderRadius: "6px", cursor: buildingHook5 ? "default" : "pointer",
              background: buildingHook5 ? "rgba(147,51,234,0.15)" : "#9333ea",
              color: buildingHook5 ? "#c4b5fd" : "#fff", border: "none",
            }}
          >
            {buildingHook5 ? "⏳ جاري القص والدمج..." : project?.hook5 ? "🎲 لقطة تلقائية" : "🎬 ابنِ الهوك (تلقائي)"}
          </button>
          {/* زر الخط الأبيض على الحدود (toggle) — يظهر بعد أول بناء */}
          {project?.hook5 && (
            <button
              onClick={() => buildHook5({ outline: !(project?.hook5?.outline) })}
              disabled={buildingHook5}
              style={{
                width: "100%", fontSize: "11px", fontWeight: 700, padding: "7px", marginTop: "6px",
                borderRadius: "6px", cursor: buildingHook5 ? "default" : "pointer",
                background: project?.hook5?.outline ? "#22c55e" : "rgba(255,255,255,0.05)",
                color: project?.hook5?.outline ? "#fff" : "var(--text-secondary)",
                border: "1px solid " + (project?.hook5?.outline ? "#22c55e" : "var(--border)"),
              }}
            >
              {project?.hook5?.outline ? "✓ خط أبيض على الحدود (مفعّل)" : "✏️ أضف خط أبيض على الحدود"}
            </button>
          )}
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
