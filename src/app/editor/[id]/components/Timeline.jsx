"use client";
import { memo, useState, useEffect, useRef, useLayoutEffect } from "react";
import { useEditorLang } from "@/lib/editor-i18n";
import { formatTime, readDragDuration } from "./helpers";
import { computeOverlayPlan, keyOf as overlayKeyOf } from "../../../../lib/overlay-timing";
import { TRANSITIONS } from "../../../../lib/broll-transitions";

// حقول النص المنفصلة للقوالب متعددة النصوص (عنوان+نص، خطوات مرقّمة، اقتباس+مصدر)
// — نفس منطق مكتبة الموشن، حتى يعدّل المستخدم كل نص لوحده من كليك-يمين أيضاً.
function motionTextFields(template, p) {
  p = p || {};
  const join = (a) => (Array.isArray(a) ? a.join(" ") : "");
  if (template === "doc-reveal")
    return [{ key: "title", label: "العنوان", value: p.title || "" }, { key: "body", label: "نص الورقة", value: join(p.words) }];
  if (template === "arrow-trail")
    return [0, 1, 2].map((i) => ({ key: "pt" + i, label: `الخطوة ${i + 1}`, value: (Array.isArray(p.words) ? p.words : [])[i] || "" }));
  if (template === "quote-paper")
    return [{ key: "quote", label: "الاقتباس", value: join(p.words) }, { key: "source", label: "المصدر", value: p.source || "" }];
  if (template === "spotlight-num")
    return [{ key: "number", label: "الرقم", value: p.number || "1" }, { key: "text", label: "الجملة", value: join(p.words) }];
  return null; // قالب نص واحد
}
function motionFieldsToProps(template, current, vals) {
  const c = { ...(current || {}) };
  const splitW = (s) => String(s || "").trim().split(/\s+/).filter(Boolean);
  if (template === "doc-reveal") { c.title = String(vals.title ?? "").trim(); c.words = splitW(vals.body); }
  else if (template === "arrow-trail") { c.words = [vals.pt0, vals.pt1, vals.pt2].map((x) => String(x ?? "").trim()); }
  else if (template === "quote-paper") { c.words = splitW(vals.quote); c.source = String(vals.source ?? "").trim(); }
  else if (template === "spotlight-num") { c.number = String(vals.number ?? "").trim() || "1"; c.words = splitW(vals.text); }
  return c;
}

// موضع قائمة كليك-اليمين + حدّ ارتفاعها.
// كان `top: min(y, innerHeight - 150)` يفترض ارتفاعاً ثابتاً ١٥٠px — والقائمة
// تطول/تقصر حسب نوع العنصر (ومع الأسطر الثنائية اللغة صارت أطول)، فكانت
// خياراتها السفلية تخرج تحت حافة الشاشة بلا وصول.
// الآن: نقيس المتاح فعلياً، ونقلب القائمة فوق المؤشّر إن كان الأسفل ضيّقاً،
// ونعطيها maxHeight + تمريراً فلا يختفي خيار مهما طالت.
const CTX_MARGIN = 12;
function ctxMenuPos(cm) {
  if (typeof window === "undefined") return { top: cm.y, left: cm.x };
  const vh = window.innerHeight, vw = window.innerWidth;
  const below = vh - cm.y - CTX_MARGIN;
  const above = cm.y - CTX_MARGIN;
  // نفتح لأعلى فقط إذا كان الأعلى أوسع فعلاً ولا يكفي الأسفل لقائمة معقولة.
  const flipUp = below < 200 && above > below;
  const maxHeight = Math.max(140, flipUp ? above : below);
  return {
    top: flipUp ? undefined : Math.max(CTX_MARGIN, Math.min(cm.y, vh - CTX_MARGIN)),
    bottom: flipUp ? Math.max(CTX_MARGIN, vh - cm.y) : undefined,
    left: Math.max(CTX_MARGIN, Math.min(cm.x, vw - 170)),
    maxHeight,
    overflowY: "auto",
    overscrollBehavior: "contain",
  };
}

