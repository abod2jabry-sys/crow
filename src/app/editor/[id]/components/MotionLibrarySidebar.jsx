"use client";
import { memo, useState } from "react";
import { notify } from "@/lib/notify";
import { formatTime, hideDragImage } from "./helpers";

// مكتبة الموشن. فوق: القوالب (جديدة + قديمة) بصورة سكرين شوت لكل قالب — مرور
// الماوس على القالب يفتح شاشة صغيرة جنبه تشغّل الموشن الحقيقي (بدون وضعه على
// التايم لاين). زر «ضع عند المؤشّر»/السحب يضيفه كـ overlay. تحت: الموشنات
// المضافة فعلاً، نص كل واحد قابل للتعديل، والضغط على صورته يحرّك الفيديو لموضعه.

const T = "/motion/templates/thumbs/";
const TEMPLATES = [
  { id: "gold-price", label: "نزل سعر الذهب", group: "new", desc: "فيديو فلوس + نص + زوم",
    thumb: T + "gold-price.jpg", props: { words: ["نزل", "سعر", "الذهب", "إلى", "النصف"], highlight_idx: 4 } },
  { id: "growth-chart", label: "زيادة المبيعات", group: "new", desc: "شارت + نص + زوم-اوت مستمر",
    thumb: T + "growth-chart.jpg", props: { words: ["لاحظنا", "زيادة", "في", "المبيعات"], highlight_idx: 1 } },
  { id: "news-flash", label: "أفضل موقع", group: "new", desc: "نص بقلم على شريط أصفر (difference)",
    thumb: T + "news-flash.jpg", props: { words: ["أفضل", "موقع", "مونتاج"] } },
  { id: "doc-reveal", label: "مشروع جديد", group: "new", desc: "ملف يفتح + نصّان موزونان على الورقة",
    thumb: T + "doc-reveal.jpg", props: { title: "مشروع جديد", words: ["موقع", "يمنتج", "مقاطع", "المحتوى", "بالـ AI"] } },
  { id: "handwrite-reveal", label: "توقيع باليد", group: "new", desc: "يد تكتب التوقيع (فيديو معكوس)",
    thumb: T + "handwrite-reveal.jpg", props: { words: ["استديو", "استغراب"] } },
  { id: "orb-search", label: "أورب بحث", group: "new", desc: "أورب بوجه + شريط بحث، النص يُكتب",
    thumb: T + "orb-search.jpg", props: { words: ["ابحث", "عن", "قوالب", "موشن", "جرافيك"] } },
  { id: "torn-paper", label: "ورق ممزّق", group: "new", desc: "نص على ورق ممزّق (difference)",
    thumb: T + "torn-paper.jpg", props: { words: ["عرض", "خاص"] } },
  { id: "spotlight-num", label: "رقم + كابشن", group: "new", desc: "رقم عملاق + جملة + كرة تطلع (glow+نويز)",
    thumb: T + "spotlight-num.jpg", props: { number: "1", words: ["اكتب", "هنا", "الجملة", "التي", "يقولها", "الشخص"] } },
  { id: "icon-callout", label: "تنبيه بأيقونة", group: "old", desc: "أيقونة + جملة قصيرة",
    thumb: T + "icon-callout.jpg", props: { words: ["فكرة", "سريعة"], highlight_idx: 0, icon: "line-md:lightbulb-twotone" } },
  { id: "quote-paper", label: "اقتباس على ورقة", group: "old", desc: "نص على ورقة دفتر",
    thumb: T + "quote-paper.jpg", props: { words: ["إنما", "الأعمال", "بالنيات"], source: "حديث شريف" } },
  { id: "image-headline-zoom", label: "عنوان مع صورة", group: "old", desc: "صورة + عنوان بزوم",
    thumb: T + "image-headline-zoom.jpg", props: { image: "/backgrounds/bg-03.jpg", words: ["عنوان", "مهم"] } },
  { id: "arrow-trail", label: "خطوات بأسهم", group: "old", desc: "مسار/خطوات متسلسلة",
    thumb: T + "arrow-trail.jpg", props: { image: "/backgrounds/bg-03.jpg", words: ["أولاً", "ثانياً", "ثالثاً"] } },
  { id: "circle-pop", label: "ظهور منتج", group: "old", desc: "دائرة تتوسّع لصورة منتج",
    thumb: T + "circle-pop.jpg", props: { image: "/backgrounds/bg-03.jpg", headline_words: ["منتج", "مميز"], highlight_idx: 1 } },
  { id: "circle-reveal-split", label: "إحصائية + دائرة", group: "old", desc: "بطاقة رقم + المتحدث بدائرة",
    thumb: T + "circle-reveal-split.jpg", props: { headline: "٥٠٪ زيادة في النتائج" } },
];

