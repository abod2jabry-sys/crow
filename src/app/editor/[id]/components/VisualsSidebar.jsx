"use client";
import { memo, useState, useEffect, useRef } from "react";
import { useEditorLang } from "@/lib/editor-i18n";
import { notify } from "@/lib/notify";
import { formatTime, hideDragImage, setDragDuration } from "./helpers";

function VisualsSidebar({ project, setProject, projectId, effectiveOriginalTime, generatingBroll, regenerating, setRegenerating, seekTo, toast, setPreviewVideoUrl, handleSaveAndRebuild }) {
  const { t: tI18n } = useEditorLang();
  const [addingBroll, setAddingBroll] = useState(null);
  const [replacingBroll, setReplacingBroll] = useState(null);
  const [brollSearchInput, setBrollSearchInput] = useState("");
  const [viewMode, setViewMode] = useState("list");

  // === Unified visual search (Pexels videos + Wikipedia/Commons + Pexels photos) ===
  // User ask: "بدي بمكان واحد يستعرض اللقطات المقترح من بكسل ومن المتصفح".
  // Replaces the two separate stock/image search buttons with a single
  // ranked panel that fans out across all sources.
  const [unifiedQuery, setUnifiedQuery] = useState("");
  const [unifiedResults, setUnifiedResults] = useState([]);
  const [unifiedLoading, setUnifiedLoading] = useState(false);
  const [unifiedSeenUrls, setUnifiedSeenUrls] = useState([]); // for "more" exclusion
  const [unifiedRetryCount, setUnifiedRetryCount] = useState(0); // bumps each "نتائج ثانية" click
  const [unifiedFilter, setUnifiedFilter] = useState("all"); // all | video | image
  // م٧: تبويب المصدر — ستوك (Pexels) vs المتصفح (Wikipedia/Commons حالياً).
  const [unifiedSource, setUnifiedSource] = useState("all"); // all | stock | browser
  const isStockSource = (s) => (s || "").startsWith("pexels");

  // ── مقاس بطاقات الميديا (تكبير/تصغير) ──
  // المستخدم يتحكم بحجم المصغّرات من (− +)؛ القيمة بالبكسل تُمرَّر كمتغيّر CSS
  // للشبكة وتُحفظ محلياً فتبقى بين الجلسات.
  const CARD_MIN = 56, CARD_MAX = 150, CARD_STEP = 14;
  // القراءة من التخزين المحلي داخل مُهيّئ useState (lazy init) بدل useEffect —
  // فلا يحصل رندر أول بمقاس خاطئ ثم رندر ثانٍ يصحّحه.
  const [cardSize, setCardSize] = useState(() => {
    if (typeof window === "undefined") return 78;
    const v = parseInt(window.localStorage.getItem("ve_media_card") || "", 10);
    return Number.isFinite(v) && v >= 56 && v <= 150 ? v : 78;
  });
  const bumpCard = (delta) => {
    setCardSize((prev) => {
      const next = Math.max(CARD_MIN, Math.min(CARD_MAX, prev + delta));
      try { localStorage.setItem("ve_media_card", String(next)); } catch {}
      return next;
    });
  };
  const gridVars = { "--media-card": `${cardSize}px` };
  const zoomBtn = {
    width: 20, height: 20, lineHeight: "18px", textAlign: "center", padding: 0,
    fontSize: 13, fontWeight: 700, cursor: "pointer", borderRadius: 5,
    background: "rgba(255,255,255,0.06)", color: "var(--text-secondary)",
    border: "1px solid var(--border)",
  };
  const zoomControls = (
    <div style={{ display: "flex", alignItems: "center", gap: 3 }} title="حجم اللقطات">
      <button style={zoomBtn} onClick={() => bumpCard(-CARD_STEP)} disabled={cardSize <= CARD_MIN}>−</button>
      <button style={zoomBtn} onClick={() => bumpCard(CARD_STEP)} disabled={cardSize >= CARD_MAX}>＋</button>
    </div>
  );


  // === Idea shelf — staging area for clips before placing them ===
  // User asked: "بدي بخانة معرض الافكار البصرية ... اقدر احملها واعرضها".
  // Stored server-side now (was localStorage) so the AI agent can read it
  // and prefer the user's curated shelf over a fresh web search.
  const shelf = project?.shelf || [];
  const callShelf = async (action, payload = {}) => {
    try {
      const r = await fetch("/api/project/shelf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, action, ...payload }),
      });
      const d = await r.json();
      if (d.shelf) setProject((p) => ({ ...p, shelf: d.shelf }));
      return d;
    } catch (e) { toast.error("فشل تحديث المعرض"); return null; }
  };
  const addToShelf = async (item) => {
    if (!item?.url) return;
    if (shelf.some((s) => s.url === item.url)) {
      toast.info("اللقطة موجودة بالمعرض");
      return;
    }
    await callShelf("add", { item });
    toast.success("📚 أُضيفت للمعرض");
  };
  const removeFromShelf = (url) => callShelf("remove", { url });
  const clearShelf = () => callShelf("clear");

  // Regenerate sources — user picks what feeds into the next pass.
  // All three on by default → full "smart pass" (gallery → motion → internet).
  // wipeAll = start from a blank canvas (drops manual clips too — user
  // explicitly asked for "احذف الموجود" behaviour).
  const [regenSources, setRegenSources] = useState({
    useGallery: true, useMotion: true, useInternet: true, wipeAll: true,
  });

  // === Lightbox preview ===
  // User ask: "احتاج يكون عندي امكانية اضغط على اللقطات يلي بالمعرض وتكبر
  // واشغلها واشوفها". Opens a fullscreen overlay with the clip playing/
  // viewable + actions (place on timeline, remove, close).
  const [lightbox, setLightbox] = useState(null);
  // Close on ESC for keyboard parity.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e) => { if (e.key === "Escape") setLightbox(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  // Unified "drop a file from your device into the gallery". Uploads to the
  // project + adds the resulting URL to the shelf. Same workflow whether the
  // user clicks the upload button or drops files on the gallery zone.
  const uploadToGallery = async (files) => {
    if (!files?.length) return;
    let added = 0;
    for (const file of files) {
      if (!file.type.startsWith("video/") && !file.type.startsWith("image/")) continue;
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("file", file);
      // shelfOnly skips the motion_codes insert — the file ends up in the
      // project dir but stays off the timeline until the user explicitly
      // places it.
      fd.append("shelfOnly", "1");
      try {
        const r = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
        const d = await r.json();
        if (d.error) { toast.error(d.error); continue; }
        if (d.filename) {
          const isImg = /\.(jpe?g|png|webp|gif)$/i.test(d.filename);
          await callShelf("add", { item: {
            id: `local-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,
            url: `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(d.filename)}`,
            thumbnail: `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(d.filename)}`,
            title: file.name,
            source: "upload",
            kind: isImg ? "image" : "video",
            duration: 3,
            attribution: "ملف خاص",
          }});
          added++;
        }
      } catch (e) { toast.error(`${file.name}: ${e.message}`); }
    }
    if (added > 0) toast.success(`📚 أُضيف ${added} للمعرض`);
  };

  const runUnifiedSearch = async ({ smart = false, retry = false } = {}) => {
    const q = unifiedQuery.trim();
    if (!q) return;
    setUnifiedLoading(true);
    try {
      // Fresh search: reset retry counter. Retry: bump it so each click
      // genuinely advances the Pexels/Wikipedia paging AND triggers a new
      // AI-rephrased angle set, guaranteeing different results each press.
      let nextRetry = unifiedRetryCount;
      if (retry) {
        nextRetry = unifiedRetryCount + 1;
        setUnifiedRetryCount(nextRetry);
      } else {
        nextRetry = 0;
        setUnifiedRetryCount(0);
      }
      const page = retry ? nextRetry + 1 : 1;
      const r = await fetch("/api/project/unified-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: q,
          mode: unifiedFilter === "all" ? "all" : unifiedFilter,
          page,
          // Retry button REPLACES the visible results (per user spec) instead
          // of appending, but we still feed every previously-seen URL into
          // excludeUrls so the new page can't echo anything the user has
          // already rejected. Server-side dedup + smart=true on retry give
          // fresh angles each press.
          excludeUrls: retry ? unifiedSeenUrls : [],
          smart: smart || retry,
        }),
      });
      const d = await r.json();
      const fresh = d.results || [];
      setUnifiedResults(fresh);
      // Accumulate the seen set so subsequent retries keep cycling forward.
      setUnifiedSeenUrls(prev => {
        const all = [...prev, ...fresh.map((x) => x.url)];
        return Array.from(new Set(all)).slice(-100); // cap memory
      });
    } catch (e) {
      toast.error("فشل البحث: " + e.message);
    }
    setUnifiedLoading(false);
  };

  const placeOnTimeline = async (item) => {
    toast.info("⏳ جاري الإضافة...");
    try {
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("videoUrl", item.url);
      fd.append("startTime", String(Math.round(effectiveOriginalTime)));
      fd.append("duration", String(Math.min(item.duration || 3, 5)));
      const r = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
      const d = await r.json();
      if (d.error) { toast.error(d.error); return; }
      toast.success("✅ أُضيفت على التايم لاين");
      refreshProject();
    } catch (e) { toast.error(e.message); }
  };

  const refreshProject = () => fetch(`/api/project?id=${projectId}`).then(r => r.json()).then(setProject);
  // Legacy `searchStock` and `addStockToProject` were removed when the
  // unified search panel landed — `placeOnTimeline` (defined above) now
  // covers both video + image cases through the same upload-broll path.

  // === م٨: لقطات/موشن موجودة فعلاً على التايم لاين (من motionCodes) ===
  // تُعرض فوق المعرض في قسم ميديا موحّد غير قابل للطي. الشيلف (لقطات غير
  // مضافة) يبقى تحت كصف صغير قابل للسحب.
  const motionCodes = project?.motionCodes || [];
  // الموشن **لا يُعرض هنا** — مكانه تبويب «موشن» وحده. لوحة الميديا للقطات
  // الحقيقية فقط (بي رول/سبلت)، فما تنحشر ببطاقات 🎬 ما فيها لقطة تُشاف.
  const timelineClips = motionCodes
    .map((mc, idx) => ({ mc, idx }))
    .filter(({ mc }) => mc && mc.filename && mc.type !== "motion");
  const fileUrl = (mc) => `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(mc.filename)}`;
  // ‎#t=0.1‎ يجبر المتصفح يفكّ إطاراً فعلياً ويعرضه كمصغّرة. بدونه الفيديو
  // يطلع مربعاً أسود (خصوصاً السبلت) فما يبين للمستخدم إلا الشارة النصية.
  const posterUrl = (mc) => `${fileUrl(mc)}#t=0.1`;
  // وصف مختصر يقول «اللقطة عن ايش» تحت المصغّرة.
  const clipDesc = (mc) =>
    (mc.motionDescription || mc.description || mc.brollKeywords || "")
      .toString()
      .replace(/\s*-\w+/g, "")   // كلمات الاستبعاد (‎-woman -kid‎) مو وصفاً للمستخدم
      .trim()
      .slice(0, 60);
  const isImgName = (fn) => /\.(jpg|jpeg|png|webp|gif|avif)$/i.test(fn || "");
  const clipStartTime = (mc) => mc.customStartTime ?? mc.originalStartTime ?? 0;
  const clipTypeLabel = (t) => (t === "split" ? "سبلت" : t === "motion" ? "موشن" : "بي رول");
  const clipTypeColor = (t) => (t === "split" ? "#a78bfa" : t === "motion" ? "#34d399" : "#60a5fa");
  const removeTimelineClip = async (idx) => {
    try {
      await fetch("/api/project/update-broll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: idx, action: "delete" }),
      });
      toast.success("حُذفت من التايم لاين");
      if (setPreviewVideoUrl) setPreviewVideoUrl(null);
      refreshProject();
    } catch (e) { toast.error("فشل الحذف"); }
  };

  return (
    <div className="visuals-list">
      {/* === UNIFIED SEARCH PANEL ===
          Replaces the two old buttons (Pexels Stock + Image search). Mixes
          videos AND images from all sources in one ranked grid, with a
          "نتائج ثانية" button that AI-rephrases the query and excludes
          already-seen results. Each card has BOTH a "place on timeline"
          button AND a "shelf" button so the user can collect ideas without
          committing to placement. */}
      <details className="sidebar-accordion acc-indigo" open>
        <summary>{tI18n.sections.searchClips}</summary>
        <div className="accordion-content" style={{ marginTop: "8px", background: "rgba(99,102,241,0.02)", borderRadius: "8px" }}>
            <div style={{ fontSize: "10px", color: "var(--text-tertiary)", marginBottom: "6px", textAlign: "center" }}>
              مفاهيم عامة (قهوة، طبيعة) أو أسماء معروفة (Steve Jobs، iPhone، كلود)
            </div>
            <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
              <input
                className="input"
                placeholder="ابحث بالعربي أو الإنجليزي…"
                value={unifiedQuery}
                onChange={(e) => setUnifiedQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && runUnifiedSearch()}
                style={{ flex: 1, fontSize: "12px", padding: "6px 10px" }}
              />
              <button
                className="btn btn-sm btn-primary"
                style={{ fontSize: "11px" }}
                disabled={unifiedLoading || !unifiedQuery.trim()}
                onClick={() => runUnifiedSearch()}
              >
                {unifiedLoading ? "⏳" : "🔍"}
              </button>
            </div>
            {/* الخيارات كقوائم منسدلة بدل صفّين من الأزرار — أوفر للمساحة
                (اللوحة ضيّقة) وتُظهر الخيار المختار مكتوباً بدل تخمينه من اللون. */}
            <div style={{ display: "flex", gap: "6px", marginBottom: "8px" }}>
              <label style={{ flex: 1, display: "block" }}>
                <span style={{ display: "block", fontSize: "9px", color: "var(--text-tertiary)", marginBottom: "2px" }}>المصدر</span>
                <select
                  className="media-select"
                  value={unifiedSource}
                  onChange={(e) => setUnifiedSource(e.target.value)}
                >
                  <option value="all">{tI18n.options.allSources}</option>
                  <option value="stock">{tI18n.options.stock}</option>
                  <option value="browser">{tI18n.options.web}</option>
                </select>
              </label>
              <label style={{ flex: 1, display: "block" }}>
                <span style={{ display: "block", fontSize: "9px", color: "var(--text-tertiary)", marginBottom: "2px" }}>النوع</span>
                <select
                  className="media-select"
                  value={unifiedFilter}
                  onChange={(e) => setUnifiedFilter(e.target.value)}
                >
                  <option value="all">{tI18n.options.all}</option>
                  <option value="video">{tI18n.options.video}</option>
                  <option value="image">{tI18n.options.images}</option>
                </select>
              </label>
            </div>

            {unifiedResults.length > 0 && (
              <>
                <div className="media-grid" style={{ ...gridVars, maxHeight: "320px", overflowY: "auto", paddingBottom: "4px" }}>
                  {unifiedResults
                    .filter((it) => unifiedFilter === "all" || it.kind === unifiedFilter)
                    .filter((it) => unifiedSource === "all" || (unifiedSource === "stock" ? isStockSource(it.source) : !isStockSource(it.source)))
                    .map((item) => (
                      <div key={item.id}
                        style={{ borderRadius: "6px", overflow: "hidden", border: "1px solid var(--border)", position: "relative", background: "#000" }}
                        draggable
                        onDragStart={(e) => { hideDragImage(e); setDragDuration(e, item.duration || 2.5); e.dataTransfer.setData("text/plain", JSON.stringify({ type: "stock-video", url: item.url, duration: item.duration || 2.5 })); }}
                        title={`${item.title}\n${item.attribution}`}>
                        <div className="media-thumb"><img src={item.thumbnail || item.url} alt={item.title} /></div>
                        <div style={{ position: "absolute", top: "2px", right: "2px", background: "rgba(0,0,0,0.75)", color: "#fff", fontSize: "8px", padding: "1px 4px", borderRadius: "3px" }}>
                          {item.kind === "video" ? "🎬" : "🖼️"} {item.source.replace("pexels-", "p-").replace("wikipedia-", "wiki-")}
                        </div>
                        <div style={{ display: "flex", padding: "3px", gap: "3px" }}>
                          <button
                            onClick={() => placeOnTimeline(item)}
                            style={{ flex: 1, fontSize: "9px", padding: "3px 0", background: "var(--accent)", color: "#000", border: "none", borderRadius: "3px", cursor: "pointer", fontWeight: 600 }}
                            title="ضع على التايم لاين عند المؤشر"
                          >+ تايملاين</button>
                          <button
                            onClick={() => addToShelf(item)}
                            style={{ flex: 1, fontSize: "9px", padding: "3px 0", background: "rgba(255,255,255,0.08)", color: "var(--text-primary)", border: "1px solid var(--border)", borderRadius: "3px", cursor: "pointer" }}
                            title="احفظ بالمعرض للمراجعة لاحقاً"
                          >📚 معرض</button>
                        </div>
                      </div>
                    ))}
                </div>
                <div style={{ display: "flex", gap: "6px", marginTop: "8px" }}>
                  <button
                    onClick={() => runUnifiedSearch({ retry: true })}
                    disabled={unifiedLoading}
                    style={{ flex: 1, fontSize: "10px", padding: "6px", background: "rgba(99,102,241,0.2)", color: "#a5b4fc", border: "1px solid rgba(99,102,241,0.4)", borderRadius: "6px", cursor: "pointer", fontWeight: 600 }}
                    title="يجلب نتائج مختلفة كل ضغطة (صفحة جديدة + زوايا ذكاء + استبعاد المعروض)"
                  >
                    {unifiedLoading ? "⏳" : `🎲 نتائج ثانية${unifiedRetryCount > 0 ? ` (#${unifiedRetryCount + 1})` : ""}`}
                  </button>
                  <button
                    onClick={() => { setUnifiedResults([]); setUnifiedSeenUrls([]); setUnifiedRetryCount(0); }}
                    style={{ fontSize: "10px", padding: "6px 10px", background: "rgba(255,255,255,0.05)", color: "var(--text-secondary)", border: "1px solid var(--border)", borderRadius: "6px", cursor: "pointer" }}
                  >مسح</button>
                </div>
              </>
            )}
            {unifiedResults.length === 0 && !unifiedLoading && unifiedQuery && (
              <p style={{ fontSize: "11px", color: "var(--text-tertiary)", textAlign: "center" }}>ما لقيت نتائج — جرب كلمات ثانية</p>
            )}
          </div>
      </details>

      {/* Legacy "Upload from device" accordion REMOVED — uploads now happen
          inside the gallery section below so the user has one place for
          both internet-curated and personal clips. */}

      
      {/* === م٨: قسم الميديا الموحّد (غير قابل للطي — يبقى ظاهر دائماً) ===
          فوق: المقاطع/الموشن الموجودة فعلاً على التايم لاين (من motionCodes).
          تحت: معرض الأفكار (لقطات غير مضافة) قابلة للسحب والإضافة.
          باقي الأقسام (البحث) تبقى قابلة للطي. */}
      <div className="media-pinned" style={{ border: "1px solid rgba(251,191,36,0.25)", borderRadius: "10px", padding: "10px", marginTop: "8px", background: "rgba(251,191,36,0.03)" }}>
        <div style={{ fontSize: "12px", fontWeight: 800, color: "#fbbf24", marginBottom: "8px", display: "flex", alignItems: "center", gap: "6px" }}>
          🎬 الميديا
        </div>

        {/* ── على التايم لاين ── المقاطع/الموشن المضافة فعلاً */}
        <div style={{ marginBottom: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
            <span style={{ fontSize: "10px", fontWeight: 700, color: "var(--text-secondary)" }}>
              على التايم لاين ({timelineClips.length})
            </span>
            {zoomControls}
          </div>
          {timelineClips.length === 0 ? (
            <p style={{ fontSize: "10px", color: "var(--text-tertiary)", margin: "0 0 4px", textAlign: "center" }}>
              ما فيه لقطات مضافة بعد — اسحب من المعرض تحت أو ابحث فوق
            </p>
          ) : (
            <div className="media-grid" style={{ ...gridVars, maxHeight: "260px", overflowY: "auto" }}>
              {timelineClips.map(({ mc, idx }) => {
                const desc = clipDesc(mc);
                return (
                <div
                  key={`tl-${idx}`}
                  onClick={() => seekTo && seekTo(clipStartTime(mc))}
                  title={`${clipTypeLabel(mc.type)}${desc ? ` — ${desc}` : ""}\nاضغط للانتقال لموضعها`}
                  style={{
                    borderRadius: "6px", overflow: "hidden", position: "relative",
                    background: "#000", cursor: "pointer",
                    border: `1px solid ${clipTypeColor(mc.type)}55`,
                  }}
                >
                  <div className="media-thumb">
                    {isImgName(mc.filename) ? (
                      <img src={fileUrl(mc)} alt={clipTypeLabel(mc.type)} />
                    ) : (
                      <video src={posterUrl(mc)} muted playsInline preload="metadata" />
                    )}
                  </div>
                  <div style={{ position: "absolute", top: 2, right: 2, background: "rgba(0,0,0,0.8)", color: clipTypeColor(mc.type), fontSize: 8, padding: "1px 5px", borderRadius: 3, fontWeight: 800 }}>
                    {clipTypeLabel(mc.type)}
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); removeTimelineClip(idx); }}
                    title="حذف من التايم لاين"
                    style={{ position: "absolute", top: 2, left: 2, fontSize: "9px", padding: "1px 6px", background: "rgba(231,76,60,0.85)", color: "#fff", border: "none", borderRadius: "3px", cursor: "pointer", fontWeight: 700 }}
                  >✕</button>
                  {/* «اللقطة عن ايش» — السبلت خصوصاً كان يبين شارة بلا أي دلالة. */}
                  {desc && (
                    <div style={{
                      position: "absolute", bottom: 0, left: 0, right: 0,
                      background: "linear-gradient(transparent, rgba(0,0,0,0.88))",
                      color: "#e5e7eb", fontSize: 9, lineHeight: 1.3, padding: "8px 4px 3px",
                      whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                    }}>{desc}</div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ── المعرض ── لقطات غير مضافة، قابلة للسحب ── */}
        <div className="accordion-content">
          <div style={{ fontSize: "10px", fontWeight: 700, color: "var(--text-secondary)", marginBottom: "6px" }}>
            📚 لقطات جاهزة للإضافة ({shelf.length})
          </div>
          {/* المستطيل الكبير يظهر فقط لما المعرض فاضي — طلب المستخدم: بعد رفع أول
              لقطة يختفي، وتصير الإضافة بالسحب على الشبكة أو زر «＋ رفع» الصغير. */}
          {shelf.length === 0 && (
          <div
            onDragOver={(e) => { e.preventDefault(); e.currentTarget.style.background = "rgba(251,191,36,0.15)"; }}
            onDragLeave={(e) => { e.currentTarget.style.background = "rgba(251,191,36,0.05)"; }}
            onDrop={async (e) => {
              e.preventDefault();
              e.currentTarget.style.background = "rgba(251,191,36,0.05)";
              await uploadToGallery(Array.from(e.dataTransfer?.files || []));
            }}
            style={{
              padding: "10px", marginBottom: "8px",
              background: "rgba(251,191,36,0.05)",
              border: "1px dashed rgba(251,191,36,0.4)",
              borderRadius: "8px", textAlign: "center",
              transition: "background 0.15s",
            }}
          >
            <label style={{ cursor: "pointer", display: "block" }}>
              <div style={{ fontSize: "18px", marginBottom: "2px" }}>📁</div>
              <div style={{ fontSize: "11px", color: "#fbbf24", fontWeight: 700 }}>
                اسحب لقطاتك هنا أو اضغط للرفع — تنضاف للمعرض
              </div>
              <div style={{ fontSize: "9px", color: "var(--text-tertiary)", marginTop: "2px" }}>
                فيديو أو صور · ما تنوضع على التايم لاين تلقائياً
              </div>
              <input
                type="file"
                accept="video/*,image/*"
                multiple
                style={{ display: "none" }}
                onChange={async (e) => {
                  await uploadToGallery(Array.from(e.target.files || []));
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          )}

          {shelf.length > 0 && (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                <span style={{ fontSize: "10px", color: "var(--text-tertiary)" }}>
                  اضغط أي بطاقة للتكبير والتشغيل
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  {/* زر رفع صغير بدل المستطيل الكبير */}
                  <label style={{ fontSize: "9px", color: "#fbbf24", background: "rgba(251,191,36,0.12)", border: "1px solid rgba(251,191,36,0.4)", borderRadius: "4px", padding: "2px 7px", cursor: "pointer", fontWeight: 700 }}>
                    ＋ رفع
                    <input
                      type="file"
                      accept="video/*,image/*"
                      multiple
                      style={{ display: "none" }}
                      onChange={async (e) => {
                        await uploadToGallery(Array.from(e.target.files || []));
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <button
                    onClick={clearShelf}
                    style={{ fontSize: "9px", color: "var(--text-tertiary)", background: "transparent", border: "none", cursor: "pointer" }}
                  >مسح الكل</button>
                </div>
              </div>
              {/* الشبكة نفسها صارت منطقة إفلات — اسحب لقطة جنب اللقطات الموجودة. */}
              <div
                onDragOver={(e) => { e.preventDefault(); e.currentTarget.style.outline = "2px dashed rgba(251,191,36,0.5)"; }}
                onDragLeave={(e) => { e.currentTarget.style.outline = "none"; }}
                onDrop={async (e) => {
                  e.preventDefault();
                  e.currentTarget.style.outline = "none";
                  await uploadToGallery(Array.from(e.dataTransfer?.files || []));
                }}
                className="media-grid"
                style={{ ...gridVars, maxHeight: "260px", overflowY: "auto", borderRadius: "6px", outlineOffset: "2px", transition: "outline 0.15s" }}>
                {shelf.map((item) => (
                  <div
                    key={item.url}
                    style={{
                      borderRadius: "6px", overflow: "hidden",
                      border: "1px solid rgba(251,191,36,0.3)",
                      position: "relative", background: "#000",
                      cursor: "zoom-in",
                    }}
                    draggable
                    onDragStart={(e) => { hideDragImage(e); setDragDuration(e, item.duration || 2.5); e.dataTransfer.setData("text/plain", JSON.stringify({ type: "stock-video", url: item.url, duration: item.duration || 2.5 })); }}
                    onClick={() => setLightbox(item)}
                    title={`${item.title || ""} — اضغط للمعاينة`}
                  >
                    <div className="media-thumb"><img src={item.thumbnail || item.url} alt={item.title} /></div>
                    {item.source === "upload" && (
                      <div style={{ position: "absolute", top: 2, right: 2, background: "rgba(0,0,0,0.75)", color: "#fbbf24", fontSize: 8, padding: "1px 4px", borderRadius: 3, fontWeight: 700 }}>
                        ⬆ خاص
                      </div>
                    )}
                    {/* لقطة اقترحها الـAI للحظة معيّنة من الفيديو — نعرض اللحظة
                        حتى يعرف المستخدم وين مكانها المقصود قبل ما يسحبها. */}
                    {item.aiSuggested && (
                      <>
                        <div style={{ position: "absolute", top: 2, right: 2, background: "rgba(0,0,0,0.8)", color: "#cbd5e1", fontSize: 8, padding: "1px 4px", borderRadius: 3, fontWeight: 700 }}>
                          ✨ مقترحة
                        </div>
                        <div
                          onClick={(e) => { e.stopPropagation(); seekTo && seekTo(item.momentSec || 0, { isOutputTime: true }); }}
                          title={item.momentText || "انتقل للحظة"}
                          style={{ position: "absolute", bottom: 26, left: 2, background: "rgba(0,0,0,0.8)", color: "#e5e7eb", fontSize: 8, padding: "1px 5px", borderRadius: 3, fontWeight: 700, cursor: "pointer" }}
                        >⏱ {formatTime(item.momentSec || 0)}</div>
                      </>
                    )}
                    {item.kind === "video" && (
                      <div style={{ position: "absolute", top: 2, left: 2, background: "rgba(0,0,0,0.75)", color: "#fff", fontSize: 8, padding: "1px 4px", borderRadius: 3 }}>
                        🎬
                      </div>
                    )}
                    <div style={{ display: "flex", padding: "3px", gap: "3px" }} onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => placeOnTimeline(item)}
                        style={{ flex: 1, fontSize: "9px", padding: "3px 0", background: "var(--accent)", color: "#000", border: "none", borderRadius: "3px", cursor: "pointer", fontWeight: 600 }}
                      >+ تايملاين</button>
                      <button
                        onClick={() => removeFromShelf(item.url)}
                        style={{ fontSize: "9px", padding: "3px 6px", background: "rgba(231,76,60,0.2)", color: "#e74c3c", border: "1px solid rgba(231,76,60,0.4)", borderRadius: "3px", cursor: "pointer" }}
                      >✕</button>
                    </div>
                  </div>
                ))}
              </div>
              <p style={{ fontSize: "9px", color: "var(--text-tertiary)", margin: "6px 0 0", textAlign: "center" }}>
                اسحب البطاقة للتايم لاين أو اطلب من المساعد الذكي يستعمل المعرض
              </p>
            </>
          )}
        </div>
      </div>

      {/* === LIGHTBOX === fullscreen preview when a shelf card is clicked */}
      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          style={{
            position: "fixed", inset: 0, zIndex: 9999,
            background: "rgba(0,0,0,0.92)",
            display: "flex", alignItems: "center", justifyContent: "center",
            padding: "40px",
            cursor: "zoom-out",
          }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{ position: "relative", maxWidth: "90vw", maxHeight: "90vh", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
            <button
              onClick={() => setLightbox(null)}
              style={{ position: "absolute", top: -36, left: 0, background: "rgba(255,255,255,0.1)", color: "#fff", border: "none", padding: "6px 12px", borderRadius: 6, cursor: "pointer", fontSize: 12 }}
              title="إغلاق (ESC)"
            >✕ إغلاق</button>
            {(lightbox.kind === "video" || /\.(mp4|mov|webm|mkv|m4v)$/i.test(lightbox.url)) ? (
              <video
                src={lightbox.url}
                controls
                autoPlay
                playsInline
                style={{ maxWidth: "90vw", maxHeight: "75vh", borderRadius: 8, background: "#000" }}
              />
            ) : (
              <img
                src={lightbox.url}
                alt={lightbox.title}
                style={{ maxWidth: "90vw", maxHeight: "75vh", borderRadius: 8, objectFit: "contain", background: "#000" }}
              />
            )}
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "center" }}>
              <div style={{ color: "#fff", fontSize: 13, fontWeight: 600 }}>{lightbox.title}</div>
              {lightbox.attribution && (
                <div style={{ color: "var(--text-tertiary)", fontSize: 11 }}>· {lightbox.attribution}</div>
              )}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                onClick={async () => { await placeOnTimeline(lightbox); setLightbox(null); }}
                style={{ padding: "8px 16px", background: "var(--accent)", color: "#000", border: "none", borderRadius: 6, cursor: "pointer", fontWeight: 700, fontSize: 12 }}
              >+ ضع على التايم لاين</button>
              <button
                onClick={() => { removeFromShelf(lightbox.url); setLightbox(null); }}
                style={{ padding: "8px 16px", background: "rgba(231,76,60,0.2)", color: "#e74c3c", border: "1px solid rgba(231,76,60,0.5)", borderRadius: 6, cursor: "pointer", fontSize: 12 }}
              >🗑️ حذف من المعرض</button>
            </div>
          </div>
        </div>
      )}

      
      {/* Regenerate visual ideas — with source picker */}
      <details className="sidebar-accordion acc-red" open>
        <summary>{tI18n.sections.regenerate}</summary>
        <div className="accordion-content">
          <p style={{ fontSize: "10px", color: "var(--text-tertiary)", marginBottom: "8px" }}>
            اختر المصادر اللي يستعملها الـ AI. عند تشغيل الكل:
            أولاً يحلل لقطات المعرض ويختار المعبّر منها، ثم يضيف موشن للمفاهيم،
            ثم يبحث في النت لباقي الجمل. يحترم نسب التوزيع (موشن 33% · سبلت 20% · بي رول 10%).
          </p>
          {[
            { id: "useGallery", label: "📚 لقطات المعرض", color: "#fbbf24" },
            { id: "useMotion", label: "✨ موشن جرافيكس", color: "#a78bfa" },
            { id: "useInternet", label: "🌐 لقطات من النت (Pexels)", color: "#60a5fa" },
            { id: "wipeAll", label: "🧹 ابدأ من الصفر (احذف الموجود حتى اليدوي)", color: "#f87171" },
          ].map((src) => (
            <label key={src.id} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "6px 8px", background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)", borderRadius: "6px", marginBottom: "5px", cursor: "pointer", fontSize: "11px" }}>
              <input
                type="checkbox"
                checked={!!regenSources[src.id]}
                onChange={(e) => setRegenSources((s) => ({ ...s, [src.id]: e.target.checked }))}
                style={{ accentColor: src.color, cursor: "pointer" }}
              />
              <span style={{ color: src.color, fontWeight: 600 }}>{src.label}</span>
            </label>
          ))}
          <button
            className="btn btn-sm"
            disabled={regenerating || !(regenSources.useGallery || regenSources.useMotion || regenSources.useInternet)}
            title={!(regenSources.useGallery || regenSources.useMotion || regenSources.useInternet) ? "اختر مصدر واحد على الأقل" : ""}
            style={{ width: "100%", fontSize: "11px", marginTop: "6px", background: regenerating ? "rgba(52,152,219,0.1)" : "rgba(52,152,219,0.25)", color: "#3498db", border: "1px solid rgba(52,152,219,0.45)" }}
            onClick={async () => {
              const picks = [
                regenSources.useGallery && "المعرض",
                regenSources.useMotion && "الموشن",
                regenSources.useInternet && "النت",
              ].filter(Boolean).join(" + ");
              const wipeNote = regenSources.wipeAll
                ? "كل اللقطات الموجودة (حتى اليدوية) رح تنحذف."
                : "اللقطات المرفوعة يدوياً محفوظة، الـ AI القديم بس يتبدل.";
              if (!picks) { toast.error("اختر مصدر واحد على الأقل"); return; }
              if (!(await notify.confirm({ title: `إعادة توزيع الأفكار باستخدام: ${picks}؟`, message: wipeNote, confirmText: "وزّع من جديد", danger: regenSources.wipeAll }))) return;
              setRegenerating(true);
              try {
                const res = await fetch("/api/project/regenerate-with-options", {
                  method: "POST", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ projectId, ...regenSources }),
                });
                const data = await res.json();
                if (data.error) { toast.error(data.error); setRegenerating(false); return; }
                const p = data.placed || {};
                toast.success(`📚${p.gallery || 0} · ✨${p.motion || 0} · 🌐${p.internet || 0}`);
                const proj = await fetch(`/api/project?id=${projectId}`).then((r) => r.json());
                setProject(proj);
                if (setPreviewVideoUrl) setPreviewVideoUrl(null);
                if (handleSaveAndRebuild) { try { await handleSaveAndRebuild(); } catch {} }
              } catch (e) { toast.error(e.message); }
              setRegenerating(false);
            }}
          >{regenerating ? "⏳ جاري التحليل والتوزيع..." : "🚀 ابدأ التوليد"}</button>
        </div>
      </details>

      {/* Legacy "لقطاتك المرفوعة" panel REMOVED — user uploads now go into
          the unified gallery above so "ملفاتي" and "بحث من النت" share one
          surface. The AI auto-placement that used to live here is still
          available via the chat assistant. */}

      {/* View toggle + title for Motion Cards */}
      <details className="sidebar-accordion acc-purple" open>
        <summary>
          ✨ الأفكار البصرية (التايم لاين)
        </summary>
        <div className="accordion-content">
          <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", marginBottom: "10px" }}>
            <div style={{ display: "flex", gap: "2px", background: "rgba(255,255,255,0.06)", borderRadius: "6px", padding: "2px" }}>
              <button onClick={() => setViewMode("list")} style={{ padding: "4px 8px", border: "none", borderRadius: "4px", fontSize: "11px", cursor: "pointer", background: viewMode === "list" ? "var(--accent)" : "transparent", color: viewMode === "list" ? "#000" : "var(--text-secondary)" }}>☰ قائمة</button>
              <button onClick={() => setViewMode("grid")} style={{ padding: "4px 8px", border: "none", borderRadius: "4px", fontSize: "11px", cursor: "pointer", background: viewMode === "grid" ? "var(--accent)" : "transparent", color: viewMode === "grid" ? "#000" : "var(--text-secondary)" }}>▦ شبكة</button>
            </div>
          </div>

      
{/* Motion cards — Grid or List */}
      {project.motionCodes && project.motionCodes.length > 0 ? (
        viewMode === "grid" ? (
          /* === GRID VIEW === */
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            {project.motionCodes.map((m, idx) => {
              const segInfo = project?.segmentData?.segments?.[m.segmentIndex];
              return (
                <div key={idx} onClick={() => { if (segInfo) seekTo(segInfo.start); }}
                  style={{ borderRadius: "8px", border: `1px solid ${m.type === 'broll' ? 'rgba(46,204,113,0.3)' : m.type === 'split' ? 'rgba(155,89,182,0.3)' : 'rgba(52,152,219,0.3)'}`, background: m.type === 'broll' ? 'rgba(46,204,113,0.05)' : m.type === 'split' ? 'rgba(155,89,182,0.05)' : 'rgba(52,152,219,0.05)', overflow: "hidden", cursor: "pointer", transition: "border-color 0.15s" }}
                  draggable={(m.type === 'broll' || m.type === 'split') && !!m.filename}
                  onDragStart={(e) => { hideDragImage(e); setDragDuration(e, m.customDuration || 2); if (m.filename) e.dataTransfer.setData("text/plain", JSON.stringify({motionIndex: idx, filename: m.filename, type: "sidebar-broll"})); }}>
                  {/* Thumbnail */}
                  {((m.type === 'broll' || m.type === 'split') && m.filename) ? (
                    (() => {
                      const isImg = m.filename.match(/\.(jpg|jpeg|png|webp|gif)$/i);
                      return isImg ? (
                        <img src={`/api/video?id=${projectId}&type=file&filename=${m.filename}`} style={{ width: "100%", height: "80px", objectFit: "cover" }} />
                      ) : (
                        <video src={`/api/video?id=${projectId}&type=file&filename=${m.filename}`} style={{ width: "100%", height: "80px", objectFit: "cover" }} muted loop autoPlay playsInline />
                      );
                    })()
                  ) : (
                    <div style={{ width: "100%", height: "80px", display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(255,255,255,0.03)", fontSize: "24px" }}>
                      {m.type === 'broll' ? (generatingBroll.has(idx) ? '⏳' : '📹') : m.type === 'split' ? (generatingBroll.has(idx) ? '⏳' : '🔀') : '✨'}
                    </div>
                  )}
                  {/* Info */}
                  <div style={{ padding: "6px 8px" }}>
                    <div style={{ fontSize: "9px", fontWeight: 700, color: m.type === 'broll' ? '#2ecc71' : m.type === 'split' ? '#9b59b6' : '#3498db', marginBottom: "2px" }}>{m.type === 'broll' ? 'بي-رول' : m.type === 'split' ? 'سبلت' : 'موشن'}</div>
                    <p style={{ fontSize: "10px", margin: 0, color: "var(--text-secondary)", lineHeight: "1.3", overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{m.motionDescription || m.brollKeywords || ''}</p>
                    {segInfo && <span style={{ fontSize: "9px", color: "var(--text-tertiary)" }}>{formatTime(segInfo.start)}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* === LIST VIEW (existing) === */
          project.motionCodes.map((m, idx) => {
            const segInfo = project?.segmentData?.segments?.[m.segmentIndex];
            return (
              <div key={idx} className={`motion-card motion-type-${m.type}`}
                draggable={(m.type === 'broll' || m.type === 'split') && !!m.filename}
                onDragStart={(e) => { hideDragImage(e); setDragDuration(e, m.customDuration || 2); if (m.filename) e.dataTransfer.setData("text/plain", JSON.stringify({motionIndex: idx, filename: m.filename, type: "sidebar-broll"})); }}
                style={m.type === 'broll' && m.filename ? {cursor: "grab"} : {}}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                  <span style={{ fontWeight: 800, fontSize: "13px", color: m.type === 'broll' ? '#2ecc71' : m.type === 'split' ? '#9b59b6' : '#3498db' }}>{m.type === 'broll' ? '🎥 بي-رول' : m.type === 'split' ? '🔀 سبلت' : '✨ موشن'}</span>
                  {segInfo && <span style={{ fontSize: "11px", fontWeight: "bold", background: "rgba(255,255,255,0.1)", padding: "2px 6px", borderRadius: "4px" }}>تبدأ عند {formatTime(segInfo.start)}</span>}
                </div>
                <p style={{ fontSize: "13px", margin: "0 0 8px 0", color: "#eee", lineHeight: "1.4", cursor: "pointer" }} onClick={() => { if (segInfo) seekTo(segInfo.start); }}>{m.motionDescription || m.brollKeywords}</p>
                {m.type === 'broll' && !m.filename && (
                  <BrollGeneratePanel idx={idx} projectId={projectId} generatingBroll={generatingBroll} toast={toast} refreshProject={refreshProject} />
                )}
                {m.type === 'broll' && m.filename && (
                  <BrollFilePanel idx={idx} m={m} projectId={projectId} project={project}
                    replacingBroll={replacingBroll} setReplacingBroll={setReplacingBroll}
                    brollSearchInput={brollSearchInput} setBrollSearchInput={setBrollSearchInput}
                    seekTo={seekTo} toast={toast} refreshProject={refreshProject} setProject={setProject} />
                )}
                {m.type === 'motion' && (
                  <MotionEditPanel idx={idx} m={m} projectId={projectId} toast={toast} refreshProject={refreshProject} />
                )}
              </div>
            );
          })
        )
      ) : <p style={{ fontSize: "12px", color: "var(--text-secondary)", textAlign: "center", marginTop: "20px" }}>لم يقترح الذكاء الاصطناعي موشن لهذا المشروع بعد.</p>}
        </div>
      </details>
    </div>
  );
}

// حارس الضغط المزدوج لتوليد لقطة بالـAI.
//
// ليه ref مو state: كل ضغطة تكلّف ≈$0.15 نقداً. لو اعتمدنا على state فقط،
// ضغطتان سريعتان تقرآن نفس القيمة القديمة (React يجمّع التحديثات) فتنطلق
// عمليتان ويُدفع مرتين على نفس اللقطة. الـref يتحدّث **فوراً ومتزامناً**.
//
// والأهم: نُعلّم «مشغول» **قبل** فتح نافذة التأكيد لا بعدها — وإلا الضغطة
// الثانية تمر أثناء ما المستخدم يقرأ السؤال.
function useAiBrollGuard({ projectId, idx, toast, refreshProject }) {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const ok = await notify.confirm({
        title: "توليد لقطة بالذكاء الاصطناعي؟",
        message: "تكلفتها ≈ $0.15 وتاخذ دقيقة إلى دقيقتين.",
        confirmText: "ولّد",
      });
      if (!ok) return;
      toast.info("⏳ جاري التوليد... ممكن ياخذ دقيقة إلى دقيقتين");
      const res = await fetch("/api/project/generate-broll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: idx }),
      });
      const data = await res.json();
      if (data.error) { toast.error(data.error); return; }
      toast.success("تم توليد اللقطة!");
      refreshProject();
    } catch (e) {
      toast.error("تعذّر توليد اللقطة. جرّب مرة ثانية.");
      console.error("[visuals] generate-broll failed:", e);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return { busy, generate };
}

function BrollGeneratePanel({ idx, projectId, generatingBroll, toast, refreshProject }) {
  const ai = useAiBrollGuard({ projectId, idx, toast, refreshProject });
  return (
    <div style={{ padding: "16px", background: "rgba(155,89,182,0.1)", borderRadius: "6px", border: "1px dashed rgba(155,89,182,0.3)", textAlign: "center", marginBottom: "8px" }}>
      <p style={{ fontSize: "12px", color: "#9b59b6", margin: "0 0 8px" }}>
        {generatingBroll.has(idx) ? "⏳ جاري توليد اللقطة بالذكاء الاصطناعي..." : "📹 لقطة تحتاج توليد أو رفع"}
      </p>
      <div style={{ display: "flex", gap: "6px" }}>
        <button className="btn btn-sm" style={{ flex: 1, fontSize: "11px", background: "#9b59b6", color: "#fff", opacity: ai.busy ? 0.6 : 1 }}
          disabled={ai.busy} onClick={ai.generate}>
          {ai.busy ? "⏳ جاري التوليد…" : "🤖 توليد AI"}
        </button>
        <label className="btn btn-sm btn-secondary" style={{ flex: 1, fontSize: "11px", cursor: "pointer", textAlign: "center" }}>
          📁 رفع من الجهاز
          <input type="file" accept="video/*" style={{display:"none"}} onChange={async (e) => {
            const file = e.target.files?.[0]; if (!file) return;
            const fd = new FormData(); fd.append("projectId", projectId); fd.append("motionIndex", idx); fd.append("file", file);
            try {
              const res = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
              const data = await res.json(); if (data.error) { toast.error(data.error); return; }
              toast.success("✅ تم!"); refreshProject();
            } catch(e2) { toast.error(e2.message); }
          }} />
        </label>
      </div>
    </div>
  );
}

function BrollFilePanel({ idx, m, projectId, project, replacingBroll, setReplacingBroll, brollSearchInput, setBrollSearchInput, seekTo, toast, refreshProject, setProject }) {
  const ai = useAiBrollGuard({ projectId, idx, toast, refreshProject });
  return (
    <div style={{ marginBottom: "8px" }}>
      {(() => {
        const isImg = m.filename.match(/\.(jpg|jpeg|png|webp|gif)$/i);
        return isImg ? (
          <img src={`/api/video?id=${projectId}&type=file&filename=${m.filename}`}
            style={{ width: "100%", height: "120px", objectFit: "cover", borderRadius: "6px", border: "1px solid var(--border)" }} />
        ) : (
          <video src={`/api/video?id=${projectId}&type=file&filename=${m.filename}`}
            style={{ width: "100%", height: "120px", objectFit: "cover", borderRadius: "6px", border: "1px solid var(--border)" }}
            muted loop autoPlay playsInline />
        );
      })()}
      <div style={{ display: "flex", gap: "4px", marginTop: "6px", flexWrap: "wrap" }}>
        <button className="btn btn-sm btn-secondary" onClick={() => { const seg = project?.segmentData?.segments?.[m.segmentIndex]; if (seg) seekTo(seg.start); }} title="معاينة في المشغل">👁️ معاينة</button>
        <button className="btn btn-sm" style={{ background: "#2ecc71", color: "#000", flex: 1, fontSize: "10px" }} onClick={() => toast.success("✅ تم قبول اللقطة!")}>✔️ قبول</button>
        <button className="btn btn-sm btn-secondary" style={{ flex: 1, fontSize: "10px" }} onClick={() => { setReplacingBroll(idx); setBrollSearchInput(m.brollKeywords || ""); }}>🔍 بحث</button>
        <button className="btn btn-sm" style={{ flex: 1, fontSize: "10px", background: "rgba(155,89,182,0.2)", color: "#9b59b6", border: "none", opacity: ai.busy ? 0.6 : 1 }}
          disabled={ai.busy} onClick={ai.generate}>
          {ai.busy ? "⏳" : "🤖 AI"}
        </button>
        <label className="btn btn-sm" style={{ flex: 1, fontSize: "10px", background: "rgba(52,152,219,0.2)", color: "#3498db", border: "none", cursor: "pointer", textAlign: "center" }}>
          📁 رفع
          <input type="file" accept="video/*" style={{display:"none"}} onChange={async (e) => {
            const file = e.target.files?.[0]; if (!file) return;
            const fd = new FormData(); fd.append("projectId", projectId); fd.append("motionIndex", idx); fd.append("file", file);
            try {
              const res = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
              const data = await res.json(); if (data.error) { toast.error(data.error); return; }
              toast.success("✅ تم رفع اللقطة!"); refreshProject();
            } catch(e2) { toast.error(e2.message); }
          }} />
        </label>
      </div>

      {/* Replace form */}
      {replacingBroll === idx && (
        <div style={{ marginTop: "8px", padding: "8px", background: "var(--bg-primary)", borderRadius: "6px", border: "1px solid var(--accent)" }}>
          <label style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginBottom: "4px" }}>كلمات البحث الجديدة (بالإنجليزية):</label>
          <input className="input" value={brollSearchInput} onChange={(e) => setBrollSearchInput(e.target.value)} placeholder="مثال: coffee cup brewing" style={{ fontSize: "12px", padding: "6px", marginBottom: "6px" }} />
          <div style={{ display: "flex", gap: "6px" }}>
            <button className="btn btn-sm btn-primary" style={{ flex: 1, fontSize: "11px" }} onClick={async () => {
              try {
                await fetch("/api/project/replace-broll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, motionIndex: idx, newKeywords: brollSearchInput }) });
                toast.success("تم استبدال اللقطة!"); setReplacingBroll(null); refreshProject();
              } catch(e) { toast.error("خطأ: " + e.message); }
            }}>🔍 بحث واستبدال</button>
            <button className="btn btn-sm btn-secondary" style={{ fontSize: "11px" }} onClick={() => setReplacingBroll(null)}>إلغاء</button>
          </div>
        </div>
      )}
    </div>
  );
}

function MotionEditPanel({ idx, m, projectId, toast, refreshProject }) {
  // User ask: AI owns motion-type selection. The user only edits the description;
  // the AI decides which of the 7 SKILL patterns to use.
  return (
    <div style={{ marginTop: "6px" }}>
      <div style={{ marginBottom: "6px" }}>
        <span style={{ fontSize: "11px", color: "var(--text-muted)", fontStyle: "italic" }}>
          ✨ الذكاء الاصطناعي يختار نوع الموشن تلقائياً
        </span>
      </div>
      <textarea defaultValue={m.motionDescription || ""} placeholder="وصف فكرة الموشن..."
        style={{ width: "100%", fontSize: "12px", padding: "6px", borderRadius: "6px", border: "1px solid var(--border)", background: "var(--bg-primary)", color: "#fff", minHeight: "50px", resize: "vertical" }}
        id={`motion-desc-${idx}`} />
      <button className="btn btn-sm btn-primary" style={{ marginTop: "6px", width: "100%", fontSize: "11px" }} onClick={async () => {
        try {
          const desc = document.getElementById(`motion-desc-${idx}`)?.value;
          // newMotionType is intentionally omitted — backend will re-run the AI selector.
          const res = await fetch("/api/project/regenerate-motion", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId, motionIndex: idx, newDescription: desc })
          });
          const data = await res.json(); if (data.error) { toast.error(data.error); return; }
          toast.success("تم تحديث الموشن!"); refreshProject();
        } catch(e) { toast.error(e.message); }
      }}>🔄 إعادة توليد الموشن</button>
    </div>
  );
}

export default memo(VisualsSidebar);