function Timeline({
  projectId, project, setProject,
  timelineRef, timelineItems, selectedItemIdx, setSelectedItemIdx,
  zoomLevel, setZoomLevel, originalDur, videoDuration,
  effectiveOriginalTime, dragging, setDragging,
  dragUndoPushedRef, generatingBroll,
  updateSegment, seekTo, handleTimelineClick,
  handleDeleteBroll, toast,
  hasUnsavedChanges, savingTimeline, handleSaveTimeline,
  rebuildingPreview, rebuildPreview,
  videoRef, isPlaying, currentTime,
  showOriginal, setShowOriginal,
  mergedView, setMergedView,
  previewVideoUrl, setPreviewVideoUrl,
  previewRendering, previewProgress, startPreviewRender, rendering,
  handleUndo, handleRedo, undoStackLen, redoStackLen,
  handleSplitAtTime,
  highlightedSegmentId,
  compareMode, setCompareMode,
  pushMotionUndo,
}) {
  // ترجمة عناصر قائمة كليك-اليمين — العربي يظهر تحت الإنجليزي.
  const { t: tI18n } = useEditorLang();
  const [contextMenu, setContextMenu] = useState(null);
  // لوحة تعديل الموشن: { idx, text, template, isIconCallout, hasImageSlot, icon,
  // color, imageUrl, curImage } — تظهر عند "عدّل النصوص" من قائمة الموشن.
  const [editMotion, setEditMotion] = useState(null);
  const [savingMotionText, setSavingMotionText] = useState(false);
  // بحث صور (Pexels/Wikipedia) داخل لوحة تعديل الموشن.
  const [imgSearch, setImgSearch] = useState({ q: "", results: [], loading: false });
  const [hoverTime, setHoverTime] = useState(null); // Used for snapping calculations if needed
  // Multi-select: array of {type, idx}. Cmd/Ctrl+click toggles, click selects single.
  const [selectedClips, setSelectedClips] = useState([]);
  // سحب مع عتبة: نبدأ السحب (setDragging) فوراً عند الضغط، لكن **لا نطبّق** تحريك/
  // تقليص الكليب إلا بعد تجاوز المؤشر 5px من نقطة الضغط. نخزّن نقطة الضغط (downX)
  // داخل كائن dragging نفسه لأن الضغط يقع في مكوّن OverlaysLayer المنفصل (مرّرناه
  // عبر setDragging). النقرة القصيرة تبقى تحديداً فقط بلا تحريك — شكوى المستخدم.
  const DRAG_THRESHOLD_PX = 5;

  // ─── م٥: زوم يثبت عند المؤشر (مو يرجع للبداية) ───────────────────────────
  // playPct مستقل عن الزوم (محسوب من الوقت)، فموضع المؤشر داخل المسار ثابت
  // نسبياً. نلتقط إزاحة المؤشر عن حافة العرض قبل الزوم، ونعيد ضبط scrollLeft
  // بعد إعادة الرسم حتى يبقى المؤشر تحت نفس نقطة الشاشة.
  const zoomAnchorRef = useRef(null);
  // عرض المسار بالبكسل — تُستخدم لاختيار تدرّج مسطرة الوقت (انظر NICE_STEPS).
  const rulerRef = useRef(null);
  const [rulerPx, setRulerPx] = useState(0);
  useEffect(() => {
    const measure = () => setRulerPx(rulerRef.current?.getBoundingClientRect().width || 0);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro && rulerRef.current) ro.observe(rulerRef.current);
    window.addEventListener("resize", measure);
    return () => { ro?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  const getPlayheadPct = () => {
    if (mergedView && project?.segmentData?.segments?.length) {
      const segsM = project.segmentData.segments;
      const outDurM = segsM.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0) || 1;
      let outT = 0;
      for (const seg of segsM) {
        if (effectiveOriginalTime >= seg.start && effectiveOriginalTime <= seg.end) { outT = (seg.outputStart || 0) + (effectiveOriginalTime - seg.start); break; }
        if (effectiveOriginalTime > seg.end) outT = (seg.outputStart || 0) + (seg.end - seg.start);
      }
      return (outT / outDurM) * 100;
    }
    return (effectiveOriginalTime / (originalDur || 1)) * 100;
  };
  const trackWidthPx = () => {
    const el = timelineRef.current;
    if (!el) return 0;
    return (el.firstElementChild?.offsetWidth || el.scrollWidth) - 65;
  };
  const changeZoomTo = (next) => {
    const el = timelineRef.current;
    const clamped = Math.max(1, Math.min(15, Math.round(next * 1000) / 1000));
    if (el) {
      const playheadX = 65 + (getPlayheadPct() / 100) * trackWidthPx();
      zoomAnchorRef.current = { viewportOffset: playheadX - el.scrollLeft };
    }
    setZoomLevel(clamped);
  };
  const changeZoomBy = (delta) => changeZoomTo(zoomLevel + delta);
  // Stable handle for window/wheel listeners so their useEffects don't
  // re-subscribe every render; .current closes over the latest zoomLevel.
  const changeZoomRef = useRef(null);
  changeZoomRef.current = { to: changeZoomTo, by: changeZoomBy };
  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const el = timelineRef.current;
    if (!anchor || !el) return;
    const playheadX = 65 + (getPlayheadPct() / 100) * trackWidthPx();
    let s = playheadX - anchor.viewportOffset;
    s = Math.max(0, Math.min(s, el.scrollWidth - el.clientWidth));
    el.scrollLeft = s;
    zoomAnchorRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomLevel]);
  const isClipSelected = (type, idx) => selectedClips.some((c) => c.type === type && c.idx === idx);
  const toggleClip = (type, idx, additive = false) => {
    setSelectedClips((prev) => {
      const exists = prev.some((c) => c.type === type && c.idx === idx);
      if (additive) {
        return exists ? prev.filter((c) => !(c.type === type && c.idx === idx)) : [...prev, { type, idx }];
      }
      // Single-select replaces
      return exists && prev.length === 1 ? [] : [{ type, idx }];
    });
  };
  // Backwards-compatible "selectedClip" wrapper for child components that expect single selection
  const selectedClip = selectedClips.length === 1 ? selectedClips[0] : null;
  const setSelectedClip = (clip) => {
    if (!clip) setSelectedClips([]);
    else setSelectedClips([clip]);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKey = (e) => {
      const tag = (e.target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || e.target?.isContentEditable) return;

      // Delete key behavior — depends on what's selected:
      //   1. Overlay clips (broll/motion/split) selected → remove them
      //   2. Otherwise, if a green segment (kept clip) is selected → mark as removed
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedClips.length > 0) {
          e.preventDefault();
          // احذف من الأعلى للأسفل وبالتسلسل (await) — الحذف بالفهرس، فلو انطلقت
          // الطلبات متزامنة قد يُحذف العنصر الغلط بعد إزاحة الفهارس.
          const sorted = [...selectedClips].sort((a, b) => b.idx - a.idx);
          (async () => { for (const c of sorted) await handleDeleteBroll(c.idx); })();
          setSelectedClips([]);
          return;
        }
        // Green segment delete — toggle kept clip to removed
        if (selectedItemIdx != null && timelineItems[selectedItemIdx]) {
          const item = timelineItems[selectedItemIdx];
          if (item.type === "keep") {
            e.preventDefault();
            updateSegment(item.id, "type", "remove");
            return;
          }
        }
      }
      if (e.key === "Escape") { setSelectedClips([]); setSelectedItemIdx && setSelectedItemIdx(null); return; }

      // Space → play/pause
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        const v = videoRef?.current; if (v) v.paused ? v.play() : v.pause();
        return;
      }

      // J / K / L → backward / pause / forward (industry standard)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (e.key === "j" || e.key === "J") {
          e.preventDefault();
          seekTo(Math.max(0, currentTime - 5), { isOutputTime: true });
          return;
        }
        if (e.key === "k" || e.key === "K") {
          e.preventDefault();
          const v = videoRef?.current; if (v) v.paused ? v.play() : v.pause();
          return;
        }
        if (e.key === "l" || e.key === "L") {
          e.preventDefault();
          seekTo(Math.min(videoDuration, currentTime + 5), { isOutputTime: true });
          return;
        }
      }

      // + / - → zoom in / out in 1/3 steps (anchored at the playhead — م٥).
      if (e.key === "+" || e.key === "=" || (e.shiftKey && e.key === "=")) {
        e.preventDefault();
        changeZoomRef.current?.by(1/3);
        return;
      }
      if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        changeZoomRef.current?.by(-1/3);
        return;
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [selectedClips, handleDeleteBroll, videoRef, seekTo, currentTime, videoDuration, setZoomLevel, selectedItemIdx, timelineItems, updateSegment, setSelectedItemIdx]);

  // Click outside to deselect. EXCEPTION: مقابض الحجم/الموضع على المعاينة
  // (`[data-clip-transform]`) — السحب عليها يبعث click يصل هنا، فبلا الاستثناء
  // يُلغى التحديد وتختفي المقابض مع كل تعديل. (لوحة السلايدرات القديمة أُزيلت.)
  useEffect(() => {
    const handleClickOutside = (e) => {
      // طلب المستخدم: التحديد يبقى لين يضغط على شي «غير الخط الزمني». فأي ضغط
      // داخل منطقة الخط الزمني نفسها (سحب المؤشر/المسطرة/المسارات) ما يلغي
      // التحديد — يُلغى فقط بالضغط خارج الخط الزمني (الفيديو/اللوحات) أو Esc.
      if (
        !e.target.closest(".broll-tl-clip")
        && !e.target.closest(".motion-tl-clip")
        && !e.target.closest(".split-tl-clip")
        && !e.target.closest(".overlay-tl-clip")
        // مقابض الحجم/الموضع على المعاينة: هي **خارج** التايم لاين، فبلا هذا
        // الاستثناء كل سحبة تُلغي التحديد وتختفي المقابض — فيضطر المستخدم
        // يعيد الضغط على الكليب مع كل تعديل. (نفس علّة لوحة التحويل أعلاه.)
        && !e.target.closest("[data-clip-transform]")
        && !(timelineRef.current && timelineRef.current.contains(e.target))
      ) {
        setSelectedClips([]);
        window.dispatchEvent(new CustomEvent("editor:clear-selection"));
      }
    };
    window.addEventListener("click", handleClickOutside);
    return () => window.removeEventListener("click", handleClickOutside);
  }, [timelineRef]);

  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    const handleWheel = (e) => {
      if (e.altKey) {
        // Alt = وضع الزوم. طلب المستخدم: الزوم بحركة **يمين/يسار** على التراك باد
        // بدل فوق/تحت. نقرأ المحور الأفقي فقط؛ الحركة العمودية مع Alt تُتجاهل
        // (نمنع السلوك الافتراضي حتى لا تسكرول الصفحة). البدائل للماوس العادي:
        // مفتاحا + / − وشريط الزوم.
        e.preventDefault();
        if (Math.abs(e.deltaX) >= 1) {
          changeZoomRef.current?.by(e.deltaX < 0 ? 1/3 : -1/3);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) return; // pinch/ctrl zoom (native) — يبقى كما هو
      // طلب المستخدم: سكرول عادي (فوق/تحت بالتراك باد) يحرّك التايم لاين
      // أفقياً (يمين/يسار) بدل ما يسكرول عمودياً افتراضياً.
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [timelineRef]);

  // سحب الكليبات على مستوى window — الجذر: معالجات mousemove/mouseup كانت على
  // عنصر التايم لاين فقط. مع الماوس الحقيقي يخرج المؤشر عمودياً من المسار القصير
  // بسهولة، فتذهب أحداث الحركة لعناصر أخرى ولا تصل المعالج (الكليب «يتجمّد»)،
  // و onMouseLeave يلغي السحب أصلاً. الحل: طوال وجود سحب فعّال نلتقط الحركة/الإفلات
  // من window ونعيد توجيهها إلى div التايم لاين (فقط حين يكون المؤشر خارجه، تفادياً
  // للتنفيذ المزدوج) بإحداثيات المؤشر الحقيقية — فيستمر السحب لأي مكان بحرّية.
  useEffect(() => {
    if (!dragging) return;
    const el = timelineRef.current;
    if (!el) return;
    const forward = (e) => {
      if (e.target instanceof Node && el.contains(e.target)) return; // داخل المسار: معالج React يشتغل مباشرة
      // pointercancel (النظام خطف الإصبع) يُمرَّر كـpointerup حتى ينتهي السحب
      // بدل ما يبقى الكليب ملتصقاً بالإصبع.
      const type = e.type === 'pointercancel' ? 'pointerup' : e.type;
      el.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true,
        pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
        clientX: e.clientX, clientY: e.clientY,
        button: e.button, buttons: e.buttons,
        altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey,
      }));
    };
    window.addEventListener('pointermove', forward, true);
    window.addEventListener('pointerup', forward, true);
    window.addEventListener('pointercancel', forward, true);
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none'; // منع تحديد النص أثناء السحب
    return () => {
      window.removeEventListener('pointermove', forward, true);
      window.removeEventListener('pointerup', forward, true);
      window.removeEventListener('pointercancel', forward, true);
      document.body.style.userSelect = prevUserSelect;
    };
  }, [dragging]);

  // Handle snapping magic logic
  // Snaps to: playhead, clip edges, motion edges, AND a 0.5s grid.
  // Closest match within threshold wins. Hold Alt while dragging to disable snap.
  const SNAP_GRID_SEC = 0.5;
  const SNAP_THRESHOLD_SEC = 0.5;
  const getSnappedTime = (time, opts = {}) => {
    if (opts.disable) return time;
    // Dynamic threshold — tighter when zoomed in
    const threshold = opts.threshold ?? Math.min(SNAP_THRESHOLD_SEC, SNAP_THRESHOLD_SEC / Math.max(1, zoomLevel / 4));

    // Collect snap points
    const points = [effectiveOriginalTime]; // Playhead
    timelineItems.forEach((item) => {
      if (item.type !== "silence") { points.push(item.start); points.push(item.end); }
    });
    project?.motionCodes?.forEach((mc) => {
      const start = mc.customStartTime || 0;
      const end = start + (mc.customDuration || 3);
      points.push(start); points.push(end);
    });
    // Grid points: nearest 0.5s above and below
    const gridDown = Math.floor(time / SNAP_GRID_SEC) * SNAP_GRID_SEC;
    const gridUp = gridDown + SNAP_GRID_SEC;
    points.push(gridDown, gridUp);

    let snapped = time;
    let minD = threshold;
    for (const p of points) {
      const d = Math.abs(p - time);
      if (d < minD) { snapped = p; minD = d; }
    }
    return snapped;
  };

  return (
    <div className="timeline-container" style={{ position: "relative", display: "flex", flexDirection: "column", flex: "1 1 0", minHeight: 0 }}>
      {/* لوحة تعديل نصوص الموشن (قالب) — تحرير جراحي بلا AI، يشتغل حتى بلا رصيد */}
      {editMotion && (
        <>
          <div onClick={() => !savingMotionText && setEditMotion(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 10001 }} />
          <div style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: "min(460px,92vw)", maxHeight: "86vh", overflowY: "auto", background: "rgba(28,28,32,0.97)", backdropFilter: "blur(20px)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: "14px", padding: "20px", zIndex: 10002, direction: "rtl", color: "var(--text-primary)", boxShadow: "0 12px 48px rgba(0,0,0,0.6)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <h3 style={{ margin: 0, fontSize: "15px" }}>✏️ تعديل الموشن</h3>
              <button onClick={() => !savingMotionText && setEditMotion(null)} style={{ background: "transparent", border: "none", color: "var(--text-tertiary)", cursor: "pointer", fontSize: "18px" }}>✕</button>
            </div>

            {/* ── النص ── قوالب متعددة النصوص: خانة لكل نص منفصل حتى يبقى موزوناً */}
            {editMotion.fields ? (
              editMotion.fields.map((f) => (
                <div key={f.key} style={{ marginBottom: "10px" }}>
                  <div style={{ fontSize: "11px", color: "var(--text-secondary)", marginBottom: "5px", fontWeight: 600 }}>{f.label}</div>
                  <textarea
                    value={editMotion.fieldVals?.[f.key] ?? ""}
                    onChange={(e) => setEditMotion({ ...editMotion, fieldVals: { ...editMotion.fieldVals, [f.key]: e.target.value } })}
                    rows={1}
                    style={{ width: "100%", padding: "10px", borderRadius: "8px", background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.12)", color: "var(--text-primary)", fontSize: "14px", fontFamily: "inherit", direction: "rtl", resize: "vertical", boxSizing: "border-box" }}
                  />
                </div>
              ))
            ) : (
              <>
                <div style={{ fontSize: "11px", color: "var(--text-secondary)", marginBottom: "6px", fontWeight: 600 }}>النص المكتوب داخل الموشن</div>
                <textarea
                  value={editMotion.text}
                  onChange={(e) => setEditMotion({ ...editMotion, text: e.target.value })}
                  rows={2}
                  autoFocus
                  style={{ width: "100%", padding: "10px", borderRadius: "8px", background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.12)", color: "var(--text-primary)", fontSize: "14px", fontFamily: "inherit", direction: "rtl", resize: "vertical", boxSizing: "border-box" }}
                />
              </>
            )}

            {/* ── الأيقونة (icon-callout فقط) ── */}
            {editMotion.isIconCallout && (
              <div style={{ marginTop: "16px", borderTop: "1px solid rgba(255,255,255,0.07)", paddingTop: "12px" }}>
                <div style={{ fontSize: "11px", color: "var(--text-secondary)", marginBottom: "8px", fontWeight: 600 }}>الأيقونة</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(8,1fr)", gap: "6px" }}>
                  {[
                    { name: "line-md:speedometer-loop", label: "سرعة" },
                    { name: "line-md:lightbulb-twotone", label: "فكرة" },
                    { name: "line-md:check-all", label: "نجاح" },
                    { name: "line-md:alert-twotone", label: "تحذير" },
                    { name: "line-md:loading-loop", label: "وقت" },
                    { name: "line-md:downloading-loop", label: "تحميل" },
                    { name: "line-md:uploading-loop", label: "رفع" },
                    { name: "line-md:compass-loop", label: "هدف" },
                  ].map((ic) => {
                    const active = editMotion.icon === ic.name && !editMotion.imageUrl;
                    return (
                      <button key={ic.name} title={ic.label} onClick={() => setEditMotion({ ...editMotion, icon: ic.name, imageUrl: null })}
                        style={{ aspectRatio: "1", borderRadius: "8px", background: active ? "rgba(201,160,78,0.22)" : "rgba(255,255,255,0.05)", border: active ? "1px solid var(--accent)" : "1px solid rgba(255,255,255,0.08)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: "6px" }}>
                        <img src={`https://api.iconify.design/${ic.name}.svg?color=%23${(editMotion.color || "#FFD23F").replace(/^#/, "")}&width=40`} alt={ic.label} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                      </button>
                    );
                  })}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "10px" }}>
                  <span style={{ fontSize: "11px", color: "var(--text-tertiary)" }}>اللون:</span>
                  <input type="color" value={editMotion.color || "#FFD23F"} onChange={(e) => setEditMotion({ ...editMotion, color: e.target.value })}
                    style={{ width: "34px", height: "26px", padding: 0, border: "1px solid rgba(255,255,255,0.12)", borderRadius: "6px", background: "transparent", cursor: "pointer" }} />
                  {editMotion.color && (
                    <button onClick={() => setEditMotion({ ...editMotion, color: "" })} style={{ fontSize: "10px", color: "var(--text-tertiary)", background: "rgba(255,255,255,0.06)", border: "none", borderRadius: "6px", padding: "4px 8px", cursor: "pointer" }}>افتراضي</button>
                  )}
                </div>
              </div>
            )}

            {/* ── الصورة (قوالب الصور + صورة أيقونة مخصّصة لـ icon-callout) ── */}
            {(editMotion.hasImageSlot || editMotion.isIconCallout) && (
              <div style={{ marginTop: "16px", borderTop: "1px solid rgba(255,255,255,0.07)", paddingTop: "12px" }}>
                <div style={{ fontSize: "11px", color: "var(--text-secondary)", marginBottom: "8px", fontWeight: 600 }}>
                  {editMotion.isIconCallout ? "أو استبدل بصورة مخصّصة" : "الصورة"}
                </div>
                {(editMotion.imageUrl || editMotion.curImage) && (
                  <div style={{ marginBottom: "8px", display: "flex", alignItems: "center", gap: "8px" }}>
                    <img src={editMotion.imageUrl || editMotion.curImage} alt="" style={{ width: "52px", height: "52px", objectFit: "cover", borderRadius: "8px", border: editMotion.imageUrl ? "2px solid var(--accent)" : "1px solid rgba(255,255,255,0.12)" }} />
                    <span style={{ fontSize: "10px", color: "var(--text-tertiary)" }}>{editMotion.imageUrl ? "صورة جديدة مختارة" : "الصورة الحالية"}</span>
                    {editMotion.imageUrl && (
                      <button onClick={() => setEditMotion({ ...editMotion, imageUrl: null })} style={{ fontSize: "10px", color: "var(--text-tertiary)", background: "rgba(255,255,255,0.06)", border: "none", borderRadius: "6px", padding: "4px 8px", cursor: "pointer" }}>تراجع</button>
                    )}
                  </div>
                )}
                <div style={{ display: "flex", gap: "6px" }}>
                  <input
                    value={imgSearch.q}
                    onChange={(e) => setImgSearch({ ...imgSearch, q: e.target.value })}
                    onKeyDown={async (e) => {
                      if (e.key !== "Enter" || !imgSearch.q.trim()) return;
                      setImgSearch((s) => ({ ...s, loading: true }));
                      try {
                        const d = await fetch(`/api/project/search-images?q=${encodeURIComponent(imgSearch.q.trim())}&limit=12`).then((x) => x.json());
                        setImgSearch((s) => ({ ...s, loading: false, results: d.results || [] }));
                      } catch { setImgSearch((s) => ({ ...s, loading: false, results: [] })); }
                    }}
                    placeholder="ابحث عن صورة (Pexels / ويكيبيديا)…"
                    style={{ flex: 1, padding: "8px 10px", borderRadius: "8px", background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.12)", color: "var(--text-primary)", fontSize: "12px", direction: "rtl", boxSizing: "border-box" }}
                  />
                  <button
                    disabled={imgSearch.loading || !imgSearch.q.trim()}
                    onClick={async () => {
                      setImgSearch((s) => ({ ...s, loading: true }));
                      try {
                        const d = await fetch(`/api/project/search-images?q=${encodeURIComponent(imgSearch.q.trim())}&limit=12`).then((x) => x.json());
                        setImgSearch((s) => ({ ...s, loading: false, results: d.results || [] }));
                      } catch { setImgSearch((s) => ({ ...s, loading: false, results: [] })); }
                    }}
                    style={{ padding: "8px 12px", borderRadius: "8px", background: "rgba(255,255,255,0.1)", border: "none", color: "var(--text-primary)", fontSize: "12px", cursor: "pointer", whiteSpace: "nowrap" }}
                  >{imgSearch.loading ? "…" : "بحث"}</button>
                </div>
                {imgSearch.results.length > 0 && (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: "6px", marginTop: "8px" }}>
                    {imgSearch.results.map((im, i) => {
                      const picked = editMotion.imageUrl === im.url;
                      return (
                        <button key={im.url + i} title={im.title || ""} onClick={() => setEditMotion({ ...editMotion, imageUrl: im.url })}
                          style={{ aspectRatio: "1", borderRadius: "8px", overflow: "hidden", border: picked ? "2px solid var(--accent)" : "1px solid rgba(255,255,255,0.1)", cursor: "pointer", padding: 0, background: "rgba(0,0,0,0.3)" }}>
                          <img src={im.thumbnail || im.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div style={{ fontSize: "10px", color: "var(--text-tertiary)", marginTop: "12px" }}>تحرير جراحي فوري — بلا إعادة تصميم وبلا رصيد AI.</div>
            <div style={{ display: "flex", gap: "8px", marginTop: "10px" }}>
              <button
                disabled={savingMotionText || (editMotion.fields
                  ? !editMotion.fields.some((f) => String(editMotion.fieldVals?.[f.key] ?? "").trim())
                  : (!editMotion.text.trim() && !editMotion.imageUrl && !editMotion.icon))}
                onClick={async () => {
                  setSavingMotionText(true);
                  try {
                    const payload = { projectId, motionIndex: editMotion.idx };
                    // قوالب متعددة النصوص: نرسل props (كل حقل بمكانه) بدل نص مدموج.
                    if (editMotion.fields) {
                      payload.props = motionFieldsToProps(editMotion.template, project?.motionCodes?.[editMotion.idx]?.templateProps, editMotion.fieldVals || {});
                    }
                    if (!editMotion.fields && editMotion.text.trim()) payload.newText = editMotion.text.trim();
                    if (editMotion.isIconCallout) {
                      if (editMotion.icon) payload.icon = editMotion.icon;
                      payload.iconColor = editMotion.color || "default";
                    }
                    if (editMotion.imageUrl) payload.imageUrl = editMotion.imageUrl;

                    let r = await fetch("/api/project/edit-motion-text", {
                      method: "POST", headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(payload),
                    });
                    let d = await r.json();
                    // موشن AI حر (بلا قالب) لا يقبله edit-motion-text → مسار الـ AI (نص/صورة فقط)
                    if (d.error && !editMotion.isTemplate) {
                      r = await fetch("/api/project/edit-motion", {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ projectId, motionIndex: editMotion.idx, newText: editMotion.text.trim(), imageUrl: editMotion.imageUrl || undefined }),
                      });
                      d = await r.json();
                    }
                    if (d.error) { toast.error(d.error); }
                    else {
                      const proj = await fetch(`/api/project?id=${projectId}`).then((x) => x.json());
                      setProject(proj);
                      window.dispatchEvent(new CustomEvent("hf:project-changed"));
                      toast.success("✅ تعدّل الموشن");
                      setEditMotion(null);
                    }
                  } catch (e) { toast.error("فشل التعديل: " + e.message); }
                  setSavingMotionText(false);
                }}
                style={{ padding: "8px 18px", borderRadius: "8px", background: "var(--accent)", border: "none", color: "#1a1a1a", fontSize: "13px", fontWeight: 700, cursor: savingMotionText ? "default" : "pointer", opacity: (savingMotionText || (editMotion.fields ? !editMotion.fields.some((f) => String(editMotion.fieldVals?.[f.key] ?? "").trim()) : (!editMotion.text.trim() && !editMotion.imageUrl && !editMotion.icon))) ? 0.6 : 1 }}
              >
                {savingMotionText ? "جاري…" : "حفظ"}
              </button>
              <button onClick={() => !savingMotionText && setEditMotion(null)} style={{ padding: "8px 16px", borderRadius: "8px", background: "rgba(255,255,255,0.08)", border: "none", color: "var(--text-primary)", fontSize: "13px", cursor: "pointer" }}>إلغاء</button>
            </div>
          </div>
        </>
      )}
      {/* Context Menu or Shortcuts Modal Overlay */}
      {contextMenu && (
        <>
          <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 9999 }} onContextMenu={e => { e.preventDefault(); setContextMenu(null); }} onClick={() => setContextMenu(null)} />
          {contextMenu.type === 'shortcuts' ? (
            /* Shortcuts Modal */
            <div style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", background: "rgba(25, 25, 28, 0.85)", backdropFilter: "blur(20px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "12px", padding: "24px", zIndex: 10000, minWidth: "300px", boxShadow: "0 10px 40px rgba(0,0,0,0.5)", direction: "rtl", color: "var(--text-primary)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid rgba(255,255,255,0.1)", paddingBottom: "12px", marginBottom: "16px" }}>
                <h3 style={{ margin: 0, fontSize: "16px" }}>⌨️ اختصارات لوحة المفاتيح</h3>
                <button onClick={() => setContextMenu(null)} style={{ background: "transparent", border: "none", color: "var(--text-tertiary)", cursor: "pointer", fontSize: "18px" }}>✕</button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>تشغيل / إيقاف</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>Space  ·  K</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>رجوع 5 ثواني</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>J</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>تقدم 5 ثواني</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>L</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>تكبير / تصغير الـ Timeline</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>+  /  −</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>تكبير بالماوس</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>Alt + Wheel</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>قص المقطع عند المؤشر</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>C</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>اختيار متعدد للقطات</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>⌘ / Ctrl + Click</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>حذف اللقطات المختارة</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>Delete  ·  Backspace</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>إلغاء الاختيار</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>Esc</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>المغناطيس (Snap to grid 0.5s)</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>تلقائي  (Alt للتعطيل)</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>تراجع / إعادة</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>Ctrl+Z  /  Y</kbd></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>قائمة سريعة</span> <kbd style={{ padding: "2px 6px", background: "rgba(255,255,255,0.1)", borderRadius: "4px" }}>Right-Click</kbd></div>
              </div>
            </div>
          ) : (
            /* Context Menu */
            <div style={{ position: "fixed", ...ctxMenuPos(contextMenu), background: "rgba(35, 35, 38, 0.95)", backdropFilter: "blur(10px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px", padding: "4px", zIndex: 10000, minWidth: "140px", boxShadow: "0 4px 12px rgba(0,0,0,0.5)", direction: "rtl", display: "flex", flexDirection: "column", gap: "2px" }}>
              <span style={{ fontSize: "9px", color: "var(--text-tertiary)", padding: "4px 8px", borderBottom: "1px solid rgba(255,255,255,0.05)", marginBottom: "2px" }}>إجراء سريع</span>
              {contextMenu.type === 'video' && (
                <>
                  <button className="context-item" onClick={() => {
                    const item = timelineItems?.find(t => t.id === contextMenu.id);
                    if (item) {
                      try {
                        window.dispatchEvent(new CustomEvent("chat:select-clip", {
                          detail: {
                            id: item.id,
                            kind: "segment",
                            start: item.start,
                            end: item.end,
                            text: item.text || "",
                          }
                        }));
                      } catch {}
                    }
                    setContextMenu(null);
                  }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "#3498db", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(52,152,219,0.12)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    <span className="ctx-en">Discuss in AI</span><span className="ctx-ar">{tI18n.menu.discussAI}</span>
                  </button>
                  <button className="context-item" onClick={() => { updateSegment(contextMenu.id, 'type', contextMenu.itemType === 'keep' ? 'remove' : 'keep'); setContextMenu(null); }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    <span className="ctx-en">{contextMenu.itemType === 'keep' ? 'Exclude Clip' : 'Keep Clip'}</span><span className="ctx-ar">{contextMenu.itemType === 'keep' ? tI18n.menu.excludeClip : tI18n.menu.keepClip}</span>
                  </button>
                  <button className="context-item" onClick={() => { handleSplitAtTime(effectiveOriginalTime); setContextMenu(null); }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    <span className="ctx-en">Split Here</span><span className="ctx-ar">{tI18n.menu.splitHere}</span>
                  </button>
                </>
              )}
              {(contextMenu.type === 'broll' || contextMenu.type === 'motion' || contextMenu.type === 'split') && (
                <>
                  {/* Transition picker — only for broll (not split / motion).
                      Lists every preset from broll-transitions.js so the user
                      can flip the flash style per-clip without leaving the
                      timeline. */}
                  {contextMenu.type === 'broll' && (
                    <div style={{ borderBottom: "1px solid rgba(255,255,255,0.05)", paddingBottom: 4, marginBottom: 4 }}>
                      <div style={{ fontSize: "9px", color: "var(--text-tertiary)", padding: "4px 8px" }}>الانتقالة</div>
                      {TRANSITIONS.map((tr) => {
                        const mc = project?.motionCodes?.[contextMenu.idx];
                        const isActive = (mc?.transition || 'user-white') === tr.id;
                        return (
                          <button
                            key={tr.id}
                            className="context-item"
                            onClick={async () => {
                              if (!mc) return;
                              const newProject = { ...project, motionCodes: [...project.motionCodes] };
                              newProject.motionCodes[contextMenu.idx] = { ...mc, transition: tr.id };
                              setProject(newProject);
                              try {
                                await fetch("/api/project/update-broll", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ projectId, motionIndex: contextMenu.idx, transition: tr.id }) });
                                toast.success(`الانتقالة: ${tr.label}`);
                              } catch(e) { toast.error("فشل تحديث الانتقالة"); }
                              setContextMenu(null);
                            }}
                            style={{ textAlign: "right", padding: "4px 8px", background: isActive ? "rgba(201,160,78,0.18)" : "transparent", border: "none", color: isActive ? "var(--accent)" : "var(--text-primary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", width: "100%" }}
                            onMouseEnter={e => { if (!isActive) e.currentTarget.style.background="rgba(255,255,255,0.08)"; }}
                            onMouseLeave={e => { if (!isActive) e.currentTarget.style.background="transparent"; }}
                          >
                            {isActive ? "● " : ""}{tr.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <button className="context-item" onClick={() => {
                    const mc = project?.motionCodes?.[contextMenu.idx];
                    if (mc) {
                      const start = mc.outputStart ?? mc.startTime ?? 0;
                      const end = mc.outputEnd ?? mc.endTime ?? (start + (mc.duration || 2));
                      let previewUrl = null, previewKind = null;
                      if (mc.filename) {
                        previewUrl = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(mc.filename)}`;
                        previewKind = /\.(jpe?g|png|webp|gif)$/i.test(mc.filename) ? "image" : "video";
                      } else if (mc.thumbnail) {
                        previewUrl = mc.thumbnail;
                        previewKind = "image";
                      }
                      try {
                        window.dispatchEvent(new CustomEvent("chat:select-clip", {
                          detail: {
                            id: `mc-${contextMenu.idx}`,
                            kind: mc.type || contextMenu.type,
                            start, end,
                            text: mc.motionDescription || mc.brollKeywords || `${mc.type} #${contextMenu.idx}`,
                            motionIndex: contextMenu.idx,
                            previewUrl, previewKind,
                            filename: mc.filename || null,
                          }
                        }));
                      } catch {}
                    }
                    setContextMenu(null);
                  }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "#3498db", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(52,152,219,0.12)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    <span className="ctx-en">Discuss in AI</span><span className="ctx-ar">{tI18n.menu.discussAI}</span>
                  </button>
                  {/* تعديل نصوص الموشن (قالب) — جراحي، بلا AI، يشتغل حتى بلا رصيد */}
                  {contextMenu.type === 'motion' && (() => {
                    const mc = project?.motionCodes?.[contextMenu.idx];
                    const tp = mc?.templateProps || {};
                    const txt = Array.isArray(tp.words) ? tp.words.join(" ")
                      : Array.isArray(tp.headline_words) ? tp.headline_words.join(" ")
                      : typeof tp.headline === "string" ? tp.headline
                      : Array.isArray(tp.lines) ? tp.lines.map((l) => (typeof l === "string" ? l : l.text)).filter(Boolean).join(" ")
                      : (mc?.motionDescription || "");
                    const template = mc?.template || "";
                    const isIconCallout = template === "icon-callout";
                    const hasImageSlot = ["image-headline-zoom", "arrow-trail", "circle-pop"].includes(template);
                    const isTemplate = mc?.engine === "template" && template;
                    return (
                      <button className="context-item" onClick={() => {
                        setImgSearch({ q: "", results: [], loading: false });
                        const fields = motionTextFields(template, tp); // null لو نص واحد
                        const fieldVals = {};
                        if (fields) fields.forEach((f) => { fieldVals[f.key] = f.value; });
                        setEditMotion({
                          idx: contextMenu.idx, text: txt, template,
                          isTemplate, isIconCallout, hasImageSlot,
                          fields, fieldVals,
                          icon: tp.icon || null, color: tp.color || "",
                          imageUrl: null,
                          curImage: tp.image || tp.icon_image || null,
                        });
                        setContextMenu(null);
                      }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--accent)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s", width: "100%" }} onMouseEnter={e => e.currentTarget.style.background="rgba(201,160,78,0.14)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                        <span className="ctx-en">Edit Motion</span><span className="ctx-ar">{tI18n.menu.editMotion}</span> (نص{isIconCallout ? " + أيقونة" : hasImageSlot ? " + صورة" : ""})
                      </button>
                    );
                  })()}
                  {/* Convert broll <-> split */}
                  {(contextMenu.type === 'broll' || contextMenu.type === 'split') && (
                    <button className="context-item" onClick={async () => {
                      const mc = project?.motionCodes?.[contextMenu.idx];
                      if (!mc) return;
                      const newType = mc.type === 'broll' ? 'split' : 'broll';
                      const newProject = { ...project, motionCodes: [...project.motionCodes] };
                      newProject.motionCodes[contextMenu.idx] = { ...mc, type: newType };
                      setProject(newProject);
                      try {
                        await fetch("/api/project/update-broll", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ projectId, motionIndex: contextMenu.idx, type: newType }) });
                        toast.success(newType === 'split' ? 'تم التحويل لسبلت' : 'تم التحويل لبي رول');
                        // Drop the rendered preview so the live segment-skip view
                        // immediately shows the new type (split top-half vs full broll).
                        if (rebuildPreview) await rebuildPreview();
                      } catch(e) { toast.error("فشل التحويل"); }
                      setContextMenu(null);
                    }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                      <span className="ctx-en">{contextMenu.type === 'broll' ? 'Convert to Split' : 'Convert to B-roll'}</span><span className="ctx-ar">{contextMenu.type === 'broll' ? tI18n.menu.toSplit : tI18n.menu.toBroll}</span>
                    </button>
                  )}
                  <button className="context-item" onClick={() => { handleDeleteBroll(contextMenu.idx); setContextMenu(null); }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "#e74c3c", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(231,76,60,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    <span className="ctx-en">Delete</span><span className="ctx-ar">{tI18n.menu.delete}</span>
                  </button>
                </>
              )}
              <button className="context-item" onClick={() => setContextMenu(null)} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-secondary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                <span className="ctx-en">Cancel</span><span className="ctx-ar">{tI18n.menu.cancel}</span>
              </button>
            </div>
          )}
        </>
      )}

      {/* Toolbar: 3-column layout — [RIGHT group] [centered transport] [LEFT legend].
          The root is direction:rtl (page-native) so the first child is drawn
          on the right, last child on the left — matches the user's model of
          where each group should sit. The transport section flips to LTR
          internally so the back button stays on the LEFT and forward on the
          RIGHT regardless of the page direction. */}
      <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "4px", flexShrink: 0, flexWrap: "nowrap", padding: "2px 0", direction: "rtl" }}>
        {/* RIGHT group — view toggles + tools + zoom, packed together on the
            right edge. In RTL, the first flex child sits on the right. */}
        <div style={{ display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
          <button
            className={`btn-mini ${!showOriginal && !mergedView && !compareMode && !previewVideoUrl ? "active" : ""}`}
            onClick={() => {
              if (setCompareMode) setCompareMode(false);
              if (setMergedView) setMergedView(false);
              setShowOriginal(false);
              // User report: opening a project that has a stale rendered MP4
              // makes the Cut button feel like a no-op — the player keeps
              // showing the rendered video, all live overlays (motion / SFX
              // / captions / headline) stay hidden, and SFX never play.
              // Clearing previewVideoUrl forces the segment-skip live view
              // so every overlay component mounts and the SFX overlay starts
              // playing from /sounds/.
              if (setPreviewVideoUrl) setPreviewVideoUrl(null);
            }}
          >{tI18n.timeline.cut}</button>
          <button className={`btn-mini ${showOriginal ? "active" : ""}`} onClick={() => { if (setCompareMode) setCompareMode(false); if (setMergedView) setMergedView(false); setShowOriginal(true); }}>{tI18n.timeline.original}</button>
          {/* "موحّد" — third view (user request). Collapses kept clips into a
              continuous bar with no visible cut boundaries. Playback still
              follows the cut sequence — only the timeline drawing changes. */}
          <button className={`btn-mini ${mergedView ? "active" : ""}`}
            onClick={() => { if (setCompareMode) setCompareMode(false); setShowOriginal(false); if (setPreviewVideoUrl) setPreviewVideoUrl(null); if (setMergedView) setMergedView(true); }}
            title="عرض التايم لاين موحّد — كليبات مدمجة بدون فواصل قص"
          >{tI18n.timeline.merged}</button>
          {previewVideoUrl && project?.segmentData?.segments?.length ? (
            <button
              className={`btn-mini ${compareMode ? "active" : ""}`}
              onClick={() => { if (setCompareMode) setCompareMode(c => !c); setShowOriginal(false); }}
              title="مقارنة الفيديو المقصوص مع الرندر النهائي جنب بعض"
              style={{ fontSize: "10px" }}
            >
              vs
            </button>
          ) : null}
          {savingTimeline && <span style={{ fontSize: "9px", color: "var(--text-tertiary)" }}>💾 حفظ...</span>}
          <span className="v-divider" />
          <button className="btn-icon" onClick={handleUndo} disabled={undoStackLen === 0} title="تراجع"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg></button>
          <button className="btn-icon" onClick={handleRedo} disabled={redoStackLen === 0} title="إعادة"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 14 20 9 15 4"></polyline><path d="M4 20v-7a4 4 0 0 1 4-4h12"></path></svg></button>
          <button className="btn-icon" onClick={() => handleSplitAtTime(effectiveOriginalTime)} title="قص (C)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg></button>
          <button className="btn-icon" onClick={() => setContextMenu({ x: window.innerWidth / 2, y: window.innerHeight / 2, type: 'shortcuts' })} title="اختصارات"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="4" width="20" height="16" rx="2" ry="2"></rect><line x1="6" y1="8" x2="6.01" y2="8"></line><line x1="10" y1="8" x2="10.01" y2="8"></line><line x1="14" y1="8" x2="14.01" y2="8"></line><line x1="18" y1="8" x2="18.01" y2="8"></line><line x1="6" y1="12" x2="6.01" y2="12"></line><line x1="10" y1="12" x2="10.01" y2="12"></line><line x1="14" y1="12" x2="14.01" y2="12"></line><line x1="18" y1="12" x2="18.01" y2="12"></line><line x1="8" y1="16" x2="16" y2="16"></line></svg></button>
          <span className="v-divider" />
          {/* م٥: شريط زوم قابل للسحب (بدل أزرار +/−). يثبت عند المؤشر عبر
              changeZoomTo. أيقونتا تكبير/تصغير صغيرتان على الطرفين كدليل بصري. */}
          <div style={{ display: "flex", alignItems: "center", gap: "5px", direction: "ltr" }} title="اسحب لتكبير/تصغير التايم لاين">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.6 }}><circle cx="11" cy="11" r="7"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>
            <input
              type="range" min={1} max={15} step={0.25} value={zoomLevel}
              onChange={(e) => changeZoomTo(parseFloat(e.target.value))}
              style={{ width: "84px", accentColor: "var(--accent)", cursor: "ew-resize" }}
            />
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.6 }}><circle cx="11" cy="11" r="7"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>
            <span style={{ fontSize: "9px", fontWeight: "bold", minWidth: "30px", textAlign: "center" }}>{zoomLevel.toFixed(1)}x</span>
          </div>
        </div>

        {/* CENTER — transport controls (play/pause + seek ±5s + time).
            direction:ltr forces back(−5s) on the LEFT and forward(+5s) on the
            RIGHT, independent of the surrounding RTL flow. */}
        <div style={{ display: "flex", alignItems: "center", gap: "4px", margin: "0 auto", direction: "ltr" }}>
          <button className="btn-icon" onClick={() => seekTo(Math.max(0, currentTime - 5), { isOutputTime: true })} title="−5s">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 19 2 12 11 5 11 19"></polygon>
              <polygon points="22 19 13 12 22 5 22 19"></polygon>
            </svg>
          </button>
          <button className="btn-icon" style={{ fontSize: "14px", padding: "4px" }} onClick={() => { if (videoRef?.current) videoRef.current.paused ? videoRef.current.play() : videoRef.current.pause(); }}>
            {isPlaying
              ? <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>
              : <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>}
          </button>
          <button className="btn-icon" onClick={() => seekTo(currentTime + 5, { isOutputTime: true })} title="+5s">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="13 19 22 12 13 5 13 19"></polygon>
              <polygon points="2 19 11 12 2 5 2 19"></polygon>
            </svg>
          </button>
          <span style={{ fontSize: "10px", color: "var(--text-tertiary)", minWidth: "40px", textAlign: "center", fontFamily: "monospace" }}>{formatTime(currentTime)}</span>
        </div>

        {/* LEFT — overlay legend. In the RTL root the last flex child sits on
            the left edge. Arabic labels keep their natural reading order. */}
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          {Object.entries(OVERLAY_COLORS).map(([key, c]) => (
            <span key={key} style={{ display: "flex", alignItems: "center", gap: "3px", fontSize: "9px", color: c.text, opacity: 0.9 }}>
              <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: c.dot, display: "inline-block" }} />
              {tI18n.timeline[key] || c.label}
            </span>
          ))}
        </div>
      </div>

      {/* لوحة التحويل (حجم/موضع/دوران) أُزيلت بالكامل — طلب المستخدم.
          التحكم صار كله بالسحب المباشر على المعاينة (ClipTransformOverlay):
          سحب من داخل الإطار = تحريك، ومن الزوايا = تكبير/تصغير. طريقة واحدة
          لكل شي بدل لوحة سلايدرات تنافس المعاينة على الانتباه. */}

      <div ref={timelineRef} onClick={handleTimelineClick}
        onPointerMove={(e) => {
          if (!dragging || !timelineRef.current) return;
          e.preventDefault();
          const rect = timelineRef.current.getBoundingClientRect();
          const scrollLeft = timelineRef.current.scrollLeft;
          const visibleX = e.clientX - rect.left;
          const totalTrackWidth = (timelineRef.current.firstElementChild?.offsetWidth || timelineRef.current.scrollWidth) - 65;
          const xInTrack = visibleX + scrollLeft - 65;
          let baseTime = Math.max(0, Math.min(originalDur, (xInTrack / Math.max(1, totalTrackWidth)) * originalDur));
          let newTime = e.altKey ? baseTime : getSnappedTime(baseTime); // Hold Alt to bypass snap
          
          // Playhead drag — pause + seek to correct time
          if (dragging.itemId === 'playhead') {
            if (videoRef?.current && !videoRef.current.paused) videoRef.current.pause();
            let target = e.altKey ? baseTime : getSnappedTime(baseTime);
            // في العرض الموحّد المحور = وقت الإخراج (الكليبات مرصوصة)، فحساب
            // baseTime بوقت أصلي غلط ويقفز البلاي-هيد. نحوّل موضع الماوس:
            // نسبة → وقت إخراج → وقت أصلي، بلا سناب حتى يكون السحب سلساً.
            const segsPH = project?.segmentData?.segments || [];
            if (mergedView && segsPH.length) {
              const outDur = segsPH.reduce((s, sg) => s + Math.max(0, (sg.end || 0) - (sg.start || 0)), 0) || 1;
              const outFrac = Math.max(0, Math.min(1, xInTrack / Math.max(1, totalTrackWidth)));
              const outT = outFrac * outDur;
              let orig = null;
              for (const s of segsPH) {
                const oEnd = s.outputEnd ?? (s.outputStart + ((s.end || 0) - (s.start || 0)));
                if (outT >= s.outputStart && outT <= oEnd) { orig = s.start + (outT - s.outputStart); break; }
              }
              if (orig == null) {
                let best = null, bd = Infinity;
                for (const s of segsPH) {
                  const oEnd = s.outputEnd ?? (s.outputStart + ((s.end || 0) - (s.start || 0)));
                  const dS = Math.abs((s.outputStart || 0) - outT); if (dS < bd) { bd = dS; best = s.start; }
                  const dE = Math.abs(oEnd - outT); if (dE < bd) { bd = dE; best = s.end; }
                }
                orig = best != null ? best : outT;
              }
              target = orig;
            }
            seekTo(target);
            return;
          }
          if (dragging.itemId?.startsWith('decision') || dragging.itemId?.startsWith('silence')) {
            const item = timelineItems.find(t => t.id === dragging.itemId);
            if (item) {
              if (dragging.edge === 'start') newTime = Math.min(newTime, item.end - 0.3);
              if (dragging.edge === 'end') newTime = Math.max(newTime, item.start + 0.3);
            }
            updateSegment(dragging.itemId, dragging.edge, newTime);
          }
          if (dragging.itemId?.startsWith('broll-drag-')) {
            // بوابة العتبة: لا نطبّق أي تحريك/تقليص إلا بعد أن يتجاوز المؤشر 5px من
            // نقطة الضغط (downX). النقرة القصيرة (بلا تجاوز) تبقى تحديداً فقط بلا تعديل.
            if (dragging.downX != null && Math.abs(e.clientX - dragging.downX) < DRAG_THRESHOLD_PX) return;
            const mcIdx = parseInt(dragging.itemId.replace('broll-drag-', ''));
            if (project?.motionCodes?.[mcIdx]) {
              const mc = project.motionCodes[mcIdx];
              // ──────────────────────────────────────────────────────────────
              // UNIT MISMATCH FIX:
              //   customStartTime is ORIGINAL-time (where in the raw video)
              //   customDuration  is OUTPUT-time  (how long the overlay plays
              //                                    in the FINAL cut video)
              // The drag handler receives newTime in ORIGINAL time. Converting
              // newTime to output time via the segment map lets us compute a
              // correct customDuration regardless of gaps.
              // ──────────────────────────────────────────────────────────────
              const segsForMap = project?.segmentData?.segments || [];
              const origToOut = (origT) => {
                for (const s of segsForMap) {
                  if (origT >= s.start && origT <= s.end) return s.outputStart + (origT - s.start);
                }
                // Snap to nearest segment edge (matches the lib's logic)
                let best = null, bestDist = Infinity;
                for (const s of segsForMap) {
                  const dStart = Math.abs(s.start - origT);
                  if (dStart < bestDist) { bestDist = dStart; best = s.outputStart; }
                  const sEnd = s.outputEnd ?? (s.outputStart + ((s.end || 0) - (s.start || 0)));
                  const dEnd = Math.abs((s.end || 0) - origT);
                  if (dEnd < bestDist) { bestDist = dEnd; best = sEnd; }
                }
                return best != null ? best : origT;
              };

              // م٤: في الوضع الموحّد محور الـ x = وقت الإخراج (الكليبات مرصوصة
              // بدون فراغات)، مو الوقت الأصلي. الحساب أعلى (baseTime) افترض
              // المحور أصلي → newTime يطلع غلط ويقفز/يعلّق الريسايز. نعيد حساب
              // newTime من نسبة الماوس على عرض المسار: x → output-time → original.
              if (mergedView && segsForMap.length) {
                const outDur = segsForMap.reduce((s, sg) => s + Math.max(0, (sg.end || 0) - (sg.start || 0)), 0) || 1;
                const outFrac = Math.max(0, Math.min(1, xInTrack / Math.max(1, totalTrackWidth)));
                const outT = outFrac * outDur;
                const outToOrig = (o) => {
                  for (const s of segsForMap) {
                    const oEnd = s.outputEnd ?? (s.outputStart + ((s.end || 0) - (s.start || 0)));
                    if (o >= s.outputStart && o <= oEnd) return s.start + (o - s.outputStart);
                  }
                  let best = null, bestDist = Infinity;
                  for (const s of segsForMap) {
                    const oEnd = s.outputEnd ?? (s.outputStart + ((s.end || 0) - (s.start || 0)));
                    const dS = Math.abs((s.outputStart || 0) - o);
                    if (dS < bestDist) { bestDist = dS; best = s.start; }
                    const dE = Math.abs(oEnd - o);
                    if (dE < bestDist) { bestDist = dE; best = s.end; }
                  }
                  return best != null ? best : o;
                };
                newTime = outToOrig(outT);
              }

              const seedStart = dragging.seed?.start ?? mc.customStartTime ?? 0;
              const seedDur = dragging.seed?.dur ?? mc.customDuration ?? 3;
              const currentStart = mc.customStartTime ?? seedStart;
              const currentDur = mc.customDuration ?? seedDur;
              const newProject = { ...project, motionCodes: [...project.motionCodes] };
              const updated = { ...mc };
              const MIN_DUR = 1.5;     // minimum overlay length (output-time seconds)
              const MAX_DUR = 8;       // cap (matches BROLL_USER_CAP_SEC in the lib)

              // Express the overlay's current bounds in OUTPUT time:
              const currentStartOut = origToOut(currentStart);
              const currentEndOut = currentStartOut + currentDur;
              const newTimeOut = origToOut(newTime);

              if (dragging.edge === 'move') {
                // تحريك الكتلة كاملة يمين/يسار: نزحزح البداية فقط (المدّة ثابتة).
                // grab = إزاحة نقطة الإمساك داخل الكتلة وقت الضغط (وقت أصلي).
                const grab = dragging.seed?.grab ?? 0;
                updated.customStartTime = Math.max(0, newTime - grab);
                updated.customDuration = currentDur;
              } else if (dragging.edge === 'start') {
                // Left handle: move the START edge. Keep the END fixed in
                // output time so the clip ends where it used to end.
                const newStartOut = Math.min(newTimeOut, currentEndOut - MIN_DUR);
                const newDurOut = Math.min(MAX_DUR, currentEndOut - newStartOut);
                updated.customStartTime = Math.max(0, newTime);
                updated.customDuration = newDurOut;
              } else {
                // Right handle: move the END edge. Keep the START fixed.
                const baseStartOut = currentStartOut;
                const newEndOut = Math.max(baseStartOut + MIN_DUR, newTimeOut);
                const newDurOut = Math.min(MAX_DUR, newEndOut - baseStartOut);
                updated.customStartTime = currentStart; // unchanged
                updated.customDuration = newDurOut;
              }
              newProject.motionCodes[mcIdx] = updated;
              setProject(newProject);
            }
          }
        }}
        onPointerUp={async () => {
          // امسك حالة السحب ثم امسحها **فوراً (متزامن)** قبل أي عمل غير متزامن. لو
          // أجّلنا المسح لما بعد await الحفظ (~ثانية) يبقى dragging شغّالاً فتستمر
          // الحركة بعد رفع الماوس (شكوى المستخدم: «يضل يتحرك ثانية كأني ماسك»).
          const drag = dragging;
          setDragging(null);
          dragUndoPushedRef.current = false;
          if (drag?.itemId?.startsWith('broll-drag-')) {
            const mcIdx = parseInt(drag.itemId.replace('broll-drag-', ''));
            if (project?.motionCodes?.[mcIdx]) {
              const mc = project.motionCodes[mcIdx];
              // حارس النقرة: لو ما تغيّر شي فعلاً (نقرة بلا سحب)، لا تحفظ ولا تعيد بناء.
              const seedStart = drag.seed?.start;
              const seedDur = drag.seed?.dur;
              const startChanged = seedStart != null && Math.abs((mc.customStartTime ?? 0) - seedStart) > 0.0005;
              const durChanged = seedDur != null && Math.abs((mc.customDuration ?? 0) - seedDur) > 0.0005;
              if (!startChanged && !durChanged) return;
              try {
                await fetch("/api/project/update-broll", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ projectId, motionIndex: mcIdx, customStartTime: mc.customStartTime, customDuration: mc.customDuration })
                });
                toast.success("تم تحديث موضع اللقطة");
                // يعيد بناء المعاينة فوراً بعد السحب (نفس مسار handleSaveAndRebuild).
                if (rebuildPreview) await rebuildPreview();
              } catch(e) { toast.error("فشل حفظ التعديل"); }
            }
          }
        }}
        style={{ overflowX: "auto", position: "relative", cursor: dragging ? "col-resize" : "pointer", border: "1px solid var(--border)", borderRadius: "8px", background: "rgba(0,0,0,0.2)", direction: "ltr" }}>
        <div style={{ position: 'relative', width: `${zoomLevel * 100}%`, minWidth: '100%' }}>

          {/* Time Ruler — shows OUTPUT time when segments exist. In MERGED
              view the entire track represents output time directly (each
              kept clip sits side-by-side), so the ruler positions match
              t / outDur. In normal/cut view the ruler keeps mapping output
              time → the equivalent ORIGINAL position so the cut clips and
              ticks line up against the original-time x-axis. */}
          <div style={{ height: "24px", position: "relative", borderBottom: "1px solid rgba(255,255,255,0.05)", background: "var(--bg-secondary)" }}>
            <div ref={rulerRef} className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0 }}>
              {(() => {
                const segs = project?.segmentData?.segments;
                const useOutput = segs?.length && !showOriginal;
                const outDur = useOutput ? segs.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0) : (originalDur || 60);
                // ───── تدرّج المسطرة كبرامج المونتاج ─────
                // كانت الخطوة ثابتة (٥ أو ١٠ ثوانٍ) بلا نظر للتقريب، فالفيديو
                // الطويل بلا زوم تتراكب أرقامه فوق بعض وتصير غير مقروءة.
                // الآن نختار أصغر تدرّج «مرتّب» يترك ≥64 بكسل بين علامتين،
                // فتتباعد تلقائياً كلما بعُدت وتتقارب كلما قرّبت.
                const NICE_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
                const pxPerSec = (rulerPx || 800) / Math.max(outDur, 0.001);
                const MIN_LABEL_PX = 64;
                const step = NICE_STEPS.find((s) => s * pxPerSec >= MIN_LABEL_PX)
                  || NICE_STEPS[NICE_STEPS.length - 1];
                const ticks = [];
                for (let t = 0; t <= outDur; t += step) {
                  let pct;
                  if (mergedView && useOutput) {
                    // Direct output-time placement — track width == outDur.
                    pct = (t / Math.max(outDur, 0.001)) * 100;
                  } else {
                    let origPos;
                    if (useOutput) {
                      let mapped = null;
                      for (const seg of segs) {
                        if (t >= seg.outputStart && t <= seg.outputEnd) {
                          mapped = seg.start + (t - seg.outputStart);
                          break;
                        }
                      }
                      if (mapped === null) mapped = segs[segs.length - 1]?.end || t;
                      origPos = mapped;
                    } else {
                      origPos = t;
                    }
                    pct = (origPos / (originalDur || 1)) * 100;
                  }
                  if (pct > 100) continue;
                  ticks.push(
                    <div key={`ruler-${t}`} style={{ position: "absolute", left: `${pct}%`, top: 0, bottom: 0, borderLeft: "1px solid rgba(255,255,255,0.1)", paddingLeft: "4px", display: "flex", alignItems: "flex-end", paddingBottom: "2px" }}>
                      <span style={{ fontSize: "9px", color: "rgba(255,255,255,0.45)", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{t >= 3600 ? `${Math.floor(t/3600)}:${String(Math.floor(t/60)%60).padStart(2,'0')}:${String(Math.floor(t)%60).padStart(2,'0')}` : `${Math.floor(t/60)}:${String(Math.floor(t)%60).padStart(2,'0')}`}</span>
                    </div>
                  );
                }
                return ticks;
              })()}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "2px", width: "100%", position: "relative" }}>
            {/* Unified Overlays Layer (broll + motion + split) */}
            <OverlaysLayer
              project={project} setProject={setProject} projectId={projectId}
              originalDur={originalDur} effectiveOriginalTime={effectiveOriginalTime}
              mergedView={!!mergedView}
              timelineRef={timelineRef} dragging={dragging} setDragging={setDragging}
              generatingBroll={generatingBroll} handleDeleteBroll={handleDeleteBroll}
              seekTo={seekTo} toast={toast} formatTime={formatTime}
              setContextMenu={setContextMenu} setSelectedItemIdx={setSelectedItemIdx}
              selectedClip={selectedClip} setSelectedClip={setSelectedClip}
              isClipSelected={isClipSelected} toggleClip={toggleClip}
              rebuildPreview={rebuildPreview}
            />

            {/* Video Clips Layer */}
            <div style={{ height: "54px", position: "relative", background: "rgba(255,255,255,0.015)" }}>
              <div style={{ position: "sticky", left: 0, width: "65px", height: "100%", background: "rgba(26,26,28,0.95)", zIndex: 25, display: "flex", alignItems: "center", justifyContent: "center", borderRight: "1px solid rgba(255,255,255,0.05)", fontSize: "10px", color: "var(--text-secondary)", direction: "rtl", boxShadow: "2px 0 5px rgba(0,0,0,0.2)" }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{marginLeft: '4px'}}><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>
                فيديو
              </div>
              <div className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0 }}>
                {/* Merged view: lay only KEPT items out sequentially, each
                    width proportional to its own duration against the total
                    kept duration. No gaps; adjacent kept items abut so the
                    cut video reads as a single continuous bar. */}
                {(() => {
                  if (!mergedView) return null;
                  const kept = timelineItems.filter(t => t.type === 'keep');
                  const totalDur = kept.reduce((s, t) => s + Math.max(0, (t.end - t.start)), 0) || 1;
                  let acc = 0;
                  return kept.map((item, i) => {
                    const dur = Math.max(0, item.end - item.start);
                    const leftPct = (acc / totalDur) * 100;
                    const widthPct = (dur / totalDur) * 100;
                    acc += dur;
                    const isSelected = selectedItemIdx === timelineItems.indexOf(item);
                    const isHighlighted = highlightedSegmentId === item.id;
                    return (
                      <div
                        key={item.id}
                        className={`timeline-segment keep${isHighlighted ? ' ai-highlighted' : ''}`}
                        onClick={(e) => { e.stopPropagation(); setSelectedClips([]); setSelectedItemIdx(timelineItems.indexOf(item)); seekTo(item.start); }}
                        onDoubleClick={(e) => {
                          // دبل-كليك يفتح قائمة الخيارات — لا يحذف. كان يستبعد
                          // المقطع مباشرة، فنقرتان سريعتان بالخطأ تُخفيان اللقطة
                          // وكل موشن/بيرول مربوط بها. الاستبعاد صار خياراً بالقائمة.
                          e.preventDefault(); e.stopPropagation();
                          setSelectedItemIdx(timelineItems.indexOf(item));
                          setContextMenu({ x: e.clientX, y: e.clientY, type: 'video', id: item.id, itemType: 'keep' });
                        }}
                        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedItemIdx(timelineItems.indexOf(item)); setContextMenu({ x: e.clientX, y: e.clientY, type: 'video', id: item.id, itemType: 'keep' }); }}
                        style={{
                          position: "absolute", left: `${leftPct}%`, width: `${widthPct}%`,
                          top: "6px", bottom: "6px",
                          border: isHighlighted ? "2px solid #fbbf24" : isSelected ? "2px solid var(--accent)" : "1px solid rgba(255,255,255,0.06)",
                          // Merge visual: no rounded right edge except on last, no left except on first
                          borderTopLeftRadius: i === 0 ? "6px" : 0,
                          borderBottomLeftRadius: i === 0 ? "6px" : 0,
                          borderTopRightRadius: i === kept.length - 1 ? "6px" : 0,
                          borderBottomRightRadius: i === kept.length - 1 ? "6px" : 0,
                          borderRightWidth: i === kept.length - 1 ? undefined : 0,
                          boxSizing: 'border-box',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          zIndex: isSelected ? 10 : 2,
                          overflow: "hidden",
                          boxShadow: isHighlighted ? "0 0 20px rgba(251,191,36,0.5)" : "none",
                          cursor: "pointer", direction: "rtl",
                        }}
                        title={item.text}
                      >
                        {widthPct > 3 && <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.85)', whiteSpace: 'nowrap', padding: '0 6px', pointerEvents: 'none', userSelect: 'none' }}>{item.text?.substring(0, 24)}</span>}
                      </div>
                    );
                  });
                })()}
                {!mergedView && timelineItems.map((item, i) => {
                  const safeDur = originalDur || 1;
                  const widthPct = ((item.end - item.start) / safeDur) * 100;
                  const leftPct = (item.start / safeDur) * 100;
                  const isSelected = selectedItemIdx === i;
                  const isHighlighted = highlightedSegmentId === item.id;
                  if (item.type === 'silence') return null;
                  return (
                    <div
                      key={item.id}
                      className={`timeline-segment ${item.type}${isHighlighted ? ' ai-highlighted' : ''}`}
                      draggable={true}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/json", JSON.stringify({ type: "timeline-segment", id: item.id, text: item.text, start: item.start, end: item.end }));
                      }}
                      onClick={(e) => { e.stopPropagation(); setSelectedClips([]); setSelectedItemIdx(i); seekTo(item.start); }}
                      onDoubleClick={(e) => {
                        // نفس القاعدة: القائمة لا الحذف. التبديل keep/remove
                        // متاح داخلها («استبعاد المقطع» / «إبقاء المقطع»).
                        e.preventDefault(); e.stopPropagation();
                        setSelectedItemIdx(i);
                        setContextMenu({ x: e.clientX, y: e.clientY, type: 'video', id: item.id, itemType: item.type });
                      }}
                      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSelectedItemIdx(i); setContextMenu({ x: e.clientX, y: e.clientY, type: 'video', id: item.id, itemType: item.type }); }}
                      style={{
                        position: "absolute", left: `calc(${leftPct}% + 1px)`, width: `calc(${Math.max(widthPct, 0.15)}% - 2px)`,
                        top: "6px", bottom: "6px",
                        border: isHighlighted ? "2px solid #fbbf24" : isSelected ? "2px solid var(--accent)" : "1px solid rgba(255,255,255,0.1)",
                        boxSizing: 'border-box', borderRadius: "6px",
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        zIndex: isSelected ? 10 : (item.type === 'keep' ? 2 : 1),
                        opacity: item.type === 'remove' ? 0.35 : 1, overflow: "hidden",
                        boxShadow: isHighlighted ? "0 0 20px rgba(251,191,36,0.5), inset 0 0 15px rgba(251,191,36,0.15)" : isSelected ? "0 0 10px rgba(255,255,255,0.1)" : "none",
                        cursor: "grab", direction: "rtl"
                      }}
                      title={item.text}
                    >
                      <div onPointerDown={(e) => { if (e.button > 0) return; e.stopPropagation(); e.preventDefault(); setDragging({itemId: item.id, edge: 'start'}); }}
                        style={{ position: "absolute", touchAction: "none", left: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isSelected ? "rgba(255,255,255,0.4)" : "transparent", borderRadius: "4px 0 0 4px", zIndex: 11 }}
                        onMouseEnter={(e) => e.currentTarget.style.background = "rgba(255,255,255,0.3)"}
                        onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = isSelected ? "rgba(255,255,255,0.4)" : "transparent"; }}
                      />
                      {widthPct > 3 && <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.8)', whiteSpace: 'nowrap', padding: '0 8px', pointerEvents: 'none', userSelect: 'none' }}><span style={{color: 'rgba(255,255,255,0.4)', paddingRight: '4px'}}>مقطع {i + 1}</span> {item.text?.substring(0, 20)}</span>}
                      <div onPointerDown={(e) => { if (e.button > 0) return; e.stopPropagation(); e.preventDefault(); setDragging({itemId: item.id, edge: 'end'}); }}
                        style={{ position: "absolute", touchAction: "none", right: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isSelected ? "rgba(255,255,255,0.4)" : "transparent", borderRadius: "0 4px 4px 0", zIndex: 11 }}
                        onMouseEnter={(e) => e.currentTarget.style.background = "rgba(255,255,255,0.3)"}
                        onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = isSelected ? "rgba(255,255,255,0.4)" : "transparent"; }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Audio Waveform Layer - Original Video Audio */}
            <div style={{ height: "40px", position: "relative", background: "rgba(52,211,153,0.03)", overflow: "hidden" }}>
              <div style={{ position: "sticky", left: 0, width: "65px", height: "100%", background: "rgba(26,26,28,0.95)", zIndex: 25, display: "flex", alignItems: "center", justifyContent: "center", borderRight: "1px solid rgba(255,255,255,0.05)", fontSize: "10px", color: "var(--text-secondary)", direction: "rtl", boxShadow: "2px 0 5px rgba(0,0,0,0.2)" }}>
                 <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{marginLeft: '4px'}}><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>
                 الأصلي
              </div>
              <div className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0 }}>
                <WaveformLayer projectId={projectId} originalDur={originalDur} mergedView={!!mergedView} segments={project?.segmentData?.segments || []} />
              </div>
            </div>

            {/* Audio Tracks Layer — user-added audio/SFX */}
            <AudioTracksLayer
              project={project} setProject={setProject} projectId={projectId}
              originalDur={originalDur} effectiveOriginalTime={effectiveOriginalTime}
              timelineRef={timelineRef} dragging={dragging} setDragging={setDragging}
              seekTo={seekTo} toast={toast} formatTime={formatTime}
            />
          </div>

          {/* Playhead — draggable with wide grab area.
              In MERGED view the playhead position uses output time: the
              merged bar's length is outDur, and the playback time IS output
              time, so a direct fraction lines up exactly. */}
          {videoDuration > 0 && (() => {
            let playPct;
            if (mergedView && project?.segmentData?.segments?.length) {
              const segsM = project.segmentData.segments;
              const outDurM = segsM.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0) || 1;
              // map original time → output time
              let outT = 0;
              for (const seg of segsM) {
                if (effectiveOriginalTime >= seg.start && effectiveOriginalTime <= seg.end) {
                  outT = (seg.outputStart || 0) + (effectiveOriginalTime - seg.start);
                  break;
                }
                if (effectiveOriginalTime > seg.end) {
                  outT = (seg.outputStart || 0) + (seg.end - seg.start);
                }
              }
              playPct = (outT / outDurM) * 100;
            } else {
              playPct = (effectiveOriginalTime / (originalDur || 1)) * 100;
            }
            return (
            <div className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0, pointerEvents: "none", zIndex: 30 }}>
              <div
                style={{ position: "absolute", left: `calc(${playPct}% - 6px)`, top: 0, bottom: 0, width: "14px", transition: "none", cursor: "col-resize", pointerEvents: "auto", touchAction: "none" }}
                onPointerDown={(e) => { if (e.button > 0) return; e.stopPropagation(); e.preventDefault(); setDragging({ itemId: 'playhead', edge: 'seek' }); }}
              >
                {/* Visible line */}
                <div style={{ position: "absolute", left: "6px", top: 0, bottom: 0, width: "2px", background: "var(--accent)", pointerEvents: "none" }} />
                {/* Grab circle */}
                <div style={{ position: "absolute", top: "-4px", left: "0px", width: "14px", height: "14px", background: "var(--accent)", borderRadius: "50%", border: "2px solid #fff", cursor: dragging?.itemId === 'playhead' ? "grabbing" : "grab", zIndex: 31, boxShadow: "0 2px 5px rgba(0,0,0,0.5)" }} />
              </div>
            </div>
            );
          })()}
        </div>
      </div>

      {/* Time info */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px", fontSize: "10px", color: "var(--text-tertiary)", flexShrink: 0 }}>
        <span>{formatTime(effectiveOriginalTime)}</span>
        <span style={{ opacity: 0.5 }}>دبل كليك = تفعيل/حذف نقطة التوقف</span>
        <span>{formatTime(originalDur)}</span>
      </div>
    </div>
  );
}