const THUMB_BY_TEMPLATE = TEMPLATES.reduce((a, t) => { a[t.id] = t.thumb; return a; }, {});

// حقول النص لكل قالب. القوالب متعددة النصوص المنفصلة (عنوان+نص، أو خطوات
// مرقّمة) لها خانة مستقلة لكل نص حتى تبقى موزونة عند الكتابة — بدل دمجها كلها
// في خانة واحدة. القوالب ذات النص الواحد لها خانة واحدة.
function motionFields(template, p) {
  p = p || {};
  const join = (a) => (Array.isArray(a) ? a.join(" ") : "");
  if (template === "doc-reveal")
    return [
      { key: "title", label: "العنوان", value: p.title || "" },
      { key: "body", label: "نص الورقة", value: join(p.words) },
    ];
  if (template === "arrow-trail") {
    const w = Array.isArray(p.words) ? p.words : [];
    return [0, 1, 2].map((i) => ({ key: "pt" + i, label: `الخطوة ${i + 1}`, value: w[i] || "" }));
  }
  if (template === "quote-paper")
    return [
      { key: "quote", label: "الاقتباس", value: join(p.words) },
      { key: "source", label: "المصدر", value: p.source || "" },
    ];
  if (template === "spotlight-num")
    return [
      { key: "number", label: "الرقم", value: p.number || "1" },
      { key: "text", label: "الجملة", value: join(p.words) },
    ];
  const single = join(p.words) || join(p.headline_words) || (typeof p.headline === "string" ? p.headline : "");
  return [{ key: "text", label: "النص", value: single }];
}

// تحويل قيم الحقول المعدّلة → props جديدة (تُدمج مع الحالية).
function fieldsToProps(template, current, vals) {
  const c = { ...(current || {}) };
  const splitW = (s) => String(s || "").trim().split(/\s+/).filter(Boolean);
  if (template === "doc-reveal") {
    c.title = String(vals.title ?? "").trim();
    c.words = splitW(vals.body);
    return c;
  }
  if (template === "arrow-trail") {
    c.words = [vals.pt0, vals.pt1, vals.pt2].map((x) => String(x ?? "").trim());
    return c;
  }
  if (template === "quote-paper") {
    c.words = splitW(vals.quote);
    c.source = String(vals.source ?? "").trim();
    return c;
  }
  if (template === "spotlight-num") {
    c.number = String(vals.number ?? "").trim() || "1";
    c.words = splitW(vals.text);
    return c;
  }
  const words = splitW(vals.text);
  if (Array.isArray(current?.headline_words)) c.headline_words = words;
  else if (typeof current?.headline === "string") c.headline = words.join(" ");
  else c.words = words;
  return c;
}

