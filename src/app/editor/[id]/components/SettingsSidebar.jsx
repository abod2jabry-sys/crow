"use client";
import { memo, useEffect, useState } from "react";
import { useEditorLang } from "@/lib/editor-i18n";
import { CAPTION_STYLES, HEADLINE_STYLES } from "./helpers";
import { CAPTION_TICK_SOUNDS, sfxUrl } from "@/lib/sfx-library";
import { FONTS, DEFAULT_FONT_ID } from "@/lib/fonts";
import { TRANSITIONS } from "@/lib/broll-transitions";
import HoverFlyout from "./HoverFlyout";
import { CREDIT_COSTS, ensureCredits, refreshCredits } from "@/lib/credits-client";

// Iconify collections we surface in the picker. Order = display order in
// the dropdown. Each gets a label + isAnimated/isColored hint shown to the
// user so they can pick the visual style.
const COLLECTIONS = [
  { id: "all",                label: "كل المكتبات",      colored: null, animated: null },
  { id: "fluent-emoji-flat",  label: "فلات إيموجي (ملوّن)", colored: true, animated: false },
  { id: "flat-color-icons",   label: "أيقونات ملوّنة",   colored: true, animated: false },
  { id: "fluent-emoji",       label: "إيموجي ثلاثي",     colored: true, animated: false },
  { id: "noto",               label: "Noto Emoji",        colored: true, animated: false },
  { id: "twemoji",            label: "Twemoji",           colored: true, animated: false },
  { id: "logos",              label: "شعارات تقنية",     colored: true, animated: false },
  { id: "streamline-emojis",  label: "Streamline",        colored: true, animated: false },
  { id: "line-md",            label: "خطوط متحركة",      colored: false, animated: true },
  { id: "mdi",                label: "Material",          colored: false, animated: false },
  { id: "tabler",             label: "Tabler",            colored: false, animated: false },
];

// ألوان الأيقونة بأسماء (طلب المستخدم: أسماء مو صور) — تُعرض في قائمة منسدلة.
const NAMED_COLORS = [
  { name: "أبيض", hex: "#ffffff" },
  { name: "أسود", hex: "#000000" },
  { name: "أصفر", hex: "#ffe500" },
  { name: "ذهبي", hex: "#c9a04e" },
  { name: "أحمر", hex: "#ef4444" },
  { name: "برتقالي", hex: "#f97316" },
  { name: "أخضر", hex: "#22c55e" },
  { name: "أزرق", hex: "#3b82f6" },
  { name: "سماوي", hex: "#38bdf8" },
  { name: "بنفسجي", hex: "#a78bfa" },
  { name: "وردي", hex: "#ec4899" },
];

// Translate Arabic queries → English so the Iconify search returns hits.
// We hit our backend, which delegates to Claude. Cache to avoid spamming.
const _trCache = new Map();
async function translateIfArabic(q) {
  if (!q) return q;
  if (!/[؀-ۿ]/.test(q)) return q;            // Latin already — pass through
  if (_trCache.has(q)) return _trCache.get(q);
  try {
    const r = await fetch("/api/project/translate-keywords", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: q, max: 4 }),
    });
    const d = await r.json();
    const out = (d?.keywords || q).toString();
    _trCache.set(q, out);
    return out;
  } catch { return q; }
}

// Search Iconify across one or all collections. With `prefix=all` we use
// the catalog-wide search and the API surfaces results from every set.
// Limit raised to 64 so users see far more than the previous 20-cap.
async function iconifySearch(q, collectionId) {
  const eng = await translateIfArabic(q);
  const limit = 64;
  let url;
  if (collectionId && collectionId !== "all") {
    if (!eng || !eng.trim()) {
      // Browse: pull the collection's popular icons.
      url = `https://api.iconify.design/collection?prefix=${encodeURIComponent(collectionId)}&info=true`;
      try {
        const r = await fetch(url);
        const d = await r.json();
        const list = (d.uncategorized || []).concat(...Object.values(d.categories || {}));
        // Prefix each name with the collection id.
        return list.slice(0, limit).map((n) => `${collectionId}:${n}`);
      } catch { return []; }
    }
    url = `https://api.iconify.design/search?query=${encodeURIComponent(eng)}&prefix=${encodeURIComponent(collectionId)}&limit=${limit}`;
  } else {
    // All collections.
    if (!eng || !eng.trim()) {
      // Default browse: a colorful starter mix from popular colored sets.
      url = `https://api.iconify.design/search?query=star&limit=${limit}`;
    } else {
      url = `https://api.iconify.design/search?query=${encodeURIComponent(eng)}&limit=${limit}`;
    }
  }
  try {
    const r = await fetch(url);
    const d = await r.json();
    return d.icons || [];
  } catch { return []; }
}