// --- Sub-components ---

// Color config for overlay types
const OVERLAY_COLORS = {
  broll:  { bg: "rgba(59,130,246,0.35)",  bgSel: "rgba(59,130,246,0.6)",  border: "rgba(59,130,246,0.6)",  text: "#93c5fd", dot: "#3b82f6", label: "بي رول" },
  split:  { bg: "rgba(16,185,129,0.35)",  bgSel: "rgba(16,185,129,0.6)",  border: "rgba(16,185,129,0.6)",  text: "#6ee7b7", dot: "#10b981", label: "سبلت" },
  motion: { bg: "rgba(234,179,8,0.35)",   bgSel: "rgba(234,179,8,0.6)",   border: "rgba(234,179,8,0.6)",   text: "#fde047", dot: "#eab308", label: "موشن" },
};

function OverlaysLayer({ project, setProject, projectId, originalDur, effectiveOriginalTime, mergedView, timelineRef, dragging, setDragging, generatingBroll, handleDeleteBroll, seekTo, toast, formatTime, setContextMenu, setSelectedItemIdx, selectedClip, setSelectedClip, isClipSelected, toggleClip, rebuildPreview }) {
  // شارة نوع الكليب تتبع لغة الواجهة — الخطاف لازم يكون في **هذا** المكوّن،
  // فـtI18n المعرَّف في Timeline لا يصل هنا (مكوّنان منفصلان).
  const { t: tI18n } = useEditorLang();
  const isDraggingAnyBroll = dragging?.itemId?.startsWith('broll-drag');
  // ========================================================================
  // Build overlay list from the SHARED overlay plan — same numbers the render
  // uses. If the plan shrinks a clip (motion-collision) or drops it entirely,
  // the timeline reflects that so the user never sees a clip label that won't
  // actually appear in the final video.
  // ========================================================================
  const segs = project?.segmentData?.segments || [];
  const fps = project?.videoInfo?.fps || 30;
  // النمط split-broll: السبلتات تغطّي كامل مقاطعها فتظهر ممتدة على طول الفيديو.
  const allSplit = project?.mode === "split-broll";
  const plan = computeOverlayPlan({ motionCodes: project?.motionCodes || [], segments: segs, fps, allSplit });
  const planByKey = new Map();
  for (const mm of plan.motions) planByKey.set(mm.key, { ...mm, status: "accepted" });
  for (const bb of plan.brolls) planByKey.set(bb.key, bb);
  const droppedByKey = new Map(plan.dropped.map(d => [d.key, d]));

  // Map an output-time second back to the original input-time axis used by
  // the timeline ruler. Timeline tracks are laid out against `originalDur`
  // (uncut video), so we must convert.
  const outputToOriginalSec = (outSec) => {
    for (const s of segs) {
      const oStart = s.outputStart ?? 0;
      const oEnd = s.outputEnd ?? (oStart + (s.duration || (s.end - s.start)));
      if (outSec >= oStart && outSec <= oEnd + 1e-6) {
        return (s.start || 0) + (outSec - oStart);
      }
    }
    // Fallback: clamp to last segment end
    if (segs.length) {
      const last = segs[segs.length - 1];
      return last.end || (last.start || 0) + (last.duration || 0);
    }
    return outSec;
  };

  // مدة الإخراج (المقاطع المبقاة فقط) — يستخدمها origTimeToPct وcomputeDropTime
  // معاً، فلازم تبقى نفس القيمة بالاتجاهين (زمن أصلي↔نسبة%).
  const outDur = segs.reduce((s, sg) => s + Math.max(0, (sg.end || 0) - (sg.start || 0)), 0) || 1;

  // عكس outputToOriginalSec: زمن أصلي → نسبة % على عرض المسار — نفس تحويل
  // leftPct/widthPct للكليبات (بند: كليب التمويه لازم يطابق مكان الهبوط الفعلي
  // حرفياً، بما فيه العرض الموحّد mergedView).
  const origTimeToPct = (origT) => {
    if (mergedView && segs.length > 0) {
      for (const sg of segs) {
        if (origT >= sg.start && origT <= sg.end) return (((sg.outputStart || 0) + (origT - sg.start)) / outDur) * 100;
      }
      let best = 0, bestDist = Infinity;
      for (const sg of segs) {
        const dS = Math.abs((sg.start || 0) - origT);
        if (dS < bestDist) { bestDist = dS; best = sg.outputStart || 0; }
        const eOut = (sg.outputStart || 0) + Math.max(0, (sg.end || 0) - (sg.start || 0));
        const dE = Math.abs((sg.end || 0) - origT);
        if (dE < bestDist) { bestDist = dE; best = eOut; }
      }
      return (best / outDur) * 100;
    }
    return (origT / (originalDur || 1)) * 100;
  };

  // زمن الإفلات من موضع الماوس — نفس الصيغة المكرَّرة بكل onDrop فروع أدناه،
  // مُستخرجة هنا لِـ dragover (كليب التمويه) وللإفلات الفعلي معاً.
  //
  // بند مهم: بالعرض الموحّد (mergedView) المسار مرسوم بمقاطع القص متلاصقة
  // (بلا فراغات للمحذوف)، يعني كل بكسل بالشاشة = زمن إخراج (outDur) لا زمن
  // أصلي (originalDur الكامل شامل المحذوف). قبل هذا التصحيح كنا نحسب الكسر
  // كأنه زمن أصلي مباشرة، فيقفز الوقت الفعلي غالباً خارج كل مقطع (لأن
  // originalDur أكبر بكثير من outDur لما يكون فيه قص كثير)، فيسقط دايماً على
  // fallback "أقرب حافة" بـ origTimeToPct ويثبت على بداية المقطع. الحل: احسب
  // زمن الإخراج أولاً ثم حوّله لزمن أصلي عبر outputToOriginalSec.
  const computeDropTime = (e) => {
    const rect = timelineRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const x = e.clientX - rect.left + timelineRef.current.scrollLeft - 65;
    const w = (timelineRef.current.firstElementChild?.offsetWidth || timelineRef.current.scrollWidth) - 65;
    const frac = Math.max(0, Math.min(1, x / Math.max(1, w)));
    if (mergedView && segs.length > 0) return outputToOriginalSec(frac * outDur);
    return frac * originalDur;
  };
  const [dragGhost, setDragGhost] = useState(null);
  const GHOST_MIN_PX = 56; // أقل عرض بكسل لكليب التمويه — بدونه يصير خط رفيع بالفيديوهات الطويلة.

  // Build a list of PARTS, not overlays. Each overlay from the plan can split
  // into multiple parts (one per kept segment it crosses). Rendering one div
  // per part means the timeline shows the EXACT same pieces the render will
  // show — a clip that crosses a cut is drawn as two separate boxes, one on
  // each green segment, never painted on top of a removed (gray) region.
  const allOverlays = [];
  (project?.motionCodes || []).forEach((m, realIdx) => {
    if (m.type !== 'broll' && m.type !== 'split' && m.type !== 'motion') return;
    const key = overlayKeyOf(m);
    const p = planByKey.get(key);
    const dropped = droppedByKey.get(key);

    if (p) {
      const status = p.status || "accepted";
      const parts = (p.parts && p.parts.length > 0) ? p.parts : [{ startSec: p.startSec, endSec: p.endSec, segmentIndex: m.segmentIndex }];
      // For the drag seed: fullStart is the very first part's original-time
      // start, fullEnd is the last part's original-time end. We build these
      // from segmentIndex (exact) instead of the fuzzy output→original fn.
      const firstPart = parts[0];
      const lastPart = parts[parts.length - 1];
      const firstSeg = segs[firstPart.segmentIndex];
      const lastSeg = segs[lastPart.segmentIndex];
      const fullStart = firstSeg
        ? (firstSeg.start || 0) + (firstPart.startSec - (firstSeg.outputStart || 0))
        : outputToOriginalSec(p.startSec);
      const fullEnd = lastSeg
        ? (lastSeg.start || 0) + (lastPart.endSec - (lastSeg.outputStart || 0))
        : outputToOriginalSec(p.endSec);
      parts.forEach((part, partIdx) => {
        // Map EACH part's output-time bounds back to original time using the
        // exact segment the part lives in — not a lookup function. This stops
        // edge-case drift at segment boundaries that made clips look glued.
        const seg = segs[part.segmentIndex];
        const clipStart = seg
          ? (seg.start || 0) + (part.startSec - (seg.outputStart || 0))
          : outputToOriginalSec(part.startSec);
        const clipEnd = seg
          ? (seg.start || 0) + (part.endSec - (seg.outputStart || 0))
          : outputToOriginalSec(part.endSec);
        const clipDur = Math.max(0.1, clipEnd - clipStart);
        allOverlays.push({
          ...m, realIdx,
          clipStart, clipDur,
          status, reason: undefined,
          partIdx, totalParts: parts.length,
          isFirstPart: partIdx === 0,
          isLastPart: partIdx === parts.length - 1,
          fullStart, fullEnd,
        });
      });
    } else {
      // Dropped clip — still show it so the user can see WHY.
      const seg = segs[m.segmentIndex];
      const clipStart = m.customStartTime != null
        ? m.customStartTime
        : (m.originalStartTime != null ? m.originalStartTime : (seg?.start || 0));
      const clipDur = m.customDuration || 2;
      allOverlays.push({
        ...m, realIdx, clipStart, clipDur,
        status: "dropped", reason: dropped?.reason || "dropped",
        partIdx: 0, totalParts: 1, isFirstPart: true, isLastPart: true,
        fullStart: clipStart, fullEnd: clipStart + clipDur,
      });
    }
  });

  return (
    <div
      style={{ height: "46px", position: "relative", background: isDraggingAnyBroll ? "rgba(52,152,219,0.12)" : "rgba(255,255,255,0.02)" }}
      onDragOver={(e) => {
        e.preventDefault(); e.dataTransfer.dropEffect = "copy"; e.currentTarget.style.background = "rgba(52,152,219,0.15)";
        const trackWidthPx = (timelineRef.current?.firstElementChild?.offsetWidth || timelineRef.current?.scrollWidth || 0) - 65;
        setDragGhost({ time: computeDropTime(e), dur: readDragDuration(e, 3), trackWidthPx });
      }}
      onDragLeave={(e) => { e.currentTarget.style.background = "rgba(255,255,255,0.02)"; setDragGhost(null); }}
      onDrop={async (e) => {
        e.preventDefault();
        e.currentTarget.style.background = "rgba(255,255,255,0.02)";
        setDragGhost(null);
        const textData = e.dataTransfer.getData("text/plain");
        if (textData) {
          try {
            const dragData = JSON.parse(textData);
            if (dragData.type === "sidebar-broll" && dragData.motionIndex !== undefined) {
              if (!timelineRef.current) return;
              const dropTime = computeDropTime(e);
              try {
                await fetch("/api/project/update-broll", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ projectId, motionIndex: dragData.motionIndex, customStartTime: dropTime }) });
                toast.success(`تم نقل اللقطة لـ ${formatTime(dropTime)}`);
                const data = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
                setProject(data);
                if (rebuildPreview) await rebuildPreview();
              } catch(err) { toast.error(err.message); }
              return;
            } else if (dragData.type === "motion-template" && dragData.template) {
              // مكتبة الموشن: أضف قالباً مثبّتاً عند موضع الإفلات.
              if (!timelineRef.current) return;
              const dropTime = computeDropTime(e);
              toast.info("جاري إضافة الموشن...");
              try {
                const add = await fetch("/api/project/add-motion", {
                  method: "POST", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    projectId,
                    customStartTime: dropTime,
                    motionType: "template",
                    motionDescription: dragData.label || "موشن",
                    templateOverride: dragData.template,
                    templateProps: dragData.props || { words: dragData.words, highlight_idx: dragData.highlight_idx },
                  }),
                }).then(r => r.json());
                if (add.error) { toast.error(add.error); return; }
                const built = await fetch("/api/project/build-motion-template", {
                  method: "POST", headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ projectId, motionIndex: add.motionIndex }),
                }).then(r => r.json());
                if (built.error) { toast.error(built.error); return; }
                // موشن مضاف يدوياً لازم ياخذ الوش/هت مثل باقي الموشنات.
                try {
                  await fetch("/api/project/auto-sfx", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ projectId }),
                  });
                } catch {}
                toast.success(`تم إضافة الموشن عند ${formatTime(dropTime)}`);
                const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
                setProject(proj);
                if (rebuildPreview) await rebuildPreview();
              } catch (err) { toast.error(err.message); }
              return;
            } else if (dragData.type === "stock-video" && dragData.url) {
              if (!timelineRef.current) return;
              const dropTime = computeDropTime(e);
              toast.info("جاري إضافة لقطة Pexels...");
              const fd = new FormData();
              fd.append("projectId", projectId);
              fd.append("motionIndex", project?.motionCodes?.length || 0);
              fd.append("videoUrl", dragData.url);
              fd.append("startTime", dropTime);
              fd.append("duration", Math.min(dragData.duration || 3, 5));
              try {
                const res = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
                const data = await res.json();
                if (data.error) { toast.error(data.error); return; }
                toast.success("تم إضافة اللقطة!");
                const proj = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
                setProject(proj);
                if (rebuildPreview) await rebuildPreview();
              } catch(err) { toast.error(err.message); }
              return;
            }
          } catch(e2) {}
        }
        const files = e.dataTransfer.files;
        if (!files || files.length === 0) return;
        const file = files[0];
        if (!file.type.startsWith("video/") && !file.type.startsWith("image/")) { toast.error("فقط ملفات فيديو أو صور"); return; }
        if (!timelineRef.current) return;
        const dropTime = computeDropTime(e);
        toast.info(`جاري رفع "${file.name}" عند ${formatTime(dropTime)}...`);
        const fd = new FormData();
        fd.append("projectId", projectId);
        fd.append("motionIndex", project?.motionCodes?.length || 0);
        fd.append("file", file);
        fd.append("startTime", dropTime);
        fd.append("duration", 3);
        try {
          const res = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
          const data = await res.json();
          if (data.error) { toast.error(data.error); return; }
          toast.success("تم إضافة اللقطة!");
          const proj = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
          setProject(proj);
        } catch(err) { toast.error(err.message); }
      }}
    >
      {/* Track label with legend */}
      <div style={{ position: "sticky", left: 0, width: "65px", height: "100%", background: "rgba(26,26,28,0.95)", zIndex: 25, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", borderRight: "1px solid rgba(255,255,255,0.05)", fontSize: "10px", color: "var(--text-secondary)", direction: "rtl", boxShadow: "2px 0 5px rgba(0,0,0,0.2)", gap: "2px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "3px", fontSize: "9px" }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="2" width="20" height="20" rx="2" /><line x1="2" y1="12" x2="22" y2="12" /></svg>
          طبقات
        </div>
        <label style={{ cursor: "pointer", background: "rgba(52,152,219,0.2)", borderRadius: "4px", padding: "1px 5px", fontSize: "8px", color: "#85c1e9", transition: "all 0.2s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(52,152,219,0.4)"} onMouseLeave={e => e.currentTarget.style.background="rgba(52,152,219,0.2)"}>
          رفع +
          <input type="file" accept="video/*,image/*" style={{display:"none"}} onChange={async (e) => {
            const file = e.target.files?.[0]; if (!file) return;
            const fd = new FormData(); fd.append("projectId", projectId); fd.append("motionIndex", project?.motionCodes?.length || 0); fd.append("file", file);
            fd.append("startTime", effectiveOriginalTime); fd.append("duration", 3);
            try {
              const res = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
              const data = await res.json(); if (data.error) { toast.error(data.error); return; }
              toast.success("تم رفع اللقطة!"); const proj = await fetch(`/api/project?id=${projectId}`).then(r=>r.json()); setProject(proj);
              if (rebuildPreview) await rebuildPreview();
            } catch(err) { toast.error(err.message); }
          }} />
        </label>
      </div>
      <div className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0 }}>
        {/* كليب تمويه أثناء السحب — يبيّن مكان الهبوط بدقّة (نفس تحويل leftPct
            للكليبات الحقيقية) قبل ما يفلت المستخدم الماوس. */}
        {dragGhost && (() => {
          const leftPct = origTimeToPct(dragGhost.time);
          // عرض بالبكسل (مو نسبة) — نسبة ثابتة على فيديو طويل (دقائق) تطلع
          // شبه صفر وتظهر كخط رفيع. trackWidthPx مُحسوبة وقت dragover (بند:
          // ممنوع قراءة ref.current أثناء الرندر) + حد أدنى GHOST_MIN_PX.
          const widthPx = Math.max((dragGhost.dur / (originalDur || 1)) * Math.max(1, dragGhost.trackWidthPx || 0), GHOST_MIN_PX);
          return (
            <div style={{
              position: "absolute", left: `${leftPct}%`, width: `${widthPx}px`, top: "6px", bottom: "6px",
              background: "rgba(52,152,219,0.25)", border: "2px dashed rgba(93,173,226,0.9)",
              borderRadius: "6px", pointerEvents: "none", zIndex: 15,
              display: "flex", alignItems: "center", justifyContent: "center",
              backdropFilter: "blur(1px)",
            }}>
              <span style={{ fontSize: "10px", fontWeight: 700, color: "#eaf4fc", background: "rgba(26,26,28,0.75)", borderRadius: "4px", padding: "1px 5px", whiteSpace: "nowrap" }}>
                {formatTime(dragGhost.time)}
              </span>
            </div>
          );
        })()}
        {allOverlays.map((m, overlayIdx) => {
          const colors = OVERLAY_COLORS[m.type] || OVERLAY_COLORS.broll;
          // In merged view, each overlay is positioned by OUTPUT time so
          // it sits exactly over the merged kept-clips bar. Map clipStart
          // (original-time) → output via the segment table, then divide by
          // outDur. Outside merged view we keep original-time math.
          let leftPct, widthPct;
          if (mergedView && segs.length > 0) {
            const outDur = segs.reduce((s, sg) => s + Math.max(0, (sg.end || 0) - (sg.start || 0)), 0) || 1;
            const toOut = (origT) => {
              for (const sg of segs) {
                if (origT >= sg.start && origT <= sg.end) return (sg.outputStart || 0) + (origT - sg.start);
              }
              // Snap to nearest edge
              let best = 0, bestDist = Infinity;
              for (const sg of segs) {
                const dS = Math.abs((sg.start || 0) - origT);
                if (dS < bestDist) { bestDist = dS; best = sg.outputStart || 0; }
                const eOut = (sg.outputStart || 0) + Math.max(0, (sg.end || 0) - (sg.start || 0));
                const dE = Math.abs((sg.end || 0) - origT);
                if (dE < bestDist) { bestDist = dE; best = eOut; }
              }
              return best;
            };
            const outStart = toOut(m.clipStart);
            const outEnd = toOut(m.clipStart + m.clipDur);
            leftPct = (outStart / outDur) * 100;
            widthPct = Math.max(((outEnd - outStart) / outDur) * 100, 0.5);
          } else {
            leftPct = (m.clipStart / (originalDur || 1)) * 100;
            widthPct = Math.max((m.clipDur / (originalDur || 1)) * 100, 0.5);
          }
          const isDraggingThis = dragging?.itemId === `broll-drag-${m.realIdx}`;
          const isSelected = isClipSelected(m.type, m.realIdx);
          // Drag handles only on the outer edges of a split overlay: left
          // handle on the first part, right handle on the last part. Middle
          // parts get no handles (they're just visual slices of the same clip).
          const canResize = m.type !== 'motion' && (m.filename || m.type === 'split');
          const showLeftHandle = canResize && m.isFirstPart;
          const showRightHandle = canResize && m.isLastPart;
          const clipClass = `${m.type}-tl-clip overlay-tl-clip`;
          // Only the first part shows the text label, so a split overlay reads
          // as one clip (with continued boxes) instead of "موشن موشن موشن".
          // أسماء نصّية صرفة بلا أيقونات (طلب المستخدم) — والحالة تبقى بعلامة
          // صغيرة لأنها معلومة تحذيرية مهمة (تقليص/لن يظهر).
          const baseIcon = m.type === 'motion' ? tI18n.timeline.motion : m.type === 'split' ? tI18n.timeline.split : (m.filename ? tI18n.timeline.broll : (generatingBroll && generatingBroll.has(m.realIdx)) ? null : 'مفقود');
          const statusBadge = m.status === 'shrunk' ? ' ✂️' : (m.status === 'dropped' ? ' ⚠️' : '');
          const continuedBadge = (!m.isFirstPart) ? '⇠' : '';
          const icon = m.isFirstPart ? (baseIcon ? baseIcon + statusBadge : baseIcon) : continuedBadge;
          const isDropped = m.status === 'dropped';
          const reasonMsg = isDropped
            ? (m.reason === 'collides-with-motion' ? 'لن يظهر في الرندر — يتصادم مع موشن'
              : m.reason === 'collides-with-broll' ? 'لن يظهر — يتصادم مع لقطة أخرى'
              : m.reason === 'too-short' ? 'لن يظهر — أقل من 1.5s بعد التقليص'
              : 'لن يظهر في الرندر')
            : (m.status === 'shrunk' ? 'تم تقليص المدة لتجنب تصادم مع موشن'
              : (m.totalParts > 1 ? `جزء ${m.partIdx + 1}/${m.totalParts} — مقسوم على قصات الفيديو` : ''));

          return (
            <div key={`overlay-tl-${m.realIdx}-p${m.partIdx}`} className={clipClass}
              onPointerDown={(e) => {
                // سحب الكليب (موشن/بيرول/سبلت) يمين/يسار. كان التحريك للموشن
                // فقط، والبيرول/السبلت بلا تحريك إطلاقاً (شكوى المستخدم). كما
                // كان pointerTime محسوباً على محور الزمن الأصلي الخطي فينكسر
                // grab في العرض الموحّد — نستخدم computeDropTime (نفس تحويل
                // الإفلات المُصلَّح: بكسل → زمن إخراج → زمن أصلي).
                // لو ما تحرّك (نقرة فقط) فحارس onMouseUp يتجاهل الحفظ.
                if (e.button !== 0) return;
                if (!timelineRef.current) return;
                const pointerTime = computeDropTime(e);
                e.stopPropagation();
                // downX = نقطة الضغط لبوابة العتبة (تُقرأ في onMouseMove داخل Timeline).
                setDragging({ itemId: `broll-drag-${m.realIdx}`, edge: 'move', downX: e.clientX, seed: { start: m.fullStart, dur: m.fullEnd - m.fullStart, grab: pointerTime - m.fullStart } });
              }}
              onClick={(e) => {
                e.stopPropagation();
                // المؤشّر ما يقفز إلا لو كان **خارج** الكليب. كان كل نقرة ترجّعه
                // لبداية اللقطة، فيضيع مكانك كل ما اخترت كليباً لتعديله — وأنت
                // أصلاً واقف داخله تشوف النتيجة. النطاق = العنصر كاملاً
                // (fullStart..fullEnd) لا الجزء المرئي، فالكليب المقسوم على
                // قصّات يُعامل كوحدة واحدة. كله بالزمن الأصلي مثل effectiveOriginalTime.
                const spanStart = m.fullStart ?? m.clipStart;
                const spanEnd = m.fullEnd ?? (m.clipStart + (m.clipDur || 0));
                const inside = effectiveOriginalTime >= spanStart && effectiveOriginalTime <= spanEnd;
                if (!(e.metaKey || e.ctrlKey) && !inside) seekTo(m.clipStart);
                toggleClip(m.type, m.realIdx, e.metaKey || e.ctrlKey);
                // امسح تحديد مقطع الفيديو عند تحديد أوفرلي (تحديد واحد فقط).
                if (!(e.metaKey || e.ctrlKey)) setSelectedItemIdx && setSelectedItemIdx(null);
                // Surface the clip in the AI chat panel immediately so the
                // user can type "بدّلها بصورة..." without going through the
                // right-click menu. Uses the raw motionCode (m.realIdx maps
                // back into project.motionCodes).
                try {
                  const mc = project?.motionCodes?.[m.realIdx];
                  if (mc) {
                    const start = mc.outputStart ?? mc.startTime ?? m.clipStart ?? 0;
                    const end = mc.outputEnd ?? mc.endTime ?? (start + (mc.duration || m.clipDur || 2));
                    // Build a preview URL for the chat card. broll/split have a
                    // filename in the project dir; serve via /api/video so the
                    // <video> tag in the chat panel renders the first frame.
                    let previewUrl = null;
                    let previewKind = null;
                    if (mc.filename) {
                      previewUrl = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(mc.filename)}`;
                      previewKind = /\.(jpe?g|png|webp|gif)$/i.test(mc.filename) ? "image" : "video";
                    } else if (mc.templateProps?.image && /^https?:\/\//.test(mc.templateProps.image)) {
                      // موشن قالب فيه صورة (arrow-trail/circle-pop/…) → صورته المصدر (رابط بعيد).
                      previewUrl = mc.templateProps.image;
                      previewKind = "image";
                    } else if (mc.props?.imageUrl) {
                      // موشن يحمل صورة محلية (motion_visual_N.jpg) أو رابط.
                      const iu = mc.props.imageUrl;
                      previewUrl = /^https?:\/\//.test(iu) ? iu : `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(iu)}`;
                      previewKind = "image";
                    } else if (mc.thumbnail) {
                      previewUrl = mc.thumbnail;
                      previewKind = "image";
                    }
                    // مقابض التحكم على المعاينة (ClipTransformOverlay) —
                    // البي رول/السبلت فقط، والموشن ما له تحويل بصري.
                    window.dispatchEvent(new CustomEvent("editor:transform-clip", {
                      detail: (mc.type === "broll" || mc.type === "split") && mc.filename
                        ? { idx: m.realIdx, type: mc.type }
                        : null,
                    }));
                    window.dispatchEvent(new CustomEvent("chat:select-clip", {
                      detail: {
                        id: `mc-${m.realIdx}`,
                        kind: mc.type || m.type,
                        start, end,
                        text: mc.motionDescription || mc.brollKeywords || `${mc.type || m.type} #${m.realIdx}`,
                        motionIndex: m.realIdx,
                        previewUrl,
                        previewKind,
                        filename: mc.filename || null,
                      }
                    }));
                  }
                } catch {}
              }}
              onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); setContextMenu({ x: e.clientX, y: e.clientY, type: m.type, idx: m.realIdx }); }}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setContextMenu({ x: e.clientX, y: e.clientY, type: m.type, idx: m.realIdx }); }}
              style={{
                position: "absolute", left: `${leftPct}%`, width: `${widthPct}%`, top: "6px", bottom: "6px",
                background: isSelected ? colors.bgSel : (isDropped ? "rgba(120,120,120,0.15)" : (m.type !== 'motion' && !m.filename ? colors.bg.replace('0.3', '0.1') : colors.bg)),
                border: isSelected ? "2px solid #fbbf24" : isDraggingThis ? "2px solid var(--accent)" : (isDropped ? "1px dashed #ef4444" : `1px ${(m.type !== 'motion' && !m.filename) ? 'dashed' : 'solid'} ${colors.border}`),
                boxShadow: isSelected ? "0 0 14px rgba(251,191,36,0.55)" : "none",
                opacity: isDropped ? 0.45 : 1,
                filter: isDropped ? "grayscale(0.5)" : "none",
                borderRadius: m.totalParts > 1
                  ? (m.isFirstPart ? "6px 2px 2px 6px" : m.isLastPart ? "2px 6px 6px 2px" : "2px")
                  : "6px",
                display: "flex", alignItems: "center", justifyContent: "center",
                overflow: "visible", cursor: isDraggingThis ? "grabbing" : "grab", zIndex: isSelected ? 11 : (isDraggingThis ? 10 : 3),
                touchAction: "none" // الإصبع يسحب الكليب بدل ما يسكرول التايم لاين
              }}
              title={`${m.motionDescription || m.brollKeywords || ''}\n${formatTime(m.fullStart)} — ${formatTime(m.fullEnd)}${reasonMsg ? '\n' + reasonMsg : ''}\n(كليك يمين للخيارات)`}>
              {isDraggingThis && m.isFirstPart && (
                <div style={{ position: "absolute", left: 0, top: "-40px", bottom: "-10px", width: "100%", border: `2px dashed ${colors.dot}`, background: `${colors.bg.replace('0.3', '0.05')}`, pointerEvents: "none", zIndex: 1, borderRadius: "6px" }} />
              )}
              {showLeftHandle && <div onPointerDown={(e) => {
                if (e.button > 0) return;
                e.stopPropagation(); e.preventDefault();
                // Seed uses the FULL overlay span (across all parts), not this
                // one visual piece — resizing acts on the whole clip.
                setDragging({ itemId: `broll-drag-${m.realIdx}`, edge: 'start', downX: e.clientX, seed: { start: m.fullStart, dur: m.fullEnd - m.fullStart } });
              }}
                style={{ position: "absolute", touchAction: "none", left: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isDraggingThis ? `${colors.dot}99` : "transparent", borderRadius: "5px 0 0 5px", zIndex: 11 }}
                onMouseEnter={(e) => e.currentTarget.style.background = `${colors.dot}99`}
                onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = "transparent"; }}
              />}
              {/* الاسم **داخل** الكليب: كان span عادياً بلا حدود فيطفح خارج
                  الكليب الصغير ويتراكب مع جيرانه. الآن يُقصّ بعرض الكليب —
                  فالكليب الضيّق ما يبيّن اسمه حتى تقرّب (سلوك برامج المونتاج). */}
              <span
                className="overlay-tl-label"
                style={{ color: colors.text }}
              >
                {icon || (
                  <span style={{ animation: "pulse 1.5s infinite" }}>جاري الإعداد...</span>
                )}
              </span>
              {showRightHandle && <div onPointerDown={(e) => {
                if (e.button > 0) return;
                e.stopPropagation(); e.preventDefault();
                setDragging({ itemId: `broll-drag-${m.realIdx}`, edge: 'end', downX: e.clientX, seed: { start: m.fullStart, dur: m.fullEnd - m.fullStart } });
              }}
                style={{ position: "absolute", touchAction: "none", right: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isDraggingThis ? `${colors.dot}99` : "transparent", borderRadius: "0 5px 5px 0", zIndex: 11 }}
                onMouseEnter={(e) => e.currentTarget.style.background = `${colors.dot}99`}
                onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = "transparent"; }}
              />}
              {/* X button removed — users can delete via:
                  • Right-click → "🗑️ حذف العنصر"
                  • Select (click) + Delete/Backspace key
                  • Cmd/Ctrl+click multiple → Delete key */}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Audio Tracks Layer — SEPARATE timeline that uses OUTPUT time (not original)
