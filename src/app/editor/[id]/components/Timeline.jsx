"use client";
import { memo, useState, useEffect, useRef, useLayoutEffect } from "react";
import { formatTime } from "./helpers";
import { computeOverlayPlan, keyOf as overlayKeyOf } from "../../../../lib/overlay-timing";
import { TRANSITIONS } from "../../../../lib/broll-transitions";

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
  const [contextMenu, setContextMenu] = useState(null);
  const [hoverTime, setHoverTime] = useState(null); // Used for snapping calculations if needed
  // Multi-select: array of {type, idx}. Cmd/Ctrl+click toggles, click selects single.
  const [selectedClips, setSelectedClips] = useState([]);

  // ─── م٥: زوم يثبت عند المؤشر (مو يرجع للبداية) ───────────────────────────
  // playPct مستقل عن الزوم (محسوب من الوقت)، فموضع المؤشر داخل المسار ثابت
  // نسبياً. نلتقط إزاحة المؤشر عن حافة العرض قبل الزوم، ونعيد ضبط scrollLeft
  // بعد إعادة الرسم حتى يبقى المؤشر تحت نفس نقطة الشاشة.
  const zoomAnchorRef = useRef(null);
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
          const sorted = [...selectedClips].sort((a, b) => b.idx - a.idx);
          for (const c of sorted) handleDeleteBroll(c.idx);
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

  // Click outside to deselect. EXCEPTION: clicks inside the floating
  // transform panel (`[data-transform-panel]`) — when the user grabs a
  // size/position slider the click event bubbles and would otherwise
  // close the panel mid-drag, forcing them to re-click the clip after
  // every nudge. User report: "وقت اجي بدي غير حجم لقطة معينة مجرد ما
  // اضغط على تحريك تختفي القائمة".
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
        && !e.target.closest("[data-transform-panel]")
        && !(timelineRef.current && timelineRef.current.contains(e.target))
      ) {
        setSelectedClips([]);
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
        e.preventDefault(); // Stop page scrolling
        changeZoomRef.current?.by(e.deltaY < 0 ? 1/3 : -1/3);
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [timelineRef]);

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
            <div style={{ position: "fixed", top: Math.min(contextMenu.y, window.innerHeight - 150), left: Math.min(contextMenu.x, window.innerWidth - 150), background: "rgba(35, 35, 38, 0.95)", backdropFilter: "blur(10px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px", padding: "4px", zIndex: 10000, minWidth: "140px", boxShadow: "0 4px 12px rgba(0,0,0,0.5)", direction: "rtl", display: "flex", flexDirection: "column", gap: "2px" }}>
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
                    💬 ناقش في AI
                  </button>
                  <button className="context-item" onClick={() => { updateSegment(contextMenu.id, 'type', contextMenu.itemType === 'keep' ? 'remove' : 'keep'); setContextMenu(null); }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    {contextMenu.itemType === 'keep' ? '🚫 استبعاد المقطع' : '✔️ إبقاء المقطع'}
                  </button>
                  <button className="context-item" onClick={() => { handleSplitAtTime(effectiveOriginalTime); setContextMenu(null); }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-primary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    ✂️ قص عند المؤشر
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
                        const isActive = (mc?.transition || 'white-flash') === tr.id;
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
                    💬 ناقش في AI
                  </button>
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
                      {contextMenu.type === 'broll' ? '🔀 تحويل لسبلت' : '🎥 تحويل لبي رول'}
                    </button>
                  )}
                  <button className="context-item" onClick={() => { handleDeleteBroll(contextMenu.idx); setContextMenu(null); }} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "#e74c3c", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(231,76,60,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                    🗑️ حذف العنصر
                  </button>
                </>
              )}
              <button className="context-item" onClick={() => setContextMenu(null)} style={{ textAlign: "right", padding: "6px 8px", background: "transparent", border: "none", color: "var(--text-secondary)", fontSize: "11px", borderRadius: "4px", cursor: "pointer", transition: "all 0.1s" }} onMouseEnter={e => e.currentTarget.style.background="rgba(255,255,255,0.1)"} onMouseLeave={e => e.currentTarget.style.background="transparent"}>
                إلغاء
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
          >Cut</button>
          <button className={`btn-mini ${showOriginal ? "active" : ""}`} onClick={() => { if (setCompareMode) setCompareMode(false); if (setMergedView) setMergedView(false); setShowOriginal(true); }}>أصلي</button>
          {/* "موحّد" — third view (user request). Collapses kept clips into a
              continuous bar with no visible cut boundaries. Playback still
              follows the cut sequence — only the timeline drawing changes. */}
          <button className={`btn-mini ${mergedView ? "active" : ""}`}
            onClick={() => { if (setCompareMode) setCompareMode(false); setShowOriginal(false); if (setPreviewVideoUrl) setPreviewVideoUrl(null); if (setMergedView) setMergedView(true); }}
            title="عرض التايم لاين موحّد — كليبات مدمجة بدون فواصل قص"
          >موحّد</button>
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
              {c.label}
            </span>
          ))}
        </div>
      </div>

      {/* Transform panel — visible when exactly ONE overlay clip is selected.
          Sliders for size + position + rotation. Mirrors the panel into the
          live preview AND the render so what you tweak here is what ships
          in the final MP4. User asked: "بدي امكانية بتحريك اللقطات الموجود
          في التايم لاين كبيرول اكبرها او صغرها". */}
      {selectedClips.length === 1 && (selectedClips[0].type === "broll" || selectedClips[0].type === "split") && (() => {
        const idx = selectedClips[0].idx;
        const mc = project?.motionCodes?.[idx];
        if (!mc || !mc.filename) return null;
        const tf = mc.transform || {};
        const scale = tf.scale ?? 1;
        const ox = tf.offsetX ?? 0;
        const oy = tf.offsetY ?? 0;
        const rot = tf.rotate ?? 0;
        const apply = (next) => {
          const updated = { ...mc, transform: { scale, offsetX: ox, offsetY: oy, rotate: rot, ...next } };
          const newProject = { ...project, motionCodes: [...project.motionCodes] };
          newProject.motionCodes[idx] = updated;
          setProject(newProject);
        };
        const persist = async () => {
          try {
            await fetch("/api/project/update-broll", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, motionIndex: idx, transform: project.motionCodes[idx].transform }),
            });
          } catch (e) { toast.error("فشل حفظ التحويل"); }
        };
        const reset = async () => {
          if (pushMotionUndo) pushMotionUndo();
          apply({ scale: 1, offsetX: 0, offsetY: 0, rotate: 0 });
          await persist();
        };
        const slider = (label, value, min, max, step, key, fmt) => (
          <div style={{ display: "flex", alignItems: "center", gap: "6px", flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: "10px", color: "var(--text-secondary)", minWidth: "36px" }}>{label}</span>
            <input type="range" min={min} max={max} step={step} value={value}
              // Snapshot the BEFORE state on first interaction so Ctrl+Z
              // restores it. mousedown / touchstart fire before the
              // first onChange so we capture pre-drag state cleanly.
              onMouseDown={() => pushMotionUndo && pushMotionUndo()}
              onTouchStart={() => pushMotionUndo && pushMotionUndo()}
              onChange={(e) => apply({ [key]: parseFloat(e.target.value) })}
              onMouseUp={persist} onTouchEnd={persist}
              style={{ flex: 1, accentColor: "var(--accent)" }} />
            <span style={{ fontSize: "10px", color: "var(--text-tertiary)", fontFamily: "monospace", minWidth: "32px", textAlign: "right" }}>{fmt(value)}</span>
          </div>
        );
        return (
          <div data-transform-panel="1" style={{
            display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "center",
            marginBottom: "4px", padding: "5px 10px",
            background: "rgba(99,102,241,0.08)", border: "1px solid rgba(99,102,241,0.3)",
            borderRadius: "6px", fontSize: "10px", direction: "rtl", flexShrink: 0,
          }}>
            <span style={{ fontWeight: 700, color: "#a5b4fc", whiteSpace: "nowrap" }}>
              🎯 تحويل {selectedClips[0].type === "split" ? "السبلت" : "البي رول"}
            </span>
            {slider("حجم",   scale, 0.2, 3,    0.05, "scale",   (v) => `${(v*100).toFixed(0)}%`)}
            {slider("X",     ox,    -100, 100, 1,    "offsetX", (v) => `${v.toFixed(0)}%`)}
            {slider("Y",     oy,    -100, 100, 1,    "offsetY", (v) => `${v.toFixed(0)}%`)}
            {slider("دوران", rot,   -180, 180, 1,    "rotate",  (v) => `${v.toFixed(0)}°`)}
            <button onClick={reset} style={{ fontSize: "10px", padding: "3px 8px", background: "rgba(255,255,255,0.05)", border: "1px solid var(--border)", borderRadius: "4px", color: "var(--text-secondary)", cursor: "pointer" }}>
              ↺ إعادة
            </button>
          </div>
        );
      })()}

      <div ref={timelineRef} onClick={handleTimelineClick}
        onMouseMove={(e) => {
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
            seekTo(e.altKey ? baseTime : getSnappedTime(baseTime));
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

              if (dragging.edge === 'start') {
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
        onMouseUp={async () => {
          if (dragging?.itemId?.startsWith('broll-drag-')) {
            const mcIdx = parseInt(dragging.itemId.replace('broll-drag-', ''));
            if (project?.motionCodes?.[mcIdx]) {
              const mc = project.motionCodes[mcIdx];
              try {
                await fetch("/api/project/update-broll", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ projectId, motionIndex: mcIdx, customStartTime: mc.customStartTime, customDuration: mc.customDuration })
                });
                toast.success("تم تحديث موضع اللقطة");
                // User wants every edit to immediately reflect in preview
                // and render. Drag-resize/move only saved motion_codes —
                // didn't trigger a project refresh + previewVideoUrl reset.
                // Calling rebuildPreview wires it into the same flow as
                // updateSegment (handleSaveAndRebuild), so the live preview
                // updates instantly after the drag ends.
                if (rebuildPreview) await rebuildPreview();
              } catch(e) { toast.error("فشل حفظ التعديل"); }
            }
          }
          setDragging(null);
          dragUndoPushedRef.current = false;
        }}
        onMouseLeave={() => { setDragging(null); dragUndoPushedRef.current = false; }}
        style={{ overflowX: "auto", position: "relative", cursor: dragging ? "col-resize" : "pointer", border: "1px solid var(--border)", borderRadius: "8px", background: "rgba(0,0,0,0.2)", direction: "ltr" }}>
        <div style={{ position: 'relative', width: `${zoomLevel * 100}%`, minWidth: '100%' }}>

          {/* Time Ruler — shows OUTPUT time when segments exist. In MERGED
              view the entire track represents output time directly (each
              kept clip sits side-by-side), so the ruler positions match
              t / outDur. In normal/cut view the ruler keeps mapping output
              time → the equivalent ORIGINAL position so the cut clips and
              ticks line up against the original-time x-axis. */}
          <div style={{ height: "24px", position: "relative", borderBottom: "1px solid rgba(255,255,255,0.05)", background: "var(--bg-secondary)" }}>
            <div className="track-bounds" style={{ position: "absolute", left: "65px", right: 0, top: 0, bottom: 0 }}>
              {(() => {
                const segs = project?.segmentData?.segments;
                const useOutput = segs?.length && !showOriginal;
                const outDur = useOutput ? segs.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0) : (originalDur || 60);
                const step = outDur > 60 ? 10 : 5;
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
                      <span style={{ fontSize: "9px", color: "rgba(255,255,255,0.4)", whiteSpace: "nowrap" }}>{Math.floor(t/60)}:{(Math.floor(t)%60).toString().padStart(2,'0')}</span>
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
              setContextMenu={setContextMenu}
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
                        onClick={(e) => { e.stopPropagation(); setSelectedItemIdx(timelineItems.indexOf(item)); seekTo(item.start); }}
                        onDoubleClick={(e) => { e.stopPropagation(); updateSegment(item.id, 'type', 'remove'); }}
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
                      onClick={(e) => { e.stopPropagation(); setSelectedItemIdx(i); seekTo(item.start); }}
                      onDoubleClick={(e) => { e.stopPropagation(); updateSegment(item.id, 'type', item.type === 'keep' ? 'remove' : 'keep'); }}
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
                      <div onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); setDragging({itemId: item.id, edge: 'start'}); }}
                        style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isSelected ? "rgba(255,255,255,0.4)" : "transparent", borderRadius: "4px 0 0 4px", zIndex: 11 }}
                        onMouseEnter={(e) => e.currentTarget.style.background = "rgba(255,255,255,0.3)"}
                        onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = isSelected ? "rgba(255,255,255,0.4)" : "transparent"; }}
                      />
                      {widthPct > 3 && <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.8)', whiteSpace: 'nowrap', padding: '0 8px', pointerEvents: 'none', userSelect: 'none' }}><span style={{color: 'rgba(255,255,255,0.4)', paddingRight: '4px'}}>مقطع {i + 1}</span> {item.text?.substring(0, 20)}</span>}
                      <div onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); setDragging({itemId: item.id, edge: 'end'}); }}
                        style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isSelected ? "rgba(255,255,255,0.4)" : "transparent", borderRadius: "0 4px 4px 0", zIndex: 11 }}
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
                style={{ position: "absolute", left: `calc(${playPct}% - 6px)`, top: 0, bottom: 0, width: "14px", transition: "none", cursor: "col-resize", pointerEvents: "auto" }}
                onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); setDragging({ itemId: 'playhead', edge: 'seek' }); }}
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

