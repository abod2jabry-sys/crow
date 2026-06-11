"use client";
import { memo, useEffect, useState } from "react";
import { CAPTION_STYLES, HEADLINE_STYLES } from "./helpers";
import { FONTS, DEFAULT_FONT_ID } from "@/lib/fonts";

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
          iconName, time, duration: 2.5, x: 50, y: 28, size: 160, color: colored ? null : "#ffffff",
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
    setAiBusy(true);
    try {
      const r = await fetch("/api/project/icons/propose", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const d = await r.json();
      if (d.error) toast?.error?.(d.error);
      else toast?.success?.(`تم اقتراح ${d.icons?.length || 0} أيقونات`);
      await refresh();
    } catch (e) { toast?.error?.("فشل اقتراح الأيقونات"); }
    setAiBusy(false);
  };

  return (
    <details className="sidebar-accordion acc-indigo">
      <summary>🎯 الأيقونات المتحركة</summary>
      <div className="accordion-content">
        <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
          <button className="btn btn-sm" disabled={aiBusy} onClick={aiPropose} style={{ flex: 1, fontSize: 11 }}>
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
                      <input type="color" value={ic.color || "#ffffff"}
                        onChange={(e) => updateIcon(ic.id, { color: e.target.value })}
                        style={{ width: 22, height: 18, border: "none", padding: 0, cursor: "pointer", background: "transparent" }} />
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
    </details>
  );
}

function SettingsSidebar({ project, setProject, projectId, captionStyle, setCaptionStyle, headlineYPosition, setHeadlineYPosition, headlineXPosition, setHeadlineXPosition, headlineScale, setHeadlineScale, headlineStyle, setHeadlineStyle, fontId, setFontId, logoUrl, setLogoUrl, logoPosition, setLogoPosition, toast, colorSettings, setColorSettings }) {
  const refreshProject = () => fetch(`/api/project?id=${projectId}`).then(r => r.json()).then(setProject).catch(() => {});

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
        <summary>📝 شكل النص المتحرك (الكابشن)</summary>
        <div className="accordion-content">
          <div className="caption-styles" style={{ marginBottom: "8px" }}>
            {CAPTION_STYLES.map((style) => (
              <div key={style.id} className={`caption-style-option ${captionStyle === style.id ? "selected" : ""}`} onClick={() => setCaptionStyle(style.id)}>
                <div className="caption-preview">
                  <span style={{ background: style.preview.bg, color: style.preview.color, borderRadius: style.preview.radius, padding: style.preview.padding, fontSize: style.preview.fontSize, fontWeight: style.preview.bold ? 700 : 400, textShadow: style.preview.shadow ? "0 2px 6px rgba(0,0,0,0.8)" : "none" }}>مثال</span>
                </div>
                <div className="caption-style-info"><h4>{style.name}</h4><p>{style.desc}</p></div>
              </div>
            ))}
          </div>
        </div>
      </details>
      
      {/* Font Selector — applies to caption + headline */}
      <details className="sidebar-accordion acc-blue">
        <summary>🔤 الخط (للكابشن والهدلاين)</summary>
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
      <div style={{ padding: "10px 12px", fontSize: "11px", color: "var(--text-tertiary)", background: "rgba(124,58,237,0.06)", border: "1px solid rgba(124,58,237,0.2)", borderRadius: "8px", margin: "4px 0" }}>
        📰 إعدادات العنوان (الهدلاين) صارت في تبويب <strong style={{ color: "#a78bfa" }}>🪝 الهوك</strong>.
      </div>

      
      {/* Logo Upload */}
      <details className="sidebar-accordion acc-teal">
        <summary>🏷️ الشعار (Logo)</summary>
        <div className="accordion-content">
          <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "8px" }}>
            {logoUrl ? (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flex: 1 }}>
                <img src={logoUrl} alt="logo" style={{ width: "40px", height: "40px", objectFit: "contain", borderRadius: "6px", border: "1px solid var(--border)" }} />
                <button onClick={() => setLogoUrl(null)} style={{ fontSize: "10px", color: "var(--error)", background: "none", border: "none", cursor: "pointer" }}>حذف</button>
              </div>
            ) : (
              <label className="btn btn-sm btn-secondary" style={{ flex: 1, fontSize: "11px", cursor: "pointer", textAlign: "center" }}>
                📁 رفع شعار
                <input type="file" accept="image/*" style={{display:"none"}} onChange={async (e) => {
                  const file = e.target.files?.[0];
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
                    } else {
                      throw new Error(data.error || "فشل الرفع");
                    }
                  } catch (err) {
                    setLogoUrl(URL.createObjectURL(file));
                    toast.info("الشعار معروض محلياً (قد لا يظهر بالرندر)");
                  }
                }} />
              </label>
            )}
          </div>
          {logoUrl && (
            <div style={{ display: "flex", gap: "4px" }}>
              <button className={`btn-mini ${logoPosition === "top-right" ? "active" : ""}`} onClick={() => setLogoPosition("top-right")}>↗ يمين فوق</button>
              <button className={`btn-mini ${logoPosition === "top-left" ? "active" : ""}`} onClick={() => setLogoPosition("top-left")}>↖ يسار فوق</button>
            </div>
          )}
        </div>
      </details>

      
      {/* Color Correction — Professional */}
      {/* Iconify line-md icons — animated SVG overlays positioned above
          captions. AI proposes 3-6 from the transcript; user can add more,
          search, change color/size/time/position. The live overlay handles
          drag + resize on the stage itself. */}
      <IconsAccordion project={project} setProject={setProject} projectId={projectId} toast={toast} />

      {colorSettings && setColorSettings && (
        <details className="sidebar-accordion acc-indigo">
          <summary>🎨 Color Grading</summary>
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
    </div>
  );
}

export default memo(SettingsSidebar);