// Has its own ruler, supports drag-to-move, resize, and volume control
function AudioTracksLayer({ project, setProject, projectId, originalDur, effectiveOriginalTime, timelineRef, dragging, setDragging, seekTo, toast, formatTime }) {
  const [volumePopup, setVolumePopup] = useState(null);
  const [audioDragging, setAudioDragging] = useState(null); // {trackId, mode: 'move'|'resize-start'|'resize-end', startX, startTime, startDuration}
  const audioLayerRef = useRef(null);
  // Hide auto-placed library SFX (riser/whoosh/hit/shutter) from the timeline:
  // user request — "الساوند افكت مو لازم يبان بالتايم لاين، خليه مسموع بالفيديو".
  // They still play in the live preview + final render via LiveAudioOverlay /
  // master.html, but the timeline only shows user-uploaded music/sfx so the
  // user can drag/resize/volume them.
  const tracks = (project?.audioTracks || []).filter((t) => !t.library);

  // Compute output duration (sum of kept segments)
  const outputDur = (() => {
    const segs = project?.segmentData?.segments || [];
    if (segs.length === 0) return originalDur || 60;
    return segs.reduce((sum, s) => sum + Math.max(0, (s.end || 0) - (s.start || 0)), 0);
  })();

  const handleUpload = async (file) => {
    if (!file) return;
    // Get current time in OUTPUT space
    const segs = project?.segmentData?.segments || [];
    let outTime = 0;
    if (segs.length > 0) {
      for (const s of segs) {
        if (effectiveOriginalTime >= s.start && effectiveOriginalTime <= s.end) {
          outTime = s.outputStart + (effectiveOriginalTime - s.start);
          break;
        }
      }
    } else {
      outTime = effectiveOriginalTime;
    }

    // Detect audio duration from file
    const audioDur = await new Promise((resolve) => {
      const audio = new Audio(URL.createObjectURL(file));
      audio.addEventListener("loadedmetadata", () => resolve(audio.duration || 5));
      audio.addEventListener("error", () => resolve(5));
    });

    const fd = new FormData();
    fd.append("projectId", projectId);
    fd.append("file", file);
    fd.append("startTime", outTime);
    fd.append("volume", 0.5);
    fd.append("duration", audioDur);
    fd.append("label", file.name.replace(/\.[^/.]+$/, ""));
    try {
      const res = await fetch("/api/project/upload-audio", { method: "POST", body: fd });
      const data = await res.json();
      if (data.error) { toast.error(data.error); return; }
      toast.success("تم إضافة المقطع الصوتي!");
      setProject(prev => ({ ...prev, audioTracks: data.tracks }));
    } catch (err) { toast.error(err.message); }
  };

  const updateTrack = async (trackId, updates) => {
    try {
      const res = await fetch("/api/project/upload-audio", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, trackId, ...updates }),
      });
      const data = await res.json();
      if (data.tracks) setProject(prev => ({ ...prev, audioTracks: data.tracks }));
    } catch (err) { toast.error(err.message); }
  };

  const deleteTrack = async (trackId) => {
    try {
      const res = await fetch("/api/project/upload-audio", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, trackId, action: "delete" }),
      });
      const data = await res.json();
      if (data.tracks) setProject(prev => ({ ...prev, audioTracks: data.tracks }));
      toast.success("تم حذف المقطع الصوتي");
    } catch (err) { toast.error(err.message); }
  };

  // Mouse handlers for drag/resize
  useEffect(() => {
    if (!audioDragging) return;
    const handleMove = (e) => {
      const layer = audioLayerRef.current;
      if (!layer) return;
      const rect = layer.getBoundingClientRect();
      const usableWidth = rect.width - 65; // minus sticky label
      const deltaX = e.clientX - audioDragging.startX;
      const deltaTime = (deltaX / usableWidth) * outputDur;

      setProject(prev => {
        const newTracks = (prev.audioTracks || []).map(t => {
          if (t.id !== audioDragging.trackId) return t;
          if (audioDragging.mode === "move") {
            return { ...t, startTime: Math.max(0, audioDragging.startTime + deltaTime) };
          }
          if (audioDragging.mode === "resize-end") {
            return { ...t, duration: Math.max(0.5, audioDragging.startDuration + deltaTime) };
          }
          if (audioDragging.mode === "resize-start") {
            const newStart = Math.max(0, audioDragging.startTime + deltaTime);
            const delta = newStart - audioDragging.startTime;
            return { ...t, startTime: newStart, duration: Math.max(0.5, audioDragging.startDuration - delta) };
          }
          return t;
        });
        return { ...prev, audioTracks: newTracks };
      });
    };
    const handleUp = () => {
      // Persist the change
      const finalTrack = (project?.audioTracks || []).find(t => t.id === audioDragging.trackId);
      if (finalTrack) {
        updateTrack(audioDragging.trackId, {
          startTime: finalTrack.startTime,
          duration: finalTrack.duration,
        });
      }
      setAudioDragging(null);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [audioDragging, outputDur, project]);

  return (
    <div
      ref={audioLayerRef}
      style={{ height: "48px", position: "relative", background: "rgba(251,191,36,0.04)", borderTop: "1px dashed rgba(251,191,36,0.2)" }}
      onDragOver={(e) => { e.preventDefault(); e.currentTarget.style.background = "rgba(251,191,36,0.12)"; }}
      onDragLeave={(e) => { e.currentTarget.style.background = "rgba(251,191,36,0.04)"; }}
      onDrop={(e) => {
        e.preventDefault();
        e.currentTarget.style.background = "rgba(251,191,36,0.04)";
        const files = e.dataTransfer.files;
        if (files?.length > 0 && files[0].type.startsWith("audio/")) handleUpload(files[0]);
      }}
    >
      <div style={{ position: "sticky", left: 0, width: "65px", height: "100%", background: "rgba(26,26,28,0.95)", zIndex: 25, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", borderRight: "1px solid rgba(255,255,255,0.05)", fontSize: "10px", color: "var(--text-secondary)", direction: "rtl", boxShadow: "2px 0 5px rgba(0,0,0,0.2)" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: "9px" }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{marginLeft: '4px'}}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>
          إضافي
        </div>
        <label style={{ cursor: "pointer", background: "rgba(251,191,36,0.2)", borderRadius: "4px", padding: "2px 6px", fontSize: "9px", color: "#fbbf24", marginTop: "2px" }}>
          رفع +
          <input type="file" accept="audio/*" style={{ display: "none" }} onChange={(e) => handleUpload(e.target.files?.[0])} />
        </label>
      </div>
      <div className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0 }}>
        {tracks.map((track) => {
          const segs = project?.segmentData?.segments || [];
          let displayStart = track.startTime;
          let displayEnd = track.startTime + (track.duration || 5);

          const outputToOriginal = (outT) => {
            for (const s of segs) {
            if (outT >= s.outputStart && outT <= s.outputEnd) {
              return s.start + (outT - s.outputStart);
            }
          }
          return outT;
        };

        const origStart = segs.length > 0 ? outputToOriginal(displayStart) : displayStart;
        const origEnd = segs.length > 0 ? outputToOriginal(displayEnd) : displayEnd;

        const startPct = (origStart / (originalDur || 1)) * 100;
        const widthPct = Math.max(((origEnd - origStart) / (originalDur || 1)) * 100, 1.5);
        const dur = track.duration || 5;

        return (
          <div key={track.id}
            onPointerDown={(e) => {
              if (e.button > 0) return;
              if (e.target.dataset.handle) return; // skip if clicking handle
              e.stopPropagation();
              setAudioDragging({
                trackId: track.id,
                mode: "move",
                startX: e.clientX,
                startTime: track.startTime,
                startDuration: track.duration || 5,
              });
            }}
            onClick={(e) => { e.stopPropagation(); }}
            style={{
              position: "absolute", left: `${startPct}%`, width: `${widthPct}%`,
              top: "5px", bottom: "5px",
              background: `linear-gradient(180deg, rgba(251,191,36,${0.2 + (track.volume || 0.5) * 0.3}), rgba(251,191,36,${0.1 + (track.volume || 0.5) * 0.2}))`,
              border: "1px solid rgba(251,191,36,0.6)",
              borderRadius: "6px",
              display: "flex", alignItems: "center", justifyContent: "center",
              overflow: "visible", cursor: audioDragging?.trackId === track.id ? "grabbing" : "grab", zIndex: 3,
              boxShadow: "0 2px 6px rgba(251,191,36,0.15)", touchAction: "none",
            }}
            title={`${track.label || track.originalName}\nالبداية (output): ${formatTime(track.startTime)}\nالطول: ${dur.toFixed(1)}s\nالمستوى: ${Math.round((track.volume || 0.5) * 100)}%`}
          >
            {/* Resize handle - start */}
            <div data-handle="start" onPointerDown={(e) => {
              if (e.button > 0) return;
              e.stopPropagation();
              setAudioDragging({
                trackId: track.id,
                mode: "resize-start",
                startX: e.clientX,
                startTime: track.startTime,
                startDuration: track.duration || 5,
              });
            }}
              style={{ position: "absolute", touchAction: "none", left: 0, top: 0, bottom: 0, width: "5px", cursor: "col-resize", background: "rgba(251,191,36,0.6)", borderRadius: "5px 0 0 5px", zIndex: 12 }}
            />

            <span style={{ fontSize: "9px", color: "#fbbf24", fontWeight: 700, whiteSpace: "nowrap", padding: "0 12px", textShadow: "0 1px 2px rgba(0,0,0,0.5)", pointerEvents: "none" }}>
              🎵 {(track.label || track.originalName || "").substring(0, 14)} ({dur.toFixed(1)}s)
            </span>

            {/* Resize handle - end */}
            <div data-handle="end" onPointerDown={(e) => {
              if (e.button > 0) return;
              e.stopPropagation();
              setAudioDragging({
                trackId: track.id,
                mode: "resize-end",
                startX: e.clientX,
                startTime: track.startTime,
                startDuration: track.duration || 5,
              });
            }}
              style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "5px", cursor: "col-resize", background: "rgba(251,191,36,0.6)", borderRadius: "0 5px 5px 0", zIndex: 12 }}
            />

            {/* Volume button */}
            <button
              data-handle="volume"
              onClick={(e) => { e.stopPropagation(); setVolumePopup(volumePopup === track.id ? null : track.id); }}
              onPointerDown={(e) => e.stopPropagation()}
              style={{ position: "absolute", left: "8px", top: "2px", background: "rgba(0,0,0,0.6)", border: "none", color: "#fbbf24", borderRadius: "3px", width: "20px", height: "18px", fontSize: "10px", cursor: "pointer", zIndex: 13, display: "flex", alignItems: "center", justifyContent: "center" }}
              title="مستوى الصوت"
            >🔊</button>

            {/* Volume popup */}
            {volumePopup === track.id && (
              <div onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} style={{
                position: "absolute", bottom: "calc(100% + 6px)", left: "0",
                background: "rgba(30,30,32,0.97)", border: "1px solid rgba(251,191,36,0.4)",
                borderRadius: "8px", padding: "10px", zIndex: 100, minWidth: "160px",
                backdropFilter: "blur(12px)",
                boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
              }}>
                <div style={{ fontSize: "11px", color: "#fbbf24", marginBottom: "6px", fontWeight: 600 }}>
                  🔊 مستوى الصوت: {Math.round((track.volume || 0.5) * 100)}%
                </div>
                <input type="range" min="0" max="1" step="0.05" value={track.volume || 0.5}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    setProject(prev => ({
                      ...prev,
                      audioTracks: (prev.audioTracks || []).map(t => t.id === track.id ? { ...t, volume: v } : t)
                    }));
                  }}
                  onPointerUp={(e) => updateTrack(track.id, { volume: parseFloat(e.target.value) })}
                  style={{ width: "100%", accentColor: "#fbbf24" }}
                />
                <div style={{ fontSize: "10px", color: "var(--text-tertiary)", marginTop: "8px", marginBottom: "4px" }}>
                  ⏱️ الطول: {(track.duration || 5).toFixed(1)}s
                </div>
                <input type="range" min="0.5" max="60" step="0.5" value={track.duration || 5}
                  onChange={(e) => {
                    const d = parseFloat(e.target.value);
                    setProject(prev => ({
                      ...prev,
                      audioTracks: (prev.audioTracks || []).map(t => t.id === track.id ? { ...t, duration: d } : t)
                    }));
                  }}
                  onPointerUp={(e) => updateTrack(track.id, { duration: parseFloat(e.target.value) })}
                  style={{ width: "100%", accentColor: "#fbbf24" }}
                />
              </div>
            )}

            <button
              data-handle="delete"
              onClick={(e) => { e.stopPropagation(); deleteTrack(track.id); }}
              onPointerDown={(e) => e.stopPropagation()}
              style={{ position: "absolute", right: "8px", top: "2px", background: "rgba(231,76,60,0.85)", border: "none", color: "white", borderRadius: "4px", width: "18px", height: "18px", fontSize: "10px", lineHeight: "16px", padding: 0, cursor: "pointer", zIndex: 13 }}
            >✕</button>
          </div>
        );
      })}
      </div>
    </div>
  );
}