function OverlaysLayer({ project, setProject, projectId, originalDur, effectiveOriginalTime, mergedView, timelineRef, dragging, setDragging, generatingBroll, handleDeleteBroll, seekTo, toast, formatTime, setContextMenu, selectedClip, setSelectedClip, isClipSelected, toggleClip, rebuildPreview }) {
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
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; e.currentTarget.style.background = "rgba(52,152,219,0.15)"; }}
      onDragLeave={(e) => { e.currentTarget.style.background = "rgba(255,255,255,0.02)"; }}
      onDrop={async (e) => {
        e.preventDefault();
        e.currentTarget.style.background = "rgba(255,255,255,0.02)";
        const textData = e.dataTransfer.getData("text/plain");
        if (textData) {
          try {
            const dragData = JSON.parse(textData);
            if (dragData.type === "sidebar-broll" && dragData.motionIndex !== undefined) {
              const rect = timelineRef.current?.getBoundingClientRect();
              if (!rect) return;
              const x = e.clientX - rect.left + timelineRef.current.scrollLeft - 65;
              const w = (timelineRef.current.firstElementChild?.offsetWidth || timelineRef.current.scrollWidth) - 65;
              const dropTime = Math.max(0, (x / Math.max(1, w)) * originalDur);
              try {
                await fetch("/api/project/update-broll", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ projectId, motionIndex: dragData.motionIndex, customStartTime: dropTime }) });
                toast.success(`تم نقل اللقطة لـ ${formatTime(dropTime)}`);
                const data = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
                setProject(data);
                if (rebuildPreview) await rebuildPreview();
              } catch(err) { toast.error(err.message); }
              return;
            } else if (dragData.type === "stock-video" && dragData.url) {
              const rect = timelineRef.current?.getBoundingClientRect();
              if (!rect) return;
              const x = e.clientX - rect.left + timelineRef.current.scrollLeft - 65;
              const w = (timelineRef.current.firstElementChild?.offsetWidth || timelineRef.current.scrollWidth) - 65;
              const dropTime = Math.max(0, (x / Math.max(1, w)) * originalDur);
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
        const rect = timelineRef.current?.getBoundingClientRect();
        if (!rect) return;
        const x = e.clientX - rect.left + timelineRef.current.scrollLeft - 65;
        const w = (timelineRef.current.firstElementChild?.offsetWidth || timelineRef.current.scrollWidth) - 65;
        const dropTime = Math.max(0, (x / Math.max(1, w)) * originalDur);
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
          const baseIcon = m.type === 'motion' ? '✨ موشن' : m.type === 'split' ? '🔀 سبلت' : (m.filename ? '🎥 بي رول' : (generatingBroll && generatingBroll.has(m.realIdx)) ? null : '📹 مفقود');
          const statusBadge = m.status === 'shrunk' ? ' ✂️' : (m.status === 'dropped' ? ' ⚠️' : '');
          const continuedBadge = (!m.isFirstPart) ? ' ⇠' : '';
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
              onClick={(e) => {
                e.stopPropagation();
                if (!(e.metaKey || e.ctrlKey)) seekTo(m.clipStart);
                toggleClip(m.type, m.realIdx, e.metaKey || e.ctrlKey);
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
                    } else if (mc.thumbnail) {
                      previewUrl = mc.thumbnail;
                      previewKind = "image";
                    }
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
                overflow: "visible", cursor: "pointer", zIndex: isSelected ? 11 : (isDraggingThis ? 10 : 3)
              }}
              title={`${m.motionDescription || m.brollKeywords || ''}\n${formatTime(m.fullStart)} — ${formatTime(m.fullEnd)}${reasonMsg ? '\n' + reasonMsg : ''}\n(كليك يمين للخيارات)`}>
              {isDraggingThis && m.isFirstPart && (
                <div style={{ position: "absolute", left: 0, top: "-40px", bottom: "-10px", width: "100%", border: `2px dashed ${colors.dot}`, background: `${colors.bg.replace('0.3', '0.05')}`, pointerEvents: "none", zIndex: 1, borderRadius: "6px" }} />
              )}
              {showLeftHandle && <div onMouseDown={(e) => {
                e.stopPropagation(); e.preventDefault();
                // Seed uses the FULL overlay span (across all parts), not this
                // one visual piece — resizing acts on the whole clip.
                setDragging({ itemId: `broll-drag-${m.realIdx}`, edge: 'start', seed: { start: m.fullStart, dur: m.fullEnd - m.fullStart } });
              }}
                style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isDraggingThis ? `${colors.dot}99` : "transparent", borderRadius: "5px 0 0 5px", zIndex: 11 }}
                onMouseEnter={(e) => e.currentTarget.style.background = `${colors.dot}99`}
                onMouseLeave={(e) => { if (!dragging) e.currentTarget.style.background = "transparent"; }}
              />}
              <span style={{ fontSize: "9px", color: colors.text, fontWeight: 600, whiteSpace: "nowrap", padding: "0 8px" }}>
                {icon || (
                  <span style={{ display: "flex", alignItems: "center", gap: "4px", animation: "pulse 1.5s infinite" }}>جاري الإعداد...</span>
                )}
              </span>
              {showRightHandle && <div onMouseDown={(e) => {
                e.stopPropagation(); e.preventDefault();
                setDragging({ itemId: `broll-drag-${m.realIdx}`, edge: 'end', seed: { start: m.fullStart, dur: m.fullEnd - m.fullStart } });
              }}
                style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "6px", cursor: "col-resize", background: isDraggingThis ? `${colors.dot}99` : "transparent", borderRadius: "0 5px 5px 0", zIndex: 11 }}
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
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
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
            onMouseDown={(e) => {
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
              boxShadow: "0 2px 6px rgba(251,191,36,0.15)",
            }}
            title={`${track.label || track.originalName}\nالبداية (output): ${formatTime(track.startTime)}\nالطول: ${dur.toFixed(1)}s\nالمستوى: ${Math.round((track.volume || 0.5) * 100)}%`}
          >
            {/* Resize handle - start */}
            <div data-handle="start" onMouseDown={(e) => {
              e.stopPropagation();
              setAudioDragging({
                trackId: track.id,
                mode: "resize-start",
                startX: e.clientX,
                startTime: track.startTime,
                startDuration: track.duration || 5,
              });
            }}
              style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: "5px", cursor: "col-resize", background: "rgba(251,191,36,0.6)", borderRadius: "5px 0 0 5px", zIndex: 12 }}
            />

            <span style={{ fontSize: "9px", color: "#fbbf24", fontWeight: 700, whiteSpace: "nowrap", padding: "0 12px", textShadow: "0 1px 2px rgba(0,0,0,0.5)", pointerEvents: "none" }}>
              🎵 {(track.label || track.originalName || "").substring(0, 14)} ({dur.toFixed(1)}s)
            </span>

            {/* Resize handle - end */}
            <div data-handle="end" onMouseDown={(e) => {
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
              onMouseDown={(e) => e.stopPropagation()}
              style={{ position: "absolute", left: "8px", top: "2px", background: "rgba(0,0,0,0.6)", border: "none", color: "#fbbf24", borderRadius: "3px", width: "20px", height: "18px", fontSize: "10px", cursor: "pointer", zIndex: 13, display: "flex", alignItems: "center", justifyContent: "center" }}
              title="مستوى الصوت"
            >🔊</button>

            {/* Volume popup */}
            {volumePopup === track.id && (
              <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} style={{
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
                  onMouseUp={(e) => updateTrack(track.id, { volume: parseFloat(e.target.value) })}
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
                  onMouseUp={(e) => updateTrack(track.id, { duration: parseFloat(e.target.value) })}
                  style={{ width: "100%", accentColor: "#fbbf24" }}
                />
              </div>
            )}

            <button
              data-handle="delete"
              onClick={(e) => { e.stopPropagation(); deleteTrack(track.id); }}
              onMouseDown={(e) => e.stopPropagation()}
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