// For non-colored sets we paint with the user-picked color. For colored
// sets we let the SVG return its own palette (no color param).
function iconUrl(iconName, color) {
  const colored = isColoredSet(iconName);
  if (colored) return `https://api.iconify.design/${encodeURIComponent(iconName)}.svg`;
  const c = (color || "#ffffff").replace(/^#/, "");
  return `https://api.iconify.design/${encodeURIComponent(iconName)}.svg?color=%23${c}`;
}
function isColoredSet(iconName) {
  const prefix = (iconName || "").split(":")[0];
  const col = COLLECTIONS.find(c => c.id === prefix);
  return !!col?.colored;
}

// منتقي لون بأسماء (قائمة منسدلة بأسماء عربية) — بدل منتقي اللون الخام.
function NamedColorSelect({ value, onChange }) {
  const { t: tI18n } = useEditorLang();
  const cur = (value || "#ffffff").toLowerCase();
  const known = NAMED_COLORS.some((c) => c.hex === cur);
  return (
    <select
      value={cur}
      onChange={(e) => onChange(e.target.value)}
      title="لون الأيقونة"
      style={{ fontSize: 9, padding: "1px 4px", background: "rgba(255,255,255,0.06)", border: "1px solid var(--border)", borderRadius: 3, color: "var(--text-primary)", maxWidth: 84 }}
    >
      {!known && <option value={cur}>{tI18n.options.custom}</option>}
      {NAMED_COLORS.map((c) => <option key={c.hex} value={c.hex}>{c.name}</option>)}
    </select>
  );
}

function IconsAccordion({ project, setProject, projectId, toast }) {
  const icons = project?.icons || [];
  const [query, setQuery] = useState("");
  const [collectionId, setCollectionId] = useState("fluent-emoji-flat");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSearching(true);
    const t = setTimeout(async () => {
      const r = await iconifySearch(query, collectionId);
      if (!cancelled) { setResults(r); setSearching(false); }
    }, 280);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, collectionId]);

  const refresh = async () => {
    try {
      const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
      setProject(proj);
    } catch {}
  };

  const addIcon = async (iconName) => {
    if (adding) return;
    setAdding(true);
    try {
      const time = (window.__editorCurrentTime ?? 0);
      // Colored sets carry their own palette; default to white otherwise.
      const colored = isColoredSet(iconName);
      await fetch("/api/project/icons", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, icon: {
          iconName, time, duration: 2.5, x: 50, y: 85, size: 165, color: colored ? null : "#ffffff",
        } }),
      });
      await refresh();
      toast?.success?.("تمت إضافة الأيقونة");
    } catch (e) { toast?.error?.("فشل الإضافة"); }
    setAdding(false);
  };

  const updateIcon = async (id, partial) => {
    const next = icons.map((ic) => ic.id === id ? { ...ic, ...partial } : ic);
    setProject({ ...project, icons: next });
    try {
      await fetch("/api/project/icons", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, icons: next }),
      });
    } catch {}
  };

  const removeIcon = async (id) => {
    try {
      await fetch("/api/project/icons", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, action: "delete", id }),
      });
      await refresh();
    } catch {}
  };

  const aiPropose = async () => {
    // خصم كردت اقتراح الأيقونات قبل البدء.
    const credit = await ensureCredits(CREDIT_COSTS.icons);
    if (!credit.ok) { toast?.error?.(`رصيد الكردت غير كافٍ — يحتاج ${CREDIT_COSTS.icons} كردت.`); return; }
    setAiBusy(true);
    try {
      const r = await fetch("/api/project/icons/propose", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const d = await r.json();
      refreshCredits();
      if (d.error) toast?.error?.(d.error);
      else toast?.success?.(`تم اقتراح ${d.icons?.length || 0} أيقونات`);
      await refresh();
    } catch (e) { toast?.error?.("فشل اقتراح الأيقونات"); }
    setAiBusy(false);
  };

  // صف مضغوط ظاهر دائماً؛ لوحة البحث/الإضافة/التخصيص تنبثق يسار الصف عند الهوفر.
  const trigger = (
    <div style={{
      display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px",
      padding: "10px 12px", background: "rgba(255,255,255,0.06)",
      border: "1px solid rgba(255,255,255,0.16)", borderRadius: "8px",
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: "13px", fontWeight: 700, color: "#cbd5e1", display: "flex", alignItems: "center", gap: "6px" }}>
          <span>🎯</span><span>الأيقونات المتحركة</span>
        </div>
        <p style={{ fontSize: "9px", color: "#cbd5e1", opacity: 0.9, margin: "2px 0 0" }}>مرّر للبحث والإضافة والتخصيص ←</p>
      </div>
      {icons.length > 0 && (
        <span style={{ fontSize: "11px", fontWeight: 700, color: "#000", background: "#cbd5e1", borderRadius: "10px", padding: "1px 8px", flexShrink: 0 }}>{icons.length}</span>
      )}
    </div>
  );

  return (
    <HoverFlyout trigger={trigger} active side="left" accent="#cbd5e1" title="الأيقونات المتحركة" icon="🎯" width={300} closeDelay={450} rowStyle={{ marginBottom: "8px" }}>
      <div>
        <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
          <button className="btn btn-sm" disabled={aiBusy} onClick={aiPropose} data-credit-cost={CREDIT_COSTS.icons} style={{ flex: 1, fontSize: 11 }}>
            {aiBusy ? "..." : "✨ اقتراح AI"}
          </button>
        </div>
        <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
          <select
            value={collectionId}
            onChange={(e) => setCollectionId(e.target.value)}
            style={{ flex: 1, padding: "5px 6px", borderRadius: 6, border: "1px solid var(--border)", background: "rgba(255,255,255,0.04)", color: "var(--text-primary)", fontSize: 11 }}
          >
            {COLLECTIONS.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        <input
          type="text" value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="ابحث بالعربي أو الإنجليزي... مثال: قلب, مونتاج, rocket"
          style={{ width: "100%", padding: "6px 10px", borderRadius: 6, border: "1px solid var(--border)", background: "rgba(255,255,255,0.04)", color: "var(--text-primary)", fontSize: 11, marginBottom: 6 }}
        />
        <div style={{ fontSize: 9, color: "var(--text-tertiary)", marginBottom: 6 }}>
          {searching ? "بحث..." : `${results.length} أيقونة — انقر للإضافة`}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 4, marginBottom: 12, maxHeight: 240, overflowY: "auto" }}>
          {results.map((name) => (
            <button
              key={name}
              onClick={() => addIcon(name)}
              title={name}
              style={{ aspectRatio: "1", border: "1px solid rgba(255,255,255,0.06)", background: "rgba(255,255,255,0.03)", borderRadius: 6, padding: 4, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
              onMouseEnter={(e) => e.currentTarget.style.background = "rgba(201,160,78,0.18)"}
              onMouseLeave={(e) => e.currentTarget.style.background = "rgba(255,255,255,0.03)"}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={iconUrl(name, "#ffffff")} alt={name} style={{ width: "100%", height: "100%" }} />
            </button>
          ))}
        </div>

        {icons.length > 0 && (
          <>
            <div style={{ fontSize: 10, fontWeight: 700, color: "var(--text-tertiary)", marginBottom: 6 }}>المضافة ({icons.length})</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {icons.map((ic) => (
                <div key={ic.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: 6, background: "rgba(255,255,255,0.03)", borderRadius: 6 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={iconUrl(ic.iconName, ic.color || "#ffffff")} alt={ic.iconName} style={{ width: 28, height: 28, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: "var(--text-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ic.iconName.replace("line-md:", "")}</div>
                    <div style={{ display: "flex", gap: 4, marginTop: 3 }}>
                      <label style={{ fontSize: 9, color: "var(--text-tertiary)", display: "flex", alignItems: "center", gap: 2 }}>
                        ⏱ <input type="number" step="0.1" min="0" value={ic.time}
                          onChange={(e) => updateIcon(ic.id, { time: parseFloat(e.target.value) || 0 })}
                          style={{ width: 44, fontSize: 9, padding: "1px 3px", background: "rgba(255,255,255,0.06)", border: "1px solid var(--border)", borderRadius: 3, color: "var(--text-primary)" }} />
                      </label>
                      <label style={{ fontSize: 9, color: "var(--text-tertiary)", display: "flex", alignItems: "center", gap: 2 }}>
                        ⌀ <input type="number" step="10" min="24" max="600" value={ic.size}
                          onChange={(e) => updateIcon(ic.id, { size: parseInt(e.target.value) || 100 })}
                          style={{ width: 38, fontSize: 9, padding: "1px 3px", background: "rgba(255,255,255,0.06)", border: "1px solid var(--border)", borderRadius: 3, color: "var(--text-primary)" }} />
                      </label>
                      {/* لون بأسماء (بدل منتقي اللون الخام). الأيقونات الملوّنة
                          أصلاً تحمل لوحتها فلا يظهر لها اختيار لون. */}
                      {isColoredSet(ic.iconName) ? (
                        <span style={{ fontSize: 9, color: "var(--text-tertiary)" }}>🎨 ملوّنة أصلاً</span>
                      ) : (
                        <NamedColorSelect value={ic.color || "#ffffff"} onChange={(hex) => updateIcon(ic.id, { color: hex })} />
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => removeIcon(ic.id)}
                    style={{ background: "transparent", border: "none", color: "#ef4444", cursor: "pointer", fontSize: 14, padding: 4 }}
                    title="حذف"
                  >✕</button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </HoverFlyout>
  );
}

// خانة الشعار: زر ＋ رفع ظاهر بدون شعار؛ ومع وجوده صف يعرضه والتخصيص (موضع/حذف)
// ينبثق يمين الصف عند الهوفر (نفس نظام الأوتو زوم لكن على اليمين).
function LogoField({ logoUrl, setLogoUrl, logoPosition, setLogoPosition, projectId, toast, refreshProject }) {
  const uploadLogo = async (file) => {
    if (!file) return;
    const formData = new FormData();
    formData.append("file", file);
    formData.append("projectId", projectId);
    try {
      const res = await fetch("/api/project/upload-logo", { method: "POST", body: formData });
      const data = await res.json();
      if (data.filename) {
        setLogoUrl(`/api/video?id=${projectId}&type=file&filename=${data.filename}`);
        toast.success("تم رفع الشعار!");
        if (refreshProject) refreshProject();
      } else { throw new Error(data.error || "فشل الرفع"); }
    } catch (err) {
      setLogoUrl(URL.createObjectURL(file));
      toast.info("الشعار معروض محلياً (قد لا يظهر بالرندر)");
    }
  };

  // بلا شعار → زر ＋ رفع ظاهر (لا شيء مخفيّ).
  if (!logoUrl) {
    return (
      <label
        className="btn btn-sm btn-secondary"
        style={{ width: "100%", fontSize: "12px", cursor: "pointer", textAlign: "center", display: "flex", alignItems: "center", justifyContent: "center", gap: "6px", padding: "10px", marginBottom: "10px", border: "1px dashed var(--border)" }}
      >
        <span style={{ fontSize: "15px" }}>＋</span> رفع شعار (Logo)
        <input type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => uploadLogo(e.target.files?.[0])} />
      </label>
    );
  }

  // مع شعار → صف يعرضه + قائمة تخصيص يمين الصف عند الهوفر.
  const trigger = (
    <div style={{
      display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", marginBottom: "10px",
      background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.16)", borderRadius: "8px",
    }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logoUrl} alt="logo" style={{ width: "34px", height: "34px", objectFit: "contain", borderRadius: "6px", border: "1px solid var(--border)", background: "rgba(0,0,0,0.2)" }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1" }}>🏷️ الشعار</div>
        <div style={{ fontSize: "9px", color: "#cbd5e1", opacity: 0.9 }}>مرّر للتخصيص →</div>
      </div>
    </div>
  );

  return (
    <HoverFlyout trigger={trigger} active side="right" accent="#cbd5e1" title="الشعار" icon="🏷️" width={200}>
      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ fontSize: "10px", color: "var(--text-tertiary)" }}>موضع الشعار</div>
        <div style={{ display: "flex", gap: "4px" }}>
          <button className={`btn-mini ${logoPosition === "top-right" ? "active" : ""}`} onClick={() => setLogoPosition("top-right")}>↗ يمين فوق</button>
          <button className={`btn-mini ${logoPosition === "top-left" ? "active" : ""}`} onClick={() => setLogoPosition("top-left")}>↖ يسار فوق</button>
        </div>
        <label className="btn btn-sm btn-secondary" style={{ fontSize: "10px", cursor: "pointer", textAlign: "center" }}>
          🔄 استبدال الشعار
          <input type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => uploadLogo(e.target.files?.[0])} />
        </label>
        <button onClick={() => setLogoUrl(null)} style={{ fontSize: "11px", color: "#ef4444", background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.3)", borderRadius: "6px", cursor: "pointer", padding: "6px" }}>🗑️ حذف الشعار</button>
      </div>
    </HoverFlyout>
  );
}

// ستايل الكابشن: خيارات مصغّرة، ومرور الماوس على أي خيار يفتح معاينة فيديو على
// اليسار تُظهر شكل ظهور الكابشن الحقيقي بهذا الستايل (مثل معاينة مكتبة الموشن).
function CaptionStylePicker({ captionStyle, setCaptionStyle, projectId }) {
  const { t: tI18n } = useEditorLang();
  const [hover, setHover] = useState(null); // { id, left, top }
  const showHover = (id, e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const W = 180, H = 320, gap = 10;
    let left = r.left - W - gap;            // يسار الخيار
    if (left < 8) left = Math.min(r.right + gap, window.innerWidth - W - 8);
    const top = Math.max(8, Math.min(r.top, window.innerHeight - H - 8));
    setHover({ id, left, top });
  };
  const hoverStyle = hover && CAPTION_STYLES.find((s) => s.id === hover.id);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
      {CAPTION_STYLES.map((style) => {
        const sel = captionStyle === style.id;
        return (
          <div
            key={style.id}
            onClick={() => setCaptionStyle(style.id)}
            onMouseEnter={(e) => showHover(style.id, e)}
            onMouseLeave={() => setHover((h) => (h?.id === style.id ? null : h))}
            title="مرّر الماوس للمعاينة"
            style={{
              display: "flex", alignItems: "center", gap: "8px", cursor: "pointer",
              padding: "6px 8px", borderRadius: "7px",
              background: sel ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.03)",
              border: `1px solid ${sel ? "var(--accent)" : "var(--border)"}`,
            }}
          >
            <div style={{ width: "40px", height: "26px", borderRadius: "4px", background: "#111", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, overflow: "hidden" }}>
              <span style={{ background: style.preview.bg, color: style.preview.color, borderRadius: style.preview.radius, padding: "1px 3px", fontSize: "6px", fontWeight: style.preview.bold ? 700 : 400, textShadow: style.preview.shadow ? "0 1px 3px rgba(0,0,0,0.9)" : "none", whiteSpace: "nowrap" }}>مثال</span>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* الاسم من القاموس فيتبدّل مع لغة الواجهة. الوصف حُذف بطلب
                  المستخدم — المعاينة الحيّة بالهوفر تشرح الستايل أفضل من سطر نص. */}
              <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-primary)" }}>{tI18n.captions[style.id] || style.name}</div>
            </div>
            {sel && <span style={{ color: "var(--accent)", fontSize: "12px" }}>✓</span>}
          </div>
        );
      })}

      {/* معاينة hover — إطار 9:16 يسار الخيار يشغّل الكابشن الحقيقي بهذا الستايل */}
      {hoverStyle && projectId && (
        <div style={{ position: "fixed", left: hover.left, top: hover.top, width: "180px", height: "320px", zIndex: 9999, borderRadius: "10px", overflow: "hidden", boxShadow: "0 16px 50px rgba(0,0,0,0.65)", border: "1px solid rgba(255,255,255,0.25)", background: "#111", pointerEvents: "none" }}>
          <iframe key={hoverStyle.id} src={`/api/project/caption-layer?id=${projectId}&style=${hoverStyle.id}&loop=1`} title={tI18n.captions[hoverStyle.id] || hoverStyle.name}
            style={{ width: "100%", height: "100%", border: "none", background: "#111" }} />
          <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "rgba(0,0,0,0.6)", color: "#fff", fontSize: "10px", fontWeight: 700, textAlign: "center", padding: "3px 0", direction: "rtl" }}>{tI18n.captions[hoverStyle.id] || hoverStyle.name}</div>
        </div>
      )}
    </div>
  );
}

function SettingsSidebar({ project, setProject, projectId, captionStyle, setCaptionStyle, captionTick, setCaptionTick, captionYPosition, setCaptionYPosition, captionScale, setCaptionScale, captionBlend, setCaptionBlend, hlText, setHlText, hlBg, setHlBg, headlineYPosition, setHeadlineYPosition, headlineXPosition, setHeadlineXPosition, headlineScale, setHeadlineScale, headlineStyle, setHeadlineStyle, fontId, setFontId, logoUrl, setLogoUrl, logoPosition, setLogoPosition, toast, colorSettings, setColorSettings }) {
  const { t: tI18n } = useEditorLang();
  const refreshProject = () => fetch(`/api/project?id=${projectId}`).then(r => r.json()).then(setProject).catch(() => {});

  // #3: طبّق انتقالة واحدة على كل لقطات البي رول/السبلت دفعة وحدة (تُحفظ في
  // motionCodes[i].transition — نفس الحقل الذي تقرأه المعاينة والرندر).
  const applyGlobalTransition = async (trId) => {
    const codes = project?.motionCodes || [];
    const targets = codes.map((m, i) => ({ m, i })).filter(({ m }) => m.type === "broll" || m.type === "split");
    if (!targets.length) { toast?.error?.("لا توجد لقطات بي رول/سبلت"); return; }
    setProject({ ...project, motionCodes: codes.map((m) => (m.type === "broll" || m.type === "split") ? { ...m, transition: trId } : m) });
    try {
      await Promise.all(targets.map(({ i }) =>
        fetch("/api/project/update-broll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, motionIndex: i, transition: trId }) })
      ));
      toast?.success?.(`الانتقالة على الكل (${targets.length}): ${TRANSITIONS.find((t) => t.id === trId)?.label || trId}`);
    } catch { toast?.error?.("فشل تطبيق الانتقالة"); }
  };

  const headlineText = project.headlines?.[0] || "العنوان";

  const currentFontId = fontId || DEFAULT_FONT_ID;
  const customFonts = project?.customFonts || [];
  // Match the picker entries to either a built-in font or a user upload so
  // the "current font" preview always shows the right family.
  const currentFont =
    FONTS.find((f) => f.id === currentFontId)
    || (customFonts.find((f) => f.id === currentFontId) && (() => {
      const cf = customFonts.find((f) => f.id === currentFontId);
      const safe = String(cf.name).replace(/'/g, "");
      return { ...cf, family: `'${safe}', 'IBM Plex Sans Arabic', Arial, sans-serif` };
    })())
    || FONTS[0];

  const handleFontUpload = async (file) => {
    if (!file) return;
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!["ttf", "otf", "woff", "woff2"].includes(ext)) {
      toast.error("نوع الملف غير مدعوم — استعمل ttf/otf/woff/woff2");
      return;
    }
    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("file", file);
    try {
      const res = await fetch("/api/project/upload-font", { method: "POST", body: fd });
      const data = await res.json();
      if (data.error) { toast.error(data.error); return; }
      toast.success("تم رفع الخط — اختره من القائمة");
      // Optimistic refresh + auto-select the newly uploaded font
      const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
      setProject(proj);
      if (data.font?.id && setFontId) setFontId(data.font.id);
    } catch (err) {
      toast.error("فشل رفع الخط: " + err.message);
    }
  };

  const handleFontDelete = async (fId) => {
    try {
      await fetch(`/api/project/upload-font?id=${projectId}&fontId=${fId}`, { method: "DELETE" });
      const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
      setProject(proj);
      if (currentFontId === fId && setFontId) setFontId(DEFAULT_FONT_ID);
      toast.success("تم حذف الخط");
    } catch (err) { toast.error(err.message); }
  };

  return (
    <div>
      <details className="sidebar-accordion acc-green" open>
        <summary>{tI18n.sections.captionStyle}</summary>
        <div className="accordion-content">
          <CaptionStylePicker captionStyle={captionStyle} setCaptionStyle={setCaptionStyle} projectId={projectId} />
          {/* تك الكابشن — تحت اختيار الستايل مباشرة. مخفي مع نتفليكس (نصّه يظهر
              كسطر كامل بلا حركة كلمة-بكلمة، فالتك بلا معنى هناك).
              مفتاح تشغيل + قائمة منسدلة تظهر عند التفعيل فقط (طلب المستخدم).
              القيمة معرّف صوت لا bool؛ والمشاريع القديمة تخزّن true ⇒ تُقرأ tick1.
              الأصوات الثلاثة بنفس المستوى (0.25) — الاختلاف بالطابع لا بالعلوّ. */}
          {captionStyle !== "netflix" && (() => {
            const cur = captionTick === true ? "tick1" : (captionTick || "");
            const play = (id) => {
              const o = CAPTION_TICK_SOUNDS[id];
              if (!o) return;
              try { const a = new Audio(sfxUrl(o.file)); a.volume = o.volume; a.play().catch(() => {}); } catch {}
            };
            return (
              <div style={{ marginTop: "10px" }}>
                <label style={{
                  display: "flex", alignItems: "center", gap: "8px",
                  padding: "8px 10px", background: "var(--bg-tertiary, #1a1a1a)",
                  borderRadius: "6px", cursor: "pointer", border: "1px solid var(--border, #2a2a2a)",
                }}>
                  <input
                    type="checkbox"
                    checked={!!captionTick}
                    onChange={(e) => setCaptionTick(e.target.checked ? "tick1" : false)}
                    style={{ accentColor: "#cbd5e1", cursor: "pointer", width: "14px", height: "14px" }}
                  />
                  <span style={{ fontSize: "12px", fontWeight: 600 }}>🔊 صوت تك مع الكابشن</span>
                </label>

                {captionTick && (
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", margin: "8px 2px 0" }}>
                    <select
                      value={cur}
                      onChange={(e) => setCaptionTick(e.target.value)}
                      style={{
                        flex: 1, fontSize: "11.5px", padding: "6px 8px",
                        background: "rgba(255,255,255,0.06)", color: "var(--text-primary)",
                        border: "1px solid var(--border, #2a2a2a)", borderRadius: "5px", cursor: "pointer",
                      }}
                    >
                      {Object.values(CAPTION_TICK_SOUNDS).map((o) => (
                        <option key={o.id} value={o.id}>{o.label}</option>
                      ))}
                    </select>
                    <button
                      type="button" title="استمع للصوت المختار"
                      onClick={() => play(cur)}
                      style={{
                        background: "rgba(255,255,255,0.06)", border: "1px solid var(--border, #2a2a2a)",
                        borderRadius: "5px", cursor: "pointer", color: "var(--text-primary)",
                        fontSize: "12px", padding: "5px 9px", lineHeight: 1,
                      }}
                    >▶</button>
                  </div>
                )}

                {captionTick && (
                  <p style={{ fontSize: "10px", color: "var(--text-secondary)", margin: "6px 2px 0", lineHeight: 1.5 }}>
                    {captionStyle === "dialogue" ? "تك مع ظهور كل جملة." : "تك مع ظهور كل كلمة."}
                  </p>
                )}
              </div>
            );
          })()}
          {/* وضع الدمج (Composite) — لكل الأنماط عدا «هايلايت» و«نتفليكس»:
              لهما خلفية صلبة والدمج يقلبها لعكسها فيضيع المقصود منهما. */}
          {captionStyle !== "highlight" && captionStyle !== "netflix" && (
            <label style={{
              display: "flex", alignItems: "center", gap: "8px", marginTop: "12px",
              padding: "8px 10px", background: "var(--bg-tertiary, #1a1a1a)",
              borderRadius: "6px", cursor: "pointer", border: "1px solid var(--border, #2a2a2a)",
            }}>
              <input
                type="checkbox"
                checked={!!captionBlend}
                onChange={(e) => setCaptionBlend?.(e.target.checked ? "difference" : "")}
                style={{ accentColor: "#cbd5e1", cursor: "pointer", width: "14px", height: "14px" }}
              />
              <span style={{ fontSize: "12px", fontWeight: 600, flex: 1 }}>🎛️ وضع الدمج (Difference)</span>
            </label>
          )}
          {captionStyle !== "highlight" && captionStyle !== "netflix" && captionBlend && (
            <p style={{ fontSize: "10px", color: "var(--text-secondary)", margin: "6px 2px 0", lineHeight: 1.5 }}>
              النص يطرح ألوان ما خلفه — يظهر عكس لون الخلفية تلقائياً.
            </p>
          )}

          {/* ألوان «هايلايت» — تظهر مع هذا النمط فقط. الافتراضي أسود على أبيض. */}
          {captionStyle === "highlight" && (
            <div style={{ marginTop: "12px", display: "grid", gap: "6px" }}>
              {[
                { label: "لون الخط", val: hlText ?? "#000000", set: setHlText, def: "#000000" },
                { label: "لون الهايلايت", val: hlBg ?? "#ffffff", set: setHlBg, def: "#ffffff" },
              ].map((row) => (
                <div key={row.label} style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "11.5px", fontWeight: 600, flex: 1 }}>{row.label}</span>
                  <span style={{
                    width: 16, height: 16, borderRadius: 3, background: row.val,
                    border: "1px solid var(--border, #2a2a2a)", flexShrink: 0,
                  }} />
                  <NamedColorSelect value={row.val} onChange={(v) => row.set?.(v)} />
                  {row.val.toLowerCase() !== row.def && (
                    <button type="button" onClick={() => row.set?.(row.def)}
                      style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer", fontSize: "9px", textDecoration: "underline" }}>
                      إرجاع
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* حجم الكابشن — بجانب التحريك. يُطبَّق كـscale على غلاف السطر في
              caption-layer فيكبر النص وخلفيته معاً لكل الأنماط الستة. */}
          <div style={{ marginTop: "12px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "4px" }}>
              <span style={{ fontSize: "12px", fontWeight: 600 }}>🔡 حجم الكابشن</span>
              <span style={{ fontSize: "10px", color: "var(--text-secondary)" }}>
                {Math.round((captionScale ?? 1) * 100)}%
              </span>
            </div>
            <input
              type="range" min={60} max={180} step={5}
              value={Math.round((captionScale ?? 1) * 100)}
              onChange={(e) => setCaptionScale?.(parseInt(e.target.value, 10) / 100)}
              style={{ width: "100%", accentColor: "#cbd5e1", cursor: "pointer" }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "9px", color: "var(--text-secondary)", marginTop: "2px" }}>
              <span>أصغر</span>
              <button type="button" onClick={() => setCaptionScale?.(1)}
                style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer", fontSize: "9px", textDecoration: "underline" }}>
                إرجاع
              </button>
              <span>أكبر</span>
            </div>
          </div>

          {/* موضع الكابشن عمودياً — يخدم كل الأنماط من مكان واحد (captionY في
              caption-layer)، فالمعاينة والرندر يتحركان معاً. */}
          <div style={{ marginTop: "12px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "4px" }}>
              <span style={{ fontSize: "12px", fontWeight: 600 }}>↕️ موضع الكابشن</span>
              <span style={{ fontSize: "10px", color: "var(--text-secondary)" }}>
                {(captionYPosition || 0) === 0 ? "افتراضي" : `${captionYPosition > 0 ? "+" : ""}${captionYPosition}`}
              </span>
            </div>
            <input
              type="range" min={-20} max={40} step={1}
              value={captionYPosition || 0}
              onChange={(e) => setCaptionYPosition?.(parseInt(e.target.value, 10))}
              style={{ width: "100%", accentColor: "#cbd5e1", cursor: "pointer" }}
            />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "9px", color: "var(--text-secondary)", marginTop: "2px" }}>
              <span>أسفل</span>
              <button type="button" onClick={() => setCaptionYPosition?.(0)}
                style={{ background: "transparent", border: "none", color: "var(--text-secondary)", cursor: "pointer", fontSize: "9px", textDecoration: "underline" }}>
                إرجاع
              </button>
              <span>أعلى</span>
            </div>
          </div>
        </div>
      </details>
      
      {/* Font Selector — applies to caption + headline */}
      <details className="sidebar-accordion acc-blue">
        <summary>{tI18n.sections.font}</summary>
        <div className="accordion-content">
          <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginBottom: "8px" }}>
            الخط الحالي: <strong style={{ fontFamily: currentFont.family }}>{currentFont.name}</strong>
          </p>
          {/* Upload custom font */}
          <label className="btn btn-sm btn-secondary" style={{ width: "100%", fontSize: "11px", cursor: "pointer", textAlign: "center", display: "block", marginBottom: "8px" }}>
            📁 رفع خط مخصص
            <input type="file" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2"
              style={{ display: "none" }}
              onChange={(e) => handleFontUpload(e.target.files?.[0])} />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
            {customFonts.map((font) => {
              const selected = currentFontId === font.id;
              const safe = String(font.name).replace(/'/g, "");
              const family = `'${safe}', 'IBM Plex Sans Arabic', Arial, sans-serif`;
              return (
                <div key={font.id} style={{ position: "relative" }}>
                  <button
                    onClick={() => setFontId && setFontId(font.id)}
                    style={{
                      padding: "10px 8px", width: "100%",
                      background: selected ? "rgba(201,160,78,0.15)" : "rgba(255,255,255,0.03)",
                      border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                      borderRadius: "8px", cursor: "pointer", textAlign: "center",
                      fontFamily: family, fontSize: "16px",
                      color: "var(--text-primary)", direction: "rtl",
                    }}
                    title={font.name}
                  >
                    <div style={{ fontWeight: 700, marginBottom: "2px" }}>أبجد</div>
                    <div style={{ fontSize: "9px", color: "var(--text-tertiary)", fontFamily: "system-ui" }}>★ {font.name}</div>
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); handleFontDelete(font.id); }}
                    style={{ position: "absolute", top: 2, left: 2, background: "rgba(231,76,60,0.85)", border: "none", color: "#fff", borderRadius: "4px", width: 18, height: 18, fontSize: 10, lineHeight: "16px", padding: 0, cursor: "pointer" }}
                    title="حذف الخط"
                  >✕</button>
                </div>
              );
            })}
            {FONTS.map((font) => {
              const selected = currentFontId === font.id;
              return (
                <button
                  key={font.id}
                  onClick={() => setFontId && setFontId(font.id)}
                  style={{
                    padding: "10px 8px",
                    background: selected ? "rgba(201,160,78,0.15)" : "rgba(255,255,255,0.03)",
                    border: `1px solid ${selected ? "var(--accent)" : "var(--border)"}`,
                    borderRadius: "8px",
                    cursor: "pointer",
                    textAlign: "center",
                    transition: "all 0.15s ease",
                    fontFamily: font.family,
                    fontSize: "16px",
                    color: "var(--text-primary)",
                    direction: "rtl",
                  }}
                  title={font.name}
                >
                  <div style={{ fontWeight: 700, marginBottom: "2px" }}>أبجد</div>
                  <div style={{ fontSize: "9px", color: "var(--text-tertiary)", fontFamily: "system-ui" }}>{font.name}</div>
                </button>
              );
            })}
          </div>
        </div>
      </details>

      {/* ف٥: أقسام العنوان (النص/الموضع/الحجم/الستايل) انتقلت إلى تبويب «الهوك». */}
      <div style={{ padding: "10px 12px", fontSize: "11px", color: "var(--text-tertiary)", background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", borderRadius: "8px", margin: "4px 0" }}>
        📰 إعدادات العنوان (الهدلاين) صارت في تبويب <strong style={{ color: "var(--text-primary)" }}>🪝 الهوك</strong>.
      </div>

      
      {/* الشعار (Logo) — بلا أكورديون. بدون شعار: زر ＋ رفع ظاهر. مع وجود شعار:
          صف يعرضه، والتخصيص (الموضع/الحذف) ينبثق على اليمين عند مرور الماوس. */}
      <LogoField
        logoUrl={logoUrl} setLogoUrl={setLogoUrl}
        logoPosition={logoPosition} setLogoPosition={setLogoPosition}
        projectId={projectId} toast={toast} refreshProject={refreshProject}
      />

      
      {/* Color Correction — Professional */}
      {/* Iconify line-md icons — animated SVG overlays positioned above
          captions. AI proposes 3-6 from the transcript; user can add more,
          search, change color/size/time/position. The live overlay handles
          drag + resize on the stage itself. */}
      <IconsAccordion project={project} setProject={setProject} projectId={projectId} toast={toast} />

      {colorSettings && setColorSettings && (
        <details className="sidebar-accordion acc-indigo">
          <summary>{tI18n.sections.colorGrading}</summary>
          <div className="accordion-content">
            {/* Audit (May 2026):
                The previous panel had 8 controls but only ~half affected the
                player. CSS filters can't do highlights/shadows/sharpen, and
                the player exposes saturation/temperature/tint/vibrance which
                weren't in the UI. Replaced with the controls that ACTUALLY
                render on both the preview <video> and the exported file. */}
            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--text-tertiary)", marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>إضاءة وتباين</div>
              {[
                { key: "brightness", label: "Exposure", min: 50, max: 150, def: 100 },
                { key: "contrast", label: "Contrast", min: 50, max: 200, def: 100 },
              ].map(({ key, label, min, max, def }) => (
                <div key={key} style={{ marginBottom: "5px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "10px", color: "var(--text-secondary)" }}>{label}</span>
                    <span style={{ fontSize: "9px", color: "var(--text-tertiary)", fontFamily: "monospace", minWidth: "28px", textAlign: "right" }}>{colorSettings[key] ?? def}</span>
                  </div>
                  <input type="range" min={min} max={max} value={colorSettings[key] ?? def}
                    onChange={(e) => setColorSettings(prev => ({ ...prev, [key]: parseInt(e.target.value) }))}
                    style={{ width: "100%", accentColor: "var(--accent)", height: "3px", cursor: "pointer" }}
                  />
                </div>
              ))}
            </div>

            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--text-tertiary)", marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>الألوان</div>
              {[
                { key: "saturation", label: "Saturation", min: 0, max: 200, def: 100 },
                { key: "vibrance", label: "Vibrance", min: 0, max: 200, def: 100 },
                { key: "temperature", label: "Temperature", min: -100, max: 100, def: 0 },
                { key: "tint", label: "Tint", min: -100, max: 100, def: 0 },
              ].map(({ key, label, min, max, def }) => (
                <div key={key} style={{ marginBottom: "5px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "10px", color: "var(--text-secondary)" }}>{label}</span>
                    <span style={{ fontSize: "9px", color: "var(--text-tertiary)", fontFamily: "monospace", minWidth: "28px", textAlign: "right" }}>{colorSettings[key] ?? def}</span>
                  </div>
                  <input type="range" min={min} max={max} value={colorSettings[key] ?? def}
                    onChange={(e) => setColorSettings(prev => ({ ...prev, [key]: parseInt(e.target.value) }))}
                    style={{ width: "100%", accentColor: "var(--accent)", height: "3px", cursor: "pointer" }}
                  />
                </div>
              ))}
            </div>

            <div style={{ marginBottom: "12px" }}>
              <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--text-tertiary)", marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>تأثيرات</div>
              {[
                { key: "blur", label: "Blur", min: 0, max: 20, def: 0 },
                { key: "vignette", label: "Vignette", min: 0, max: 100, def: 0 },
                { key: "grain", label: "Film Grain", min: 0, max: 100, def: 0 },
              ].map(({ key, label, min, max, def }) => (
                <div key={key} style={{ marginBottom: "5px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "10px", color: "var(--text-secondary)" }}>{label}</span>
                    <span style={{ fontSize: "9px", color: "var(--text-tertiary)", fontFamily: "monospace", minWidth: "28px", textAlign: "right" }}>{colorSettings[key] ?? def}</span>
                  </div>
                  <input type="range" min={min} max={max} value={colorSettings[key] ?? def}
                    onChange={(e) => setColorSettings(prev => ({ ...prev, [key]: parseInt(e.target.value) }))}
                    style={{ width: "100%", accentColor: "#64748b", height: "3px", cursor: "pointer" }}
                  />
                </div>
              ))}
            </div>

            <button className="btn btn-sm btn-secondary" style={{ width: "100%", fontSize: "10px" }}
              onClick={() => setColorSettings({ brightness: 100, contrast: 100, saturation: 100, temperature: 0, tint: 0, vibrance: 100, blur: 0, vignette: 0, grain: 0 })}>
              🔄 Reset All
            </button>
          </div>
        </details>
      )}

      {/* #3: انتقالة موحّدة تُطبّق على كل لقطات البي رول/السبلت دفعة واحدة */}
      <details style={{ marginBottom: "10px" }}>
        <summary style={{ cursor: "pointer", fontSize: "12px", fontWeight: 700, padding: "8px 0" }}>{tI18n.sections.transition}</summary>
        <div style={{ padding: "4px 0" }}>
          <div style={{ fontSize: "10px", color: "var(--text-tertiary)", marginBottom: "8px", lineHeight: 1.5 }}>اختر انتقالة تُطبَّق على <b>كل</b> لقطات البي رول/السبلت دفعة وحدة.</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px" }}>
            {TRANSITIONS.map((tr) => (
              <button key={tr.id} className="btn btn-sm btn-secondary"
                onClick={() => applyGlobalTransition(tr.id)}
                style={{ fontSize: "10px", padding: "6px 4px", textAlign: "center" }}>
                {tr.label}
              </button>
            ))}
          </div>
        </div>
      </details>
    </div>
  );
}

export default memo(SettingsSidebar);
