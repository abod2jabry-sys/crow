"use client";
import { memo, useEffect, useCallback, useMemo, useRef, useState } from "react";
import { getFontFamily, DEFAULT_FONT_ID } from "@/lib/fonts";
import { computeOverlayPlan, computeSplitRuns } from "@/lib/overlay-timing";
import { handoffTransformCss } from "@/lib/motion-handoff";
import { ACCUM, easeOutExpo } from "@/lib/accum-hook";
import HyperframesMotionOverlay from "./HyperframesMotionOverlay";
import LiveAccumHookOverlay from "./LiveAccumHookOverlay";
import LiveCriticalMomentOverlay from "./LiveCriticalMomentOverlay";
import LiveCaptionsOverlay from "./LiveCaptionsOverlay";
import LiveHeadlineOverlay from "./LiveHeadlineOverlay";
import LiveHookOverlay from "./LiveHookOverlay";
import LiveHook5Overlay from "./LiveHook5Overlay";
import LiveHook6Overlay from "./LiveHook6Overlay";
import LiveBrollOverlay from "./LiveBrollOverlay";
import ClipTransformOverlay from "./ClipTransformOverlay";
import LiveTopMotionOverlay from "./LiveTopMotionOverlay";
import LiveIconsOverlay from "./LiveIconsOverlay";
import LiveAudioOverlay from "./LiveAudioOverlay";

// نسبة نزول المتكلم (%) عند وقت إخراج معيّن مع سلاسل السبلت — نفس منحنى الرندر
// (#cut y=25% مع حواف FADE، نزول فوري لو السلسلة من البداية، بقاء حتى النهاية).
const SPLIT_FADE_SEC = 0.18;
function splitShiftPct(out, splitRuns, totalSec, dropPct) {
  // النسبة من تحليل الوجه (dropPct 0-1) وإلا ٢٥٪ — نفس قيمة الرندر (meta.splitDropPct).
  const pct = dropPct > 0 ? dropPct * 100 : 25;
  for (const r of splitRuns || []) {
    if (out < r.startSec || out > r.endSec) continue;
    const startsVideo = r.startSec < 0.5;
    const endsVideo = totalSec > 0 && r.endSec >= totalSec - 0.1;
    const fadeIn = startsVideo ? 1 : Math.min(1, (out - r.startSec) / SPLIT_FADE_SEC);
    const fadeOut = endsVideo ? 1 : Math.min(1, (r.endSec - out) / SPLIT_FADE_SEC);
    return pct * Math.max(0, Math.min(fadeIn, fadeOut));
  }
  return 0;
}