function MotionLibrarySidebar({ projectId, project, setProject, effectiveOriginalTime, seekTo, toast, handleSaveAndRebuild }) {
  const [placing, setPlacing] = useState(null);
  const [savingIdx, setSavingIdx] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [hover, setHover] = useState(null); // { id, left, top }

  const refreshProject = () =>
    fetch(`/api/project?id=${projectId}`).then((r) => r.json()).then(setProject);

  const segIndexAt = (t) => {
    const segs = project?.segmentData?.segments || [];
    return segs.findIndex((s) => t >= s.start && t < s.end);
  };

  const showHover = (tpl, e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const W = 176, H = 312, gap = 10;
    let left = r.right + gap;
    if (left + W > window.innerWidth - 6) left = r.left - W - gap; // ما يفيض → يسار
    let top = Math.max(8, Math.min(r.top, window.innerHeight - H - 8));
    setHover({ id: tpl.id, left, top });
  };

  const placeAtTime = async (tpl, atTime) => {
    const t = Math.max(0, Math.round(atTime ?? effectiveOriginalTime ?? 0));
    setPlacing(tpl.id);
    toast.info("⏳ جاري إضافة الموشن...");
    try {
      const segIdx = segIndexAt(t);
      const add = await fetch("/api/project/add-motion", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId, segmentIndex: segIdx >= 0 ? segIdx : undefined, customStartTime: t,
          motionType: "template", motionDescription: tpl.label,
          templateOverride: tpl.id, templateProps: tpl.props,
        }),
      }).then((r) => r.json());
      if (add.error) { toast.error(add.error); return; }
      const built = await fetch("/api/project/build-motion-template", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: add.motionIndex }),
      }).then((r) => r.json());
      if (built.error) { toast.error(built.error); return; }
      // موشن مضاف يدوياً بعد الپايبلاين لازم ياخذ الوش/هت مثل باقي الموشنات
      // (auto-sfx يعيد بناء كل الـ auto tracks من motionCodes الحالية فيشمله).
      try {
        await fetch("/api/project/auto-sfx", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        });
      } catch {}
      toast.success("✅ أُضيف الموشن للتايم لاين");
      await refreshProject();
      if (seekTo) seekTo(t);
      if (handleSaveAndRebuild) { try { await handleSaveAndRebuild(); } catch {} }
    } catch (e) {
      toast.error(e.message || "فشل إضافة الموشن");
    } finally {
      setPlacing(null);
    }
  };

  const addedMotions = (project?.motionCodes || [])
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m && m.type === "motion" && (m.template || m.engine === "template"));

  const saveFields = async (idx, m) => {
    const fields = motionFields(m.template, m.templateProps);
    const draft = drafts[idx] || {};
    const vals = {};
    fields.forEach((f) => { vals[f.key] = draft[f.key] ?? f.value; });
    if (fields.every((f) => !String(vals[f.key]).trim())) { toast.error("النص فاضي"); return; }
    const props = fieldsToProps(m.template, m.templateProps, vals);
    setSavingIdx(idx);
    try {
      const r = await fetch("/api/project/edit-motion-text", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: idx, props }),
      }).then((res) => res.json());
      if (r.error && !r.success) { toast.error(r.error); return; }
      toast.success("✅ تم تعديل نص الموشن");
      setDrafts((d) => { const c = { ...d }; delete c[idx]; return c; });
      await refreshProject();
      if (handleSaveAndRebuild) { try { await handleSaveAndRebuild(); } catch {} }
    } catch (e) {
      toast.error(e.message || "فشل التعديل");
    } finally {
      setSavingIdx(null);
    }
  };

  const deleteMotion = async (idx) => {
    if (!(await notify.confirm({ title: "حذف هذا الموشن من التايم لاين؟", confirmText: "احذف", danger: true }))) return;
    try {
      await fetch("/api/project/update-broll", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: idx, action: "delete" }),
      });
      toast.success("حُذف الموشن");
      await refreshProject();
      if (handleSaveAndRebuild) { try { await handleSaveAndRebuild(); } catch {} }
    } catch (e) { toast.error("فشل الحذف"); }
  };

  const Card = (tpl) => (
    <div
      key={tpl.id}
      draggable
      onDragStart={(e) => { hideDragImage(e); setHover(null); e.dataTransfer.setData("text/plain", JSON.stringify({ type: "motion-template", template: tpl.id, label: tpl.label, props: tpl.props })); }}
      onMouseEnter={(e) => showHover(tpl, e)}
      onMouseLeave={() => setHover((h) => (h?.id === tpl.id ? null : h))}
      title="مرّر الماوس للمعاينة · اسحب للتايم لاين"
      style={{ borderRadius: "10px", border: hover?.id === tpl.id ? "1px solid var(--accent)" : "1px solid rgba(255,255,255,0.12)", background: "rgba(255,255,255,0.03)", overflow: "hidden", cursor: "grab" }}
    >
      <img src={tpl.thumb} alt={tpl.label} draggable={false} style={{ width: "100%", height: "150px", objectFit: "cover", display: "block", background: "#111" }} />
      <div style={{ padding: "7px 8px" }}>
        <div style={{ fontSize: "12px", fontWeight: 800, color: "#fff", marginBottom: "2px" }}>{tpl.label}</div>
        <p style={{ fontSize: "9px", margin: 0, color: "var(--text-tertiary)", lineHeight: 1.4 }}>{tpl.desc}</p>
        <button
          disabled={placing === tpl.id}
          onClick={() => placeAtTime(tpl, effectiveOriginalTime)}
          style={{
            marginTop: "7px", width: "100%", fontSize: "10px", fontWeight: 700, padding: "5px 0",
            background: placing === tpl.id ? "rgba(226,59,59,0.15)" : "var(--accent)",
            color: placing === tpl.id ? "#e23b3b" : "#000",
            border: "none", borderRadius: "6px", cursor: placing === tpl.id ? "default" : "pointer",
          }}
        >
          {placing === tpl.id ? "⏳ جاري..." : "＋ ضع عند المؤشّر"}
        </button>
      </div>
    </div>
  );

  const newTpls = TEMPLATES.filter((t) => t.group === "new");
  const oldTpls = TEMPLATES.filter((t) => t.group === "old");
  const hoverTpl = hover && TEMPLATES.find((t) => t.id === hover.id);

  return (
    <div className="visuals-list" style={{ padding: "4px 2px" }}>
      <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "2px 6px 10px", lineHeight: 1.5 }}>
        مرّر الماوس على القالب لمعاينته، أو اسحبه على التايم لاين / «ضع عند المؤشّر». تعديل النص من القسم تحت.
      </p>

      <div style={{ fontSize: "11px", fontWeight: 800, color: "#fbbf24", margin: "2px 4px 8px" }}>✨ قوالب جديدة</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>{newTpls.map(Card)}</div>

      <div style={{ fontSize: "11px", fontWeight: 800, color: "#a5b4fc", margin: "16px 4px 8px" }}>🗂️ قوالب قديمة</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>{oldTpls.map(Card)}</div>

      <div style={{ borderTop: "1px solid var(--border)", margin: "16px 0 10px" }} />
      <div style={{ fontSize: "11px", fontWeight: 800, color: "#34d399", margin: "0 4px 8px" }}>
        🎬 الموشنات المضافة ({addedMotions.length})
      </div>

      {addedMotions.length === 0 ? (
        <p style={{ fontSize: "10px", color: "var(--text-tertiary)", textAlign: "center", margin: "8px 0" }}>
          ما أضفت أي موشن بعد — اسحب قالب فوق على التايم لاين.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {addedMotions.map(({ m, idx }) => {
            const fields = motionFields(m.template, m.templateProps);
            const draft = drafts[idx] || {};
            const dirty = fields.some((f) => String(draft[f.key] ?? f.value).trim() !== String(f.value).trim());
            const multi = fields.length > 1;
            const start = m.customStartTime ?? m.originalStartTime ?? 0;
            return (
              <div key={`added-${idx}`} style={{ border: "1px solid rgba(52,211,153,0.25)", borderRadius: "8px", background: "rgba(52,211,153,0.04)", padding: "8px", display: "flex", gap: "8px" }}>
                <div onClick={() => seekTo && seekTo(start)} title="اضغط لتحريك الفيديو لموضع الموشن"
                  style={{ width: "46px", height: "62px", borderRadius: "5px", cursor: "pointer", flex: "0 0 auto", overflow: "hidden", background: "#111" }}>
                  <img src={THUMB_BY_TEMPLATE[m.template] || (T + "gold-price.jpg")} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                    <span style={{ fontSize: "9px", color: "var(--text-tertiary)" }}>
                      يبدأ عند {formatTime(start)}{multi ? ` · ${fields.length} نصوص` : ""}
                    </span>
                    <button onClick={() => deleteMotion(idx)} title="حذف" style={{ fontSize: "10px", color: "#e74c3c", background: "transparent", border: "none", cursor: "pointer" }}>🗑️</button>
                  </div>
                  {fields.map((f) => (
                    <div key={f.key} style={{ marginBottom: "5px" }}>
                      {multi && <div style={{ fontSize: "9px", fontWeight: 700, color: "#34d399", marginBottom: "2px" }}>{f.label}</div>}
                      <textarea value={draft[f.key] ?? f.value} rows={multi ? 1 : 2}
                        onChange={(e) => setDrafts((d) => ({ ...d, [idx]: { ...(d[idx] || {}), [f.key]: e.target.value } }))}
                        placeholder={f.label}
                        style={{ width: "100%", fontSize: "12px", padding: "5px", borderRadius: "5px", border: "1px solid var(--border)", background: "var(--bg-primary)", color: "#fff", resize: "vertical", fontFamily: "inherit", direction: "rtl" }} />
                    </div>
                  ))}
                  <button disabled={savingIdx === idx || !dirty} onClick={() => saveFields(idx, m)}
                    style={{ marginTop: "2px", width: "100%", fontSize: "10px", fontWeight: 700, padding: "5px 0", background: dirty ? "var(--accent)" : "rgba(255,255,255,0.06)", color: dirty ? "#000" : "var(--text-tertiary)", border: "none", borderRadius: "5px", cursor: savingIdx === idx || !dirty ? "default" : "pointer" }}>
                    {savingIdx === idx ? "⏳ جاري الحفظ..." : "💾 احفظ النص"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* معاينة hover — شاشة صغيرة عائمة جنب القالب تشغّل الموشن الحقيقي */}
      {hoverTpl && (
        <div style={{ position: "fixed", left: hover.left, top: hover.top, width: "176px", height: "312px", zIndex: 9999, borderRadius: "12px", overflow: "hidden", boxShadow: "0 16px 50px rgba(0,0,0,0.65)", border: "1px solid rgba(255,255,255,0.15)", background: "#000", pointerEvents: "none" }}>
          <iframe key={hoverTpl.id} src={`/api/motion/preview?template=${hoverTpl.id}`} title={hoverTpl.label}
            style={{ width: "100%", height: "100%", border: "none", background: "#000" }} />
          <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "rgba(0,0,0,0.6)", color: "#fff", fontSize: "10px", fontWeight: 700, textAlign: "center", padding: "3px 0", direction: "rtl" }}>{hoverTpl.label}</div>
        </div>
      )}
    </div>
  );
}

export default memo(MotionLibrarySidebar);