// Waveform visualization — renders audio amplitude as bars behind video clips
function WaveformLayer({ projectId, originalDur, mergedView, segments }) {
  const canvasRef = useRef(null);
  const [waveData, setWaveData] = useState(null);

  useEffect(() => {
    if (!projectId) return;
    fetch(`/api/project/waveform?id=${projectId}&samples=1200&v=${Date.now()}`)
      .then(r => r.json())
      .then(d => { if (d.waveform) setWaveData(d); })
      .catch(() => {});
  }, [projectId]);

  useEffect(() => {
    if (!waveData || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const { waveform } = waveData;
    const audioDur = waveData.duration || originalDur || 1;
    const w = canvas.width;
    const h = canvas.height;
    const midY = h / 2;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(52, 211, 153, 0.25)";
    ctx.fillRect(0, midY - 0.5, w, 1);

    const drawBars = (xStart, xEnd, sampleStartIdx, sampleEndIdx) => {
      const samples = Math.max(1, sampleEndIdx - sampleStartIdx);
      const pixelW = xEnd - xStart;
      const barWidth = Math.max(pixelW / samples, 1);
      for (let i = 0; i < samples; i++) {
        const amp = waveform[sampleStartIdx + i] || 0;
        const barH = Math.max(amp * midY * 0.9, 0.5);
        const x = xStart + i * barWidth;
        ctx.fillStyle = `rgba(52, 211, 153, ${0.4 + amp * 0.6})`;
        ctx.fillRect(x, midY - barH, Math.max(barWidth - 0.4, 0.5), barH);
        ctx.fillRect(x, midY, Math.max(barWidth - 0.4, 0.5), barH);
      }
    };

    if (mergedView && Array.isArray(segments) && segments.length > 0) {
      // Output-time mode: draw each kept segment's slice of the waveform at
      // its cumulative output position. Removed sections simply don't paint.
      const outDur = segments.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0) || 1;
      const sampleAt = (sec) => Math.round((sec / audioDur) * waveform.length);
      let accOut = 0;
      for (const seg of segments) {
        const sStart = seg.start || 0;
        const sEnd = seg.end || sStart;
        const segDur = Math.max(0, sEnd - sStart);
        if (segDur <= 0) continue;
        const xStart = (accOut / outDur) * w;
        const xEnd = ((accOut + segDur) / outDur) * w;
        const sampleStartIdx = Math.max(0, Math.min(waveform.length, sampleAt(sStart)));
        const sampleEndIdx = Math.max(sampleStartIdx + 1, Math.min(waveform.length, sampleAt(sEnd)));
        drawBars(xStart, xEnd, sampleStartIdx, sampleEndIdx);
        accOut += segDur;
      }
    } else {
      // Original-time mode: draw the whole waveform stretched across the
      // track (existing behaviour).
      drawBars(0, w, 0, waveform.length);
    }
  }, [waveData, mergedView, segments, originalDur]);

  if (!waveData) {
    return <div style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-tertiary)", fontSize: "10px" }}>جاري تحميل الصوت...</div>;
  }

  // In merged mode we fill the whole track width (track === outDur).
  // In original mode we keep the historical audio-duration ratio so the
  // waveform aligns with clips placed on original time.
  const audioDur = waveData.duration || originalDur || 1;
  const widthPct = mergedView
    ? 100
    : (originalDur > 0 ? (audioDur / originalDur) * 100 : 100);
  return (
    <canvas
      ref={canvasRef}
      width={1200}
      height={40}
      style={{ position: "absolute", top: 0, left: 0, width: `${widthPct}%`, height: "100%", pointerEvents: "none", zIndex: 1, opacity: 0.8 }}
    />
  );
}

export default memo(Timeline);