function VideoPlayer({
  projectId, videoKey, showOriginal, setShowOriginal,
  videoRef, remotionPlayerRef, isPlaying, currentTime,
  videoVolume, setVideoVolume, sfxVolume, setSfxVolume,
  effectiveOriginalTime, lastSaved,
  handleUndo, handleRedo, undoStackLen, redoStackLen,
  handleSplitAtTime, seekTo,
  project,
  captionStyle,
  captionTick,
  captionYPosition,
  captionScale,
  captionBlend,
  hlText,
  hlBg,
  hookStyle,
  headlineStyle,
  fontId,
  previewVideoUrl, setPreviewVideoUrl,
  headlineYPosition, headlineXPosition, headlineScale,
  logoUrl, logoPosition,
  previewRendering, previewProgress, startPreviewRender, rendering,
  rebuildingPreview, savingTimeline,
  colorSettings,
  effectsSettings,
  backgroundOverlay,
  onTimeUpdate,
  onPlayStateChange,
  compareMode, setCompareMode,
  setProject,
  pushMotionUndo,
}) {
  const renderedRef = useRef(null);
  const edgeBlurRef = useRef(null);   // hookStyle 4 opening edge motion-blur
  const headlineText = project?.headlines?.[0] || "";
  const fx = effectsSettings || {};

  // ───── دبل-كليك على كلمة الكابشن لتعديلها (نقطة ٢) — event-driven، بلا polling ─────
  // الـiframe يبقى شفّافاً للنقر؛ عند الدبل-كليك على المسرح نسأل iframe الكابشن
  // «أي كلمة هنا؟» (elementFromPoint) فيرجّع هويتها → نعرض حقل تعديل صغير فوقها →
  // الحفظ عبر edit-caption-word (بالوقت الأصلي) + تحديث تفاؤلي محلي. صفر تكلفة
  // خاملة (مستمع رسالة واحد فقط، لا polling).
  const [editingLine, setEditingLine] = useState(null); // { lineStart, lineEnd, text, rect }
  const onStageDoubleClick = useCallback((e) => {
    const ifr = typeof document !== "undefined" && document.querySelector('iframe[title="caption-layer"]');
    if (!ifr || !ifr.contentWindow) return;
    const r = ifr.getBoundingClientRect();
    // داخل مساحة الكابشن؟ نمرّر الإحداثيات النسبية لـ iframe ليحدّد الجملة.
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    e.preventDefault(); // امنع ملء الشاشة الافتراضي للفيديو عند الدبل-كليك
    if (videoRef?.current && !videoRef.current.paused) videoRef.current.pause();
    ifr.contentWindow.postMessage({ type: "caption-hittest", x: e.clientX - r.left, y: e.clientY - r.top }, "*");
  }, [videoRef]);
  const saveCaptionLine = useCallback(async (newTextRaw) => {
    const L = editingLine;
    setEditingLine(null);
    if (!L) return;
    const newText = String(newTextRaw ?? "").trim();
    if (!newText || newText === String(L.text || "").trim()) return;
    if (L.lineStart == null) return; // بلا وقت أصلي لا نقدر نطابق
    try {
      const res = await fetch("/api/project/edit-caption-line", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, lineStart: L.lineStart, lineEnd: L.lineEnd, newText }),
      });
      if (!res.ok) return;
      // تحديث مضمون: أعِد جلب المشروع من القرص (المصدر) — يتغيّر توقيع الكابشن
      // فيُعاد تحميل الـiframe بالنص الجديد فوراً (بدل الاعتماد على تحديث تفاؤلي).
      const p = await fetch(`/api/project?id=${projectId}`).then((r) => r.json()).catch(() => null);
      if (p && !p.error && setProject) setProject(p);
    } catch { /* فشل صامت — الكابشن يبقى كما هو */ }
  }, [editingLine, projectId, setProject]);

  // Kinetic Handoff (m14) — push-in + slide on the live video around each
  // TEMPLATE motion, matching the renderer's #cut tweens (preview == render).
  // Only template motions without noKineticHandoff participate; AI motions and
  // circle-pop leave the video untouched.
  const handoffMotions = useMemo(() => {
    const segments = project?.segmentData?.segments || [];
    const fps = project?.videoInfo?.fps || 30;
    const plan = computeOverlayPlan({ motionCodes: project?.motionCodes || [], segments, fps });
    return plan.motions
      .filter((e) => e.m?.engine === "template" && !e.m?.noKineticHandoff)
      .map((e) => ({ startSec: e.startSec, endSec: e.endSec }));
  }, [project?.motionCodes, project?.segmentData, project?.videoInfo]);

  // سلاسل السبلت (نزول المتكلم) — يملكها VideoPlayer (حلقة rAF أدناه) ويركّبها مع
  // الـhandoff على نفس عنصر الفيديو، بدل ما يكتبها LiveBrollOverlay فيمسحها الـrAF.
  const splitRuns = useMemo(() => {
    const segments = project?.segmentData?.segments || [];
    const fps = project?.videoInfo?.fps || 30;
    // نمط «سبلت موشن»: النصف العلوي موشن متواصل — المتكلم نازل من أول
    // الفيديو لآخره (سلسلة واحدة اصطناعية، نفس قاعدة الرندر — معاينة==رندر).
    if (project?.mode === "split-motion") {
      const total = segments.reduce((s, seg) => Math.max(s, seg.outputEnd ?? 0), 0);
      return total > 0 ? [{ startSec: 0, endSec: total }] : [];
    }
    const plan = computeOverlayPlan({
      motionCodes: project?.motionCodes || [], segments, fps,
      allSplit: project?.mode === "split-broll",
    });
    return computeSplitRuns(plan.brolls);
  }, [project?.motionCodes, project?.segmentData, project?.videoInfo, project?.mode]);
  const splitTotalSec = useMemo(
    () => (project?.segmentData?.segments || []).reduce((s, seg) => Math.max(s, seg.outputEnd ?? 0), 0),
    [project?.segmentData]
  );

  // #11: احسب نزول السبلت من موضع الوجه مرة واحدة (لو فيه سبلت ولم يُحسب بعد).
  // يُخزَّن في meta.splitDropPct فيستعمله الرندر أيضاً (تطابق معاينة==رندر).
  const splitFaceTried = useRef(false);
  useEffect(() => {
    if (splitFaceTried.current || !splitRuns.length || project?.splitDropPct != null || !projectId) return;
    splitFaceTried.current = true;
    fetch("/api/project/detect-split-face", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d && typeof d.splitDropPct === "number" && setProject) {
          setProject((p) => ({ ...p, splitDropPct: d.splitDropPct, splitFaceCenterY: d.faceCenterY }));
        }
      })
      .catch(() => {});
  }, [splitRuns, project?.splitDropPct, projectId, setProject]);
  // ملاحظة: بناء لقطة هوك ٦ (hook6.mp4) يتم من HookSidebar عند اختيار اللوك فقط
  // (نفس نمط هوك ٥) — لتفادي بناءين متزامنين يتسابقان على meta ويثقلان المعالج.
  // ⚠️ Stabilize customFonts reference. project?.customFonts is a NEW array
  // every render — passing it raw to useEffect/getFontFamily would tear down
  // and recreate the @font-face <style> every render, which (combined with
  // a few unrelated re-renders) caused the headline / caption-style picker
  // to feel "frozen" while React thrashed the document head. Build a key
  // from id+filename so the dep set only changes when fonts ACTUALLY change.
  const customFontsKey = useMemo(() => {
    const arr = project?.customFonts;
    if (!Array.isArray(arr)) return "";
    return arr.map((f) => `${f.id}:${f.filename}`).join("|");
  }, [project?.customFonts]);
  const customFonts = useMemo(
    () => Array.isArray(project?.customFonts) ? project.customFonts : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [customFontsKey]
  );
  const fontFamily = getFontFamily(fontId || DEFAULT_FONT_ID, customFonts);
  // بند ٤ (data-driven): الحجب يُبنى على البيانات مو على النمط. النمطان الجديدان
  // (split-broll / broll-only) افتراضياً بلا هوك، لكن لو المستخدم فعّل الهوك
  // (meta.hookEnabled أو وجود هدلاين فعلي) يظهر فوراً — نفس القاعدة في الرندر.
  const isOverlayMode = project?.mode === "split-broll" || project?.mode === "broll-only";
  // العلم الصريح (hookEnabled true/false) يتغلب؛ وإلا نستدل بوجود هدلاين فعلي.
  const hookOn = project?.hookEnabled === true ? true
    : project?.hookEnabled === false ? false
    : !!(project?.headlines?.[0]);
  const noHook = isOverlayMode && !hookOn;

  // Register @font-face for any user-uploaded fonts so the editor preview
  // can render them. The same fonts get re-registered in master.html at
  // render time (see render-hyperframes/route.js) so preview === render.
  useEffect(() => {
    if (!customFonts.length || !projectId) return;
    const styleEl = document.createElement("style");
    styleEl.dataset.customFontsFor = projectId;
    styleEl.textContent = customFonts.map((f) => {
      const safe = String(f.name).replace(/'/g, "");
      const url = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(f.filename)}`;
      return `@font-face { font-family: '${safe}'; src: url('${url}'); font-display: swap; }`;
    }).join("\n");
    document.head.appendChild(styleEl);
    return () => { try { document.head.removeChild(styleEl); } catch {} };
  }, [customFonts, projectId]);

  // (Caption/headline preview logic removed — use "👁️ رندر نهائي" for accurate preview.)

  // Build CSS filter from color settings
  const cs = colorSettings || {};
  const filterStr = [
    (cs.brightness ?? 100) !== 100 && `brightness(${(cs.brightness ?? 100) / 100})`,
    (cs.contrast ?? 100) !== 100 && `contrast(${(cs.contrast ?? 100) / 100})`,
    (cs.saturation ?? 100) !== 100 && `saturate(${(cs.saturation ?? 100) / 100})`,
    (cs.temperature ?? 0) !== 0 && `hue-rotate(${(cs.temperature ?? 0) * 0.6}deg)`,
    (cs.tint ?? 0) !== 0 && `hue-rotate(${(cs.tint ?? 0) * -0.3}deg)`,
    (cs.vibrance ?? 100) !== 100 && `saturate(${((cs.vibrance ?? 100) / 100) * 0.5 + 0.5})`,
    (cs.blur ?? 0) > 0 && `blur(${cs.blur * 0.3}px)`,
  ].filter(Boolean).join(" ") || "none";

  // Vignette / Grain
  const vignetteOpacity = (cs.vignette ?? 0) / 100;
  const grainOpacity = (cs.grain ?? 0) / 200;

  // Segment-skip mode: native input video that auto-skips removed parts (handled in page.js)
  const isSegmentSkipMode = !showOriginal && !previewVideoUrl && !!project?.segmentData?.segments?.length;
  // Compare mode is only meaningful when BOTH videos are available (rendered
  // output exists + segments exist for the skip-view). Otherwise we fall back
  // to whichever single view is available.
  const canCompare = !!previewVideoUrl && !!project?.segmentData?.segments?.length;
  const inCompareMode = !!compareMode && canCompare && !showOriginal;

  // Drive the Kinetic Handoff transform from a requestAnimationFrame loop that
  // reads the video's REAL currentTime (~60fps), instead of the timeupdate-backed
  // `currentTime` state (~4fps). The handoff is a sub-second full-frame camera
  // move; at 4fps it renders as a coarse, laggy stutter ("الحركة غلط"). Applied
  // imperatively so React re-renders don't fight it. The render path is already
  // smooth (HyperFrames seeks every frame), so this only fixes preview parity.
  useEffect(() => {
    const liveView = !showOriginal && !inCompareMode && !previewVideoUrl && isSegmentSkipMode;
    const needZoom = hookStyle === 4;   // opening zoom-out + edge blur
    if (!liveView || (handoffMotions.length === 0 && !needZoom && splitRuns.length === 0)) {
      const v = videoRef?.current;
      if (v) v.style.transform = "";
      if (edgeBlurRef.current) edgeBlurRef.current.style.opacity = "0";
      return;
    }
    const segs = project?.segmentData?.segments || [];
    const rawToOut = (raw) => {
      for (const s of segs) {
        if (raw >= s.start && raw <= s.end) return s.outputStart + (raw - s.start);
      }
      return raw; // outside any kept segment — no handoff window will match
    };
    let id;
    const tick = () => {
      const v = videoRef?.current; // re-read each frame so a video remount is picked up
      const out = v ? rawToOut(v.currentTime) : 0;
      if (v) {
        let tf = handoffTransformCss(handoffMotions, out) || "";
        // Opening zoom-out (fast→slow) lives at output 0..ZOOM_DUR, before any
        // motion handoff — so it cleanly overrides the (empty) handoff there.
        if (needZoom && out < ACCUM.ZOOM_DUR) {
          const ez = easeOutExpo(Math.min(1, out / ACCUM.ZOOM_DUR));
          const scale = ACCUM.ZOOM_FROM + (1 - ACCUM.ZOOM_FROM) * ez;
          tf = `scale(${scale.toFixed(4)})`;
        }
        // نزول المتكلم مع السبلت — يُركَّب مع الـhandoff على نفس العنصر (مالك واحد)
        // فلا يُمسح. مطابق لنزول #cut في الرندر (y=25%).
        const shift = splitShiftPct(out, splitRuns, splitTotalSec, project?.splitDropPct);
        v.style.transform = shift > 0.01
          ? `translateY(${shift.toFixed(2)}%)${tf ? " " + tf : ""}`
          : tf;
      }
      if (needZoom && edgeBlurRef.current) {
        edgeBlurRef.current.style.opacity = String(Math.max(0, 1 - out / ACCUM.EDGE_DUR));
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(id);
      const v = videoRef?.current;
      if (v) v.style.transform = "";
      if (edgeBlurRef.current) edgeBlurRef.current.style.opacity = "0";
    };
  }, [handoffMotions, splitRuns, splitTotalSec, isSegmentSkipMode, inCompareMode, showOriginal, previewVideoUrl, videoRef, project?.segmentData, hookStyle]);

  // When compare mode is on, keep the two videos in sync: any play/pause/seek
  // on the main (cut-preview) video is mirrored to the rendered video.
  useEffect(() => {
    if (!inCompareMode) return;
    const main = videoRef?.current;
    const second = renderedRef.current;
    if (!main || !second) return;
    const onPlay = () => { second.play().catch(() => {}); };
    const onPause = () => { second.pause(); };
    const onSeek = () => {
      const drift = Math.abs(second.currentTime - main.currentTime);
      if (drift > 0.12) second.currentTime = main.currentTime;
    };
    main.addEventListener("play", onPlay);
    main.addEventListener("pause", onPause);
    main.addEventListener("seeking", onSeek);
    main.addEventListener("timeupdate", onSeek);
    return () => {
      main.removeEventListener("play", onPlay);
      main.removeEventListener("pause", onPause);
      main.removeEventListener("seeking", onSeek);
      main.removeEventListener("timeupdate", onSeek);
    };
  }, [inCompareMode, videoRef, previewVideoUrl]);

  return (
    <>
      {/* Video Player */}
      <div className="player-container" onDoubleClick={onStageDoubleClick} style={{ position: "relative", overflow: "hidden", containerType: "size" }}>

        {/* Auto Zoom wrapper */}
        <div style={{
          width: "100%", height: "100%",
          transform: fx.autoZoom ? `scale(${Math.floor(currentTime / (fx.zoomSpeed || 3)) % 2 === 0 ? (fx.zoomIntensity || 1.2) : 1})` : "none",
          transformOrigin: "center 35%",
          transition: "transform 0.5s ease-out",
        }}>
          {showOriginal ? (
            <video ref={videoRef} key={`original-${videoKey}`}
              src={`/api/video?id=${projectId}&type=input&v=${videoKey}`}
              style={{ width: "100%", height: "100%", objectFit: "contain", filter: filterStr }}
              playsInline controls preload="metadata" />
          ) : inCompareMode ? (
            // SIDE-BY-SIDE: left = cut preview (segment-skip), right = final render.
            // Both videos stay in sync via the effect above.
            <div style={{ width: "100%", height: "100%", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, background: "#000" }}>
              <div style={{ position: "relative", background: "#000" }}>
                <video ref={videoRef} key={`skip-compare-${videoKey}`}
                  src={`/api/video?id=${projectId}&type=input&v=${videoKey}`}
                  style={{ width: "100%", height: "100%", objectFit: "contain", filter: filterStr, cursor: "pointer" }}
                  playsInline preload="metadata"
                  onClick={() => { const v = videoRef.current; if (!v) return; v.paused ? v.play() : v.pause(); }} />
                <div style={{ position: "absolute", top: 8, left: 8, padding: "3px 10px", borderRadius: 6, fontSize: 11, fontWeight: 700, background: "rgba(0,0,0,0.7)", color: "#fff", pointerEvents: "none" }}>
                  ✂️ المقصوص (Cut)
                </div>
              </div>
              <div style={{ position: "relative", background: "#000" }}>
                <video ref={renderedRef} key={`rendered-compare-${previewVideoUrl}`} src={previewVideoUrl}
                  style={{ width: "100%", height: "100%", objectFit: "contain" }}
                  playsInline preload="metadata" muted />
                <div style={{ position: "absolute", top: 8, left: 8, padding: "3px 10px", borderRadius: 6, fontSize: 11, fontWeight: 700, background: "rgba(34,197,94,0.9)", color: "#fff", pointerEvents: "none" }}>
                  🎬 الرندر النهائي
                </div>
              </div>
            </div>
          ) : previewVideoUrl ? (
            <video ref={videoRef} key={`rendered-${previewVideoUrl}`} src={previewVideoUrl}
              style={{ width: "100%", height: "100%", objectFit: "contain", filter: filterStr }}
              playsInline controls preload="metadata" />
          ) : isSegmentSkipMode ? (
            <video ref={videoRef} key={`skip-${videoKey}`}
              src={`/api/video?id=${projectId}&type=input&v=${videoKey}`}
              style={{ width: "100%", height: "100%", objectFit: "contain", filter: filterStr, cursor: "pointer",
                transformOrigin: "center center" }}
              playsInline preload="metadata"
              onClick={() => { const v = videoRef.current; if (!v) return; v.paused ? v.play() : v.pause(); }} />
          ) : null}
        </div>

        {/* hookStyle 4 — edge motion-blur during the opening zoom (clear center,
            blurred edges, fades out). backdrop-filter is fine in the live preview. */}
        {!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle === 4 && (
          <div ref={edgeBlurRef} style={{
            position: "absolute", inset: 0, zIndex: 5, pointerEvents: "none", opacity: 0,
            backdropFilter: `blur(${ACCUM.EDGE_BLUR_PX}px)`, WebkitBackdropFilter: `blur(${ACCUM.EDGE_BLUR_PX}px)`,
            maskImage: "radial-gradient(ellipse 70% 70% at 50% 50%, transparent 36%, #000 78%)",
            WebkitMaskImage: "radial-gradient(ellipse 70% 70% at 50% 50%, transparent 36%, #000 78%)",
          }} />
        )}

        {/* Overlays */}
        {(
          <>
            {/* Background Blur overlay */}
            {fx.bgBlur && (
              <div style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 2 }}>
                <div style={{
                  position: "absolute", inset: 0,
                  backdropFilter: `blur(${fx.blurAmount || 8}px)`,
                  WebkitBackdropFilter: `blur(${fx.blurAmount || 8}px)`,
                  maskImage: `radial-gradient(ellipse ${fx.clearZoneSize || 60}% ${(fx.clearZoneSize || 60) + 15}% at 50% 40%, transparent 70%, black 100%)`,
                  WebkitMaskImage: `radial-gradient(ellipse ${fx.clearZoneSize || 60}% ${(fx.clearZoneSize || 60) + 15}% at 50% 40%, transparent 70%, black 100%)`,
                }} />
              </div>
            )}
            {/* Background gradient overlay — PNG sits above video, alpha lets video show through.
                Mirrors the Remotion render layer ordering (Layer 1.5). */}
            {backgroundOverlay?.enabled && backgroundOverlay.gradientId && (
              <img
                src={`/backgrounds/${backgroundOverlay.gradientId}.png`}
                alt=""
                style={{
                  position: "absolute", inset: 0, width: "100%", height: "100%",
                  objectFit: "cover", pointerEvents: "none", zIndex: 2,
                }}
              />
            )}
            {/* Vignette overlay */}
            {vignetteOpacity > 0 && (
              <div style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 3,
                background: `radial-gradient(ellipse at center, transparent 40%, rgba(0,0,0,${vignetteOpacity}) 100%)` }} />
            )}
            {/* Film grain overlay */}
            {grainOpacity > 0 && (
              <div style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 3, opacity: grainOpacity, mixBlendMode: "overlay",
                backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")` }} />
            )}
            {/* Caption/Headline preview removed — the CSS approximation didn't match
                the Remotion render closely enough, and the mismatch was misleading.
                For accurate preview use the "👁️ رندر نهائي" button (free, quick). */}

            {/* Live b-roll / split overlay — full-screen, matches the
                Remotion BrollFade/SplitOverlay layout + transitions so the
                editor preview reflects what the published video shows. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <LiveBrollOverlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
              />
            )}

            {/* مقابض حجم/موضع اللقطة فوق المعاينة — تظهر عند تحديد بي رول/سبلت
                من التايم لاين. تُرسم بنفس تحويل طبقة البيرول فما تسحبه هنا هو
                ما يخرج في الفيديو النهائي. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <ClipTransformOverlay
                project={project}
                setProject={setProject}
                projectId={projectId}
                pushMotionUndo={pushMotionUndo}
              />
            )}

            {/* نمط «سبلت موشن»: الموشن العلوي المتواصل (iframe نصف علوي seek-driven).
                نفس بوابات بقية الطبقات الحية. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && project?.mode === "split-motion" && (
              <LiveTopMotionOverlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
              />
            )}

            {/* HyperFrames live motion overlay — shown only on the cut-preview view.
                In showOriginal/compare modes the motions are hidden because the
                user is comparing raw vs final, not previewing edits. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <HyperframesMotionOverlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
              />
            )}

            {/* م١٦: Critical Moment — black screen + word-by-word, above motions
                and captions. Same gating as the other live overlays. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <LiveCriticalMomentOverlay
                project={project}
                currentTime={currentTime}
                fontFamily={fontFamily}
              />
            )}

            {/* Live captions — بند ١: مضيف iframe لطبقة الكابشن الموحّدة
                (/api/project/caption-layer) — نفس HTML الرندر حرفياً. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <LiveCaptionsOverlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
                fontId={fontId}
                captionStyle={captionStyle}
                captionTick={captionTick}
                captionY={captionYPosition}
                captionScale={captionScale}
                captionBlend={captionBlend}
                hlText={hlText}
                hlBg={hlBg}
                hookStyle={hookStyle}
                noHook={noHook}
                onWordClick={setEditingLine}
              />
            )}

            {/* نقطة ٢: حقل تعديل جملة الكابشن العائم — يظهر فوق الجملة عند الدبل-كليك.
                Enter يحفظ، Esc يلغي، وينحفظ أيضاً عند النقر خارجه. */}
            {editingLine && (
              <input
                autoFocus
                defaultValue={editingLine.text}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); saveCaptionLine(e.currentTarget.value); }
                  else if (e.key === "Escape") { e.preventDefault(); setEditingLine(null); }
                }}
                onBlur={(e) => saveCaptionLine(e.currentTarget.value)}
                style={{
                  position: "absolute",
                  left: `${Math.max(6, editingLine.rect.x - 8)}px`,
                  top: `${editingLine.rect.y - 2}px`,
                  height: `${Math.max(editingLine.rect.h + 4, 30)}px`,
                  width: `${Math.max(editingLine.rect.w + 24, 180)}px`,
                  zIndex: 20, textAlign: "center", direction: "rtl",
                  fontSize: "16px", fontWeight: 700, color: "#111",
                  background: "#fff", border: "2px solid #fbbf24", borderRadius: "8px",
                  padding: "0 8px", outline: "none", boxShadow: "0 4px 16px rgba(0,0,0,0.5)",
                }}
              />
            )}

            {/* م١٢: اللوك ٣ — شاشة سوداء 45% + كابشن هوك مركزي كلمة-بكلمة. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle === 3 && !noHook && (
              <LiveHookOverlay
                project={project}
                currentTime={currentTime}
                fontFamily={fontFamily}
              />
            )}

            {/* اللوك ٤ — هوك متراكم: الجملة الأولى كلمة-بكلمة, أسطر محاذاة يمين. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle === 4 && !noHook && (
              <LiveAccumHookOverlay
                project={project}
                currentTime={currentTime}
                fontFamily={fontFamily}
              />
            )}

            {/* اللوك ٥ — الشخص المعزول فوق B-roll + الجملة كلمة-بكلمة فوقه. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle === 5 && !noHook && (
              <LiveHook5Overlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
                fontFamily={fontFamily}
              />
            )}

            {/* اللوك ٦ — تتبّع وجه + كابشن سطرين مضيء + هايلايت رمادي. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle === 6 && !noHook && (
              <LiveHook6Overlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
              />
            )}

            {/* Line-md icons (drag/resize). Sits above captions and below
                headline — same gating as the other overlays. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <LiveIconsOverlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
                setProject={setProject}
              />
            )}

            {/* Live headline — first 6s of the cut video. م١٢: مخفي في اللوك ٣ و٤ و٥ (بدون هدلاين). لوك ٦ يملك هدلاين قابل للتعديل. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle !== 3 && hookStyle !== 4 && hookStyle !== 5 && !noHook && (
              <LiveHeadlineOverlay
                project={project}
                currentTime={currentTime}
                fontFamily={fontFamily}
                headlineStyle={headlineStyle}
                headlineYPosition={headlineYPosition}
                headlineXPosition={headlineXPosition}
                headlineScale={headlineScale}
                hookStyle={hookStyle}
              />
            )}

            {/* Live sound effects / music tracks — same gating as visual overlays. */}
            {!showOriginal && !inCompareMode && !previewVideoUrl && (
              <LiveAudioOverlay
                project={project}
                projectId={projectId}
                currentTime={currentTime}
                isPlaying={isPlaying}
                sfxVolume={sfxVolume}
              />
            )}
          </>
        )}

        {/* Custom controls for segment-skip mode — show OUTPUT time */}
        {isSegmentSkipMode && (() => {
          const segs = project?.segmentData?.segments || [];
          const outDur = segs.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0);
          const fmt = (t) => {
            const s = Math.max(0, Math.floor(t || 0));
            return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
          };
          const pct = outDur > 0 ? Math.min(100, (currentTime / outDur) * 100) : 0;
          return (
            <div style={{
              position: "absolute", bottom: 0, left: 0, right: 0, zIndex: 15,
              background: "linear-gradient(to top, rgba(0,0,0,0.7) 0%, rgba(0,0,0,0) 100%)",
              padding: "20px 12px 8px", display: "flex", alignItems: "center", gap: "10px",
              pointerEvents: "auto",
            }}>
              <button
                onClick={() => { const v = videoRef.current; if (!v) return; v.paused ? v.play() : v.pause(); }}
                style={{ background: "rgba(255,255,255,0.15)", border: "none", color: "#fff", width: "32px", height: "32px", borderRadius: "50%", cursor: "pointer", fontSize: "14px" }}
              >{isPlaying ? "⏸" : "▶"}</button>
              <span style={{ color: "#fff", fontSize: "11px", fontFamily: "monospace", minWidth: "70px" }}>
                {fmt(currentTime)} / {fmt(outDur)}
              </span>
              <div
                style={{ flex: 1, height: "4px", background: "rgba(255,255,255,0.2)", borderRadius: "2px", cursor: "pointer", position: "relative" }}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = (e.clientX - rect.left) / rect.width;
                  const outTime = Math.max(0, Math.min(outDur, ratio * outDur));
                  seekTo(outTime, { isOutputTime: true });
                }}
              >
                <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${pct}%`, background: "var(--accent)", borderRadius: "2px" }} />
              </div>
            </div>
          );
        })()}

        {/* "Applying changes" indicator — surfaces while we save the
            timeline and rebuild the live preview. Without it the user
            couldn't tell whether their cut/delete actually went through.
            Anchored top-center so it never blocks captions or controls. */}
        {(rebuildingPreview || savingTimeline) && (
          <div style={{
            position: "absolute", top: 10, left: "50%", transform: "translateX(-50%)",
            zIndex: 14, pointerEvents: "none",
            background: "rgba(0,0,0,0.75)", color: "#fff",
            padding: "6px 14px", borderRadius: 999, fontSize: 12, fontWeight: 600,
            display: "flex", alignItems: "center", gap: 8,
            backdropFilter: "blur(6px)",
            boxShadow: "0 4px 14px rgba(0,0,0,0.4)",
          }}>
            <span style={{
              width: 12, height: 12, borderRadius: "50%",
              border: "2px solid rgba(255,255,255,0.25)",
              borderTopColor: "#fff",
              animation: "spin 0.8s linear infinite",
              display: "inline-block",
            }} />
            جاري تطبيق التعديلات...
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}

        {/* Logo overlay */}
        {logoUrl && (
          <img src={logoUrl} alt="logo" style={{
            position: "absolute", zIndex: 12, pointerEvents: "none",
            width: "clamp(30px, 8%, 60px)", height: "auto", opacity: 0.85,
            ...(logoPosition === "top-right" ? { top: "8px", right: "8px" } : { top: "8px", left: "8px" }),
          }} />
        )}

      </div>
    </>
  );
}

export default memo(VideoPlayer);
