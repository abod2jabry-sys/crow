"use client";
import { useState, useEffect, useRef, useCallback, useMemo, use } from "react";
import useToast from "./components/useToast";
import { formatTime } from "./components/helpers";
import IconBar from "./components/IconBar";
import LeftPanel from "./components/LeftPanel";
import AIChatPanel from "./components/AIChatPanel";
import EditorTour from "./components/EditorTour";
import VideoPlayer from "./components/VideoPlayer";
import Timeline from "./components/Timeline";
import ResizeHandle from "./components/ResizeHandle";
import { useEditorStore, useEditorPersistence } from "@/lib/editor-store";
import { CREDIT_COSTS, ensureCredits, refreshCredits } from "@/lib/credits-client";

export default function EditorPage({ params }) {
  const { id: projectId } = use(params);
  const toast = useToast();

  // Hydrate from localStorage + autosave (for cross-cutting settings)
  useEditorPersistence(projectId);

  // === Settings (managed by zustand store with global undo) ===
  // Each field is a selector; setSetting is a single stable action.
  const setSetting = useEditorStore((s) => s.setSetting);
  const captionStyle = useEditorStore((s) => s.captionStyle);
  const captionTick = useEditorStore((s) => s.captionTick);
  const captionYPosition = useEditorStore((s) => s.captionYPosition);
  const captionScale = useEditorStore((s) => s.captionScale);
  const captionBlend = useEditorStore((s) => s.captionBlend);
  const hlText = useEditorStore((s) => s.hlText);
  const hlBg = useEditorStore((s) => s.hlBg);
  const hookStyle = useEditorStore((s) => s.hookStyle);
  const headlineYPosition = useEditorStore((s) => s.headlineYPosition);
  const headlineXPosition = useEditorStore((s) => s.headlineXPosition);
  const headlineScale = useEditorStore((s) => s.headlineScale);
  const headlineStyle = useEditorStore((s) => s.headlineStyle);
  const fontId = useEditorStore((s) => s.fontId);
  const logoUrl = useEditorStore((s) => s.logoUrl);
  const logoPosition = useEditorStore((s) => s.logoPosition);
  const colorSettings = useEditorStore((s) => s.colorSettings);
  const effectsSettings = useEditorStore((s) => s.effectsSettings);
  const backgroundOverlay = useEditorStore((s) => s.backgroundOverlay);
  // Stable setter wrappers — components keep their existing setX(value) API
  const setCaptionStyle = useCallback((v) => setSetting("captionStyle", v), [setSetting]);
  const setCaptionTick = useCallback((v) => setSetting("captionTick", v), [setSetting]);
  const setCaptionYPosition = useCallback((v) => setSetting("captionYPosition", v), [setSetting]);
  const setCaptionScale = useCallback((v) => setSetting("captionScale", v), [setSetting]);
  const setCaptionBlend = useCallback((v) => setSetting("captionBlend", v), [setSetting]);
  const setHlText = useCallback((v) => setSetting("hlText", v), [setSetting]);
  const setHlBg = useCallback((v) => setSetting("hlBg", v), [setSetting]);
  const setHookStyle = useCallback((v) => setSetting("hookStyle", v), [setSetting]);
  const setHeadlineYPosition = useCallback((v) => setSetting("headlineYPosition", v), [setSetting]);
  const setHeadlineXPosition = useCallback((v) => setSetting("headlineXPosition", v), [setSetting]);
  const setHeadlineScale = useCallback((v) => setSetting("headlineScale", v), [setSetting]);
  const setHeadlineStyle = useCallback((v) => setSetting("headlineStyle", v), [setSetting]);
  const setFontId = useCallback((v) => setSetting("fontId", v), [setSetting]);
  const setLogoUrl = useCallback((v) => setSetting("logoUrl", v), [setSetting]);
  const setLogoPosition = useCallback((v) => setSetting("logoPosition", v), [setSetting]);
  const setColorSettings = useCallback((v) => {
    // Support functional updater
    if (typeof v === "function") setSetting("colorSettings", v(useEditorStore.getState().colorSettings));
    else setSetting("colorSettings", v);
  }, [setSetting]);
  const setEffectsSettings = useCallback((v) => {
    if (typeof v === "function") setSetting("effectsSettings", v(useEditorStore.getState().effectsSettings));
    else setSetting("effectsSettings", v);
  }, [setSetting]);
  const setBackgroundOverlay = useCallback((v) => {
    if (typeof v === "function") setSetting("backgroundOverlay", v(useEditorStore.getState().backgroundOverlay));
    else setSetting("backgroundOverlay", v);
  }, [setSetting]);

  // Core state (transient — not in undo history)
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  // Expose to lightweight side-features (icon picker uses this to drop a
  // new icon at the playhead instead of t=0).
  useEffect(() => { if (typeof window !== "undefined") window.__editorCurrentTime = currentTime; }, [currentTime]);
  const [videoDuration, setVideoDuration] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  // Third timeline view (user request): "merged" mode collapses the cut
  // video into a single continuous bar with no visible split boundaries —
  // makes it easier to grab/reposition broll & motion overlays relative to
  // the final running time. Player behaviour matches Cut mode; only the
  // timeline drawing changes.
  const [mergedView, setMergedView] = useState(false);
  // النمطان split-broll/broll-only: المعاينة الافتراضية "موحّدة" (الوقت الناتج)
  // لتطابق الرندر تماماً — كل الفيديو سبلت/بيرول، فالعرض الخام (أصلي) يبان متفرّقاً
  // والسبلت "يطلع وينزل" ويربك. يُطبّق مرة واحدة عند تحميل النمط؛ المستخدم يقدر
  // يبدّل لـ"أصلي" يدوياً بعدها لو احتاج يعدّل القص.
  const modeViewAppliedRef = useRef(false);
  useEffect(() => {
    if (!modeViewAppliedRef.current && (project?.mode === "split-broll" || project?.mode === "broll-only" || project?.mode === "split-motion")) {
      modeViewAppliedRef.current = true;
      setMergedView(true);
    }
  }, [project?.mode]);

  // V2 Layout state
  const [activeLeftPanel, setActiveLeftPanel] = useState("transcript");

  // ── أحجام أقسام الواجهة (قابلة للسحب من الفواصل) ──
  // video = null يعني «تلقائي» (السلوك الأصلي) حتى أول سحب. تُحفظ محلياً عند
  // انتهاء السحب فقط (لا في كل فريم) وتبقى بين الجلسات.
  const PANE_DEFAULTS = { left: 340, chat: 370, video: null };
  const [paneSize, setPaneSize] = useState(PANE_DEFAULTS);
  const paneRef = useRef(paneSize);
  paneRef.current = paneSize;
  const videoBoxRef = useRef(null);
  const [winH, setWinH] = useState(900);
  useEffect(() => {
    try {
      const raw = localStorage.getItem("ve_pane_sizes");
      if (raw) setPaneSize((p) => ({ ...p, ...JSON.parse(raw) }));
    } catch {}
    const onResize = () => setWinH(window.innerHeight);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // الحفظ مؤجَّل تكة واحدة: onDone يُستدعى فور onChange، وحالة React ما تكون
  // انعكست بعد على paneRef (تُحدَّث في الرندر) — بلا التأجيل يُحفظ الحجم القديم
  // (ظهر فعلياً في دبل-كليك الإرجاع: الشات رجع ٣٧٠ بينما المحفوظ بقي ٤٩٠).
  const persistPanes = useCallback(() => {
    setTimeout(() => {
      try { localStorage.setItem("ve_pane_sizes", JSON.stringify(paneRef.current)); } catch {}
    }, 0);
  }, []);
  const setPane = useCallback((key, v) => setPaneSize((p) => ({ ...p, [key]: v })), []);

  // colorSettings + effectsSettings now come from useEditorStore (above) — central + undoable

  // Render/Export state
  const [rendering, setRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [exportedVideoUrl, setExportedVideoUrl] = useState(null);
  const [exportStage, setExportStage] = useState("");

  // Preview render state
  const [previewRendering, setPreviewRendering] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [previewVideoUrl, setPreviewVideoUrl] = useState(null);
  // Compare mode: when true and a rendered output exists, show cut preview +
  // rendered video side by side (user ask — see the two views together).
  const [compareMode, setCompareMode] = useState(false);
  // Keep the ref in sync for closures inside the video-events useEffect.
  // (defined after compareModeRef declaration below)

  // Timeline state
  const [timelineItems, setTimelineItems] = useState([]);
  const [selectedItemIdx, setSelectedItemIdx] = useState(null);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [savingTimeline, setSavingTimeline] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [videoKey, setVideoKey] = useState(Date.now());
  const [dragging, setDragging] = useState(null);
  const [generatingBroll, setGeneratingBroll] = useState(new Set());
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  // AI Command
  const [aiCommand, setAiCommand] = useState("");
  const [aiProcessing, setAiProcessing] = useState(false);
  const [aiMessages, setAiMessages] = useState([]);
  const [streamingText, setStreamingText] = useState("");
  const [highlightedSegmentId, setHighlightedSegmentId] = useState(null);
  const highlightTimerRef = useRef(null);

  // ─── م٢: ذاكرة الشات (تُحفظ على السيرفر فلا تضيع عند إعادة الفتح) ─────────
  const chatLoadedRef = useRef(false);
  const chatSaveTimerRef = useRef(null);
  const chatSaveWarnedRef = useRef(false); // كي لا يتكرّر تنبيه فشل حفظ المحادثة
  // يمنع الـ auto-analyze من الانطلاق قبل اكتمال تحميل التاريخ (سباق).
  const [chatHistoryReady, setChatHistoryReady] = useState(false);
  useEffect(() => {
    if (!projectId || chatLoadedRef.current) return;
    chatLoadedRef.current = true;
    (async () => {
      try {
        const r = await fetch(`/api/project/chat?id=${projectId}`);
        if (r.ok) {
          const d = await r.json();
          if (Array.isArray(d?.messages) && d.messages.length) setAiMessages(d.messages);
        }
      } catch {} finally { setChatHistoryReady(true); }
    })();
  }, [projectId]);
  useEffect(() => {
    if (!projectId || !chatLoadedRef.current) return;
    if (chatSaveTimerRef.current) clearTimeout(chatSaveTimerRef.current);
    chatSaveTimerRef.current = setTimeout(() => {
      // احفظ آخر 100 رسالة فقط (سقف معقول لحجم الملف). لا نبتلع الفشل بصمت:
      // نعيد المحاولة مرة، ولو استمر الفشل ننبّه المستخدم مرّة واحدة (بلا تكرار).
      const toSave = aiMessages.slice(-100);
      const saveChat = async (attempt = 0) => {
        try {
          const r = await fetch(`/api/project/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId, messages: toSave }),
          });
          if (!r.ok) throw new Error("status " + r.status);
          chatSaveWarnedRef.current = false; // نجح الحفظ → اسمح بتنبيه مستقبلي
        } catch (e) {
          if (attempt < 1) { setTimeout(() => saveChat(attempt + 1), 1500); return; }
          console.error("[chat] save failed:", e);
          if (!chatSaveWarnedRef.current) {
            chatSaveWarnedRef.current = true;
            toast.error("تعذّر حفظ المحادثة تلقائياً — تحقّق من الاتصال.");
          }
        }
      };
      saveChat();
    }, 600);
    return () => { if (chatSaveTimerRef.current) clearTimeout(chatSaveTimerRef.current); };
  }, [aiMessages, projectId]);

  // Volume
  const [videoVolume, setVideoVolume] = useState(1);
  const [sfxVolume, setSfxVolume] = useState(0.5);

  // logoUrl + logoPosition now come from useEditorStore (above)

  // Undo/Redo
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);

  // Auto-Save
  const [lastSaved, setLastSaved] = useState(null);
  const autoSaveTimerRef = useRef(null);

  // Refs
  const videoRef = useRef(null);
  const remotionPlayerRef = useRef(null); // Remotion Player imperative API
  const timelineRef = useRef(null);
  const dragUndoPushedRef = useRef(false);

  // --- Derived values ---
  const videoDurFromInfo = project?.videoInfo?.duration || 0;
  const lastDecisionEnd = project?.decisions?.length > 0
    ? Math.max(...project.decisions.map(d => d.end || 0)) : 0;
  const originalDur = Math.max(videoDurFromInfo, lastDecisionEnd + 1);

  const outputToOriginal = useCallback((outTime) => {
    if (!project?.segmentData?.segments) return outTime;
    for (const seg of project.segmentData.segments) {
      if (outTime >= seg.outputStart && outTime <= seg.outputEnd) {
        return seg.start + (outTime - seg.outputStart);
      }
    }
    return outTime;
  }, [project]);

  // Live pointer to the video's raw (ORIGINAL) time — used directly for
  // transcript/timeline highlighting to avoid the drift caused by round-
  // tripping output→original→output through segment-start snapping.
  const [rawVideoTime, setRawVideoTime] = useState(0);

  // effectiveOriginalTime: what time is "now" in the ORIGINAL video.
  //   - showOriginal mode: raw video IS the original → use currentTime
  //   - segment-skip mode: the <video> element plays original time directly,
  //     we tracked it in rawVideoTime to avoid drift
  //   - preview-render mode: no raw video; fall back to the output→original map
  const effectiveOriginalTime = showOriginal
    ? currentTime
    : (previewVideoUrl ? outputToOriginal(currentTime) : rawVideoTime);

  // --- Undo/Redo ---
  // LIFO order of array-snapshot undo actions (newest last): 'motion' | 'timeline'.
  // The old code timestamped only motion entries and treated timeline items as
  // "now", so a timeline edit always beat a more-recent motion delete. This
  // explicit order log gives true LIFO across both stacks (so Ctrl+Z really
  // undoes the LAST thing you did — including a just-deleted motion/broll).
  const undoOrderRef = useRef([]);
  const redoOrderRef = useRef([]);
  // Always-fresh mirror of motionCodes so snapshots taken from handlers memoized
  // on [projectId] (deletions, AI actions) capture the CURRENT array, never a
  // stale closure value.
  const motionCodesRef = useRef(null);
  useEffect(() => { motionCodesRef.current = project?.motionCodes || null; }, [project?.motionCodes]);
  const pushUndo = useCallback((items) => {
    setUndoStack(prev => [...prev.slice(-49), JSON.parse(JSON.stringify(items))]); // deeper history (was 20)
    setRedoStack([]);
    motionRedoStackRef.current = []; // new action invalidates ALL redo (both stacks)
    undoOrderRef.current.push('timeline');
    redoOrderRef.current = [];
  }, []);

  // === Motion-codes undo stack (transforms, broll moves, etc.) ===
  // User asked: "اذا عدت مقاس شي اقدر رجعه اذا سويت كنترول زد". We snapshot
  // motionCodes BEFORE every transform-slider drag (caller pushes this on
  // mousedown). Each entry is timestamped so handleUndo/Redo can pick the
  // freshest action across this AND the existing timelineItems stack
  // (true LIFO across all action types).
  const motionUndoStackRef = useRef([]); // { ts, snapshot }
  const motionRedoStackRef = useRef([]);
  const undoTickRef = useRef(0); // bumps each push so React picks up button enable/disable
  const [, forceUndoRender] = useState(0);
  const pushMotionUndo = useCallback(() => {
    const mc = motionCodesRef.current;
    if (!Array.isArray(mc)) return;
    motionUndoStackRef.current.push({ ts: Date.now(), snapshot: JSON.parse(JSON.stringify(mc)) });
    if (motionUndoStackRef.current.length > 50) motionUndoStackRef.current.shift(); // deeper history (was 30)
    motionRedoStackRef.current = []; setRedoStack([]); // new action invalidates ALL redo
    undoOrderRef.current.push('motion');
    redoOrderRef.current = [];
    undoTickRef.current++;
    forceUndoRender(undoTickRef.current);
  }, []);

  // Persist a motionCodes array to disk (used by undo/redo so the render
  // sees the same state the UI just reverted to).
  const persistMotionCodes = useCallback(async (codes) => {
    try {
      await fetch("/api/project/update-broll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionCodes: codes }),
      });
    } catch {}
  }, [projectId]);

  const handleUndo = useCallback(() => {
    // True LIFO: pop the most-recent action kind off the order log. Fall back to
    // whichever stack is non-empty if the log is empty/desynced, then to the
    // zundo settings history.
    let didSomething = false;
    const order = undoOrderRef.current;
    let kind = order.length ? order[order.length - 1] : null;
    if (!kind) kind = motionUndoStackRef.current.length ? 'motion' : (undoStack.length ? 'timeline' : null);
    if (kind === 'motion' && motionUndoStackRef.current.length > 0) {
      const entry = motionUndoStackRef.current.pop();
      const currentSnapshot = JSON.parse(JSON.stringify(motionCodesRef.current || []));
      motionRedoStackRef.current.push({ ts: Date.now(), snapshot: currentSnapshot });
      setProject(p => ({ ...p, motionCodes: entry.snapshot }));
      persistMotionCodes(entry.snapshot);
      if (order.length) order.pop();
      redoOrderRef.current.push('motion');
      didSomething = true;
    } else if (kind === 'timeline' && undoStack.length > 0) {
      const prev = undoStack[undoStack.length - 1];
      setRedoStack(r => [...r, JSON.parse(JSON.stringify(timelineItems))]);
      setUndoStack(s => s.slice(0, -1));
      setTimelineItems(prev);
      setHasUnsavedChanges(true);
      if (order.length) order.pop();
      redoOrderRef.current.push('timeline');
      didSomething = true;
    }
    if (!didSomething) {
      const t = useEditorStore.temporal.getState();
      if (t.pastStates.length > 0) { t.undo(); didSomething = true; }
    }
    undoTickRef.current++;
    forceUndoRender(undoTickRef.current);
    if (didSomething) toast.info("↩️ تراجع");
    else toast.info("ما في شي أتراجع عنه");
  }, [undoStack, timelineItems, persistMotionCodes]);

  const handleRedo = useCallback(() => {
    let didSomething = false;
    const order = redoOrderRef.current;
    let kind = order.length ? order[order.length - 1] : null;
    if (!kind) kind = motionRedoStackRef.current.length ? 'motion' : (redoStack.length ? 'timeline' : null);
    if (kind === 'motion' && motionRedoStackRef.current.length > 0) {
      const entry = motionRedoStackRef.current.pop();
      const currentSnapshot = JSON.parse(JSON.stringify(motionCodesRef.current || []));
      motionUndoStackRef.current.push({ ts: Date.now(), snapshot: currentSnapshot });
      setProject(p => ({ ...p, motionCodes: entry.snapshot }));
      persistMotionCodes(entry.snapshot);
      if (order.length) order.pop();
      undoOrderRef.current.push('motion');
      didSomething = true;
    } else if (kind === 'timeline' && redoStack.length > 0) {
      const next = redoStack[redoStack.length - 1];
      setUndoStack(s => [...s, JSON.parse(JSON.stringify(timelineItems))]);
      setRedoStack(r => r.slice(0, -1));
      setTimelineItems(next);
      setHasUnsavedChanges(true);
      if (order.length) order.pop();
      undoOrderRef.current.push('timeline');
      didSomething = true;
    }
    if (!didSomething) {
      const t = useEditorStore.temporal.getState();
      if (t.futureStates.length > 0) { t.redo(); didSomething = true; }
    }
    undoTickRef.current++;
    forceUndoRender(undoTickRef.current);
    if (didSomething) toast.info("↪️ إعادة");
  }, [redoStack, timelineItems, persistMotionCodes]);

  // Convert original time → output (cut) time
  const originalToOutput = useCallback((origTime) => {
    if (!project?.segmentData?.segments) return origTime;
    for (const seg of project.segmentData.segments) {
      if (origTime >= seg.start && origTime <= seg.end) {
        return seg.outputStart + (origTime - seg.start);
      }
    }
    // Fallback: find nearest segment
    let best = origTime, bestDist = Infinity;
    for (const seg of project.segmentData.segments) {
      const dist = Math.abs(seg.start - origTime);
      if (dist < bestDist) { bestDist = dist; best = seg.outputStart; }
    }
    return best;
  }, [project]);

  // Keep refs so useEffect closures always use latest version without changing deps array size
  const origToOutRef = useRef(originalToOutput);
  origToOutRef.current = originalToOutput;
  // بند ٥: النطاقات المحذوفة من حالة التايم لاين المحلية (بالوقت الأصلي) —
  // يقرأها مشغّل segment-skip كل نبضة ليقفز الكلمة لحظة حذفها (قبل الحفظ).
  const removedRangesRef = useRef([]);
  removedRangesRef.current = (timelineItems || [])
    .filter(t => t.type === "remove")
    .map(t => ({ start: t.start, end: t.end }));
  const previewUrlRef = useRef(previewVideoUrl);
  previewUrlRef.current = previewVideoUrl;
  // Compare mode: when on, the LEFT video in the side-by-side view is the
  // segment-skip cut preview — we want skip logic to run even though
  // previewVideoUrl is set (it's just feeding the right-hand pane).
  const compareModeRef = useRef(compareMode);
  compareModeRef.current = compareMode;

  // Persistence (user ask): when the project loads, if a rendered output
  // already exists on disk, restore the export-panel URL so the user can
  // download last render. We DON'T auto-set previewVideoUrl anymore — that
  // would force the player into rendered-MP4 mode every time the user
  // cleared it (e.g. clicked "Cut" or made an edit). The Cut button + the
  // post-save flush already drop back to the live preview; auto-restoring
  // previewVideoUrl re-armed it on the next render and turned every "Cut"
  // click into a no-op. User reported missing SFX / overlays as a result.
  const renderedRestoredRef = useRef(false);
  useEffect(() => {
    if (!project?.renderedOutput?.url) return;
    const urlWithBust = `${project.renderedOutput.url}&v=${project.renderedOutput.mtime}`;
    if (!exportedVideoUrl) setExportedVideoUrl(urlWithBust);
    // First mount of an existing project: open in live preview mode so
    // overlays + SFX work without the user clicking anything. Don't touch
    // previewVideoUrl here — it stays null unless the user triggers a
    // fresh render, which will set it explicitly.
    renderedRestoredRef.current = true;
  }, [project?.renderedOutput?.mtime, project?.renderedOutput?.url, exportedVideoUrl]);

  // --- Seek --- accepts time in whatever coordinate the caller uses
  // Timeline buttons/clicks pass output time; transcript clicks pass original time
  // isSegmentSkipMode = native input video + auto-skip removed segments.
  // In compare mode the LEFT video is the cut preview, so skip logic runs
  // there too — even though previewVideoUrl is set (for the right-hand pane).
  const isSegmentSkipMode = !showOriginal
    && (!previewVideoUrl || compareMode)
    && !!project?.segmentData?.segments?.length;

  const seekTo = useCallback((time, { isOutputTime = false } = {}) => {
    if (!videoRef.current) return;
    if (showOriginal || !project?.segmentData?.segments?.length) {
      // Original mode — everything is original time
      videoRef.current.currentTime = time;
      setCurrentTime(time);
      setRawVideoTime(time);
    } else if (isSegmentSkipMode) {
      // Native input video, but timeline shows output time
      const origTime = isOutputTime ? outputToOriginal(time) : time;
      const outTime = isOutputTime ? time : originalToOutput(time);
      videoRef.current.currentTime = origTime;
      setCurrentTime(outTime);
      setRawVideoTime(origTime);
    } else {
      // Rendered preview — video uses output time
      const outTime = isOutputTime ? time : originalToOutput(time);
      videoRef.current.currentTime = outTime;
      setCurrentTime(outTime);
    }
  }, [showOriginal, originalToOutput, outputToOriginal, project, isSegmentSkipMode]);

  // --- Remove Word Range (word-level editing) ---
  // Splits a block into up to 3 parts: [keep-before, remove-middle, keep-after]
  // so the user can delete specific words without losing the full sentence.
  const removeWordsRange = useCallback((itemId, rangeStart, rangeEnd, removedText) => {
    const itemIdx = timelineItems.findIndex(t => t.id === itemId);
    if (itemIdx < 0) return;
    const item = timelineItems[itemIdx];
    pushUndo(timelineItems);

    const PAD = 0.05;
    const cutStart = Math.max(item.start, rangeStart - PAD);
    const cutEnd = Math.min(item.end, rangeEnd + PAD);
    const newItems = [...timelineItems];
    const replacements = [];
    const ts = Date.now();

    // Part 1: before the cut — keep
    if (cutStart - item.start > 0.1) {
      replacements.push({
        ...item, id: item.id, end: cutStart, type: "keep",
        text: (item.text || "").split(removedText || "")[0]?.trim() || item.text,
      });
    }
    // Part 2: the removed section
    replacements.push({
      ...item, id: `${item.id}-rm-${ts}`, start: cutStart, end: cutEnd,
      type: "remove", text: removedText || "(محذوف)", reason: "حذف كلمات يدوي",
    });
    // Part 3: after the cut — keep
    if (item.end - cutEnd > 0.1) {
      replacements.push({
        ...item, id: `${item.id}-aft-${ts}`, start: cutEnd, end: item.end, type: "keep",
        text: (item.text || "").split(removedText || "")[1]?.trim() || "",
      });
    }

    newItems.splice(itemIdx, 1, ...replacements);
    setTimelineItems(newItems);
    setHasUnsavedChanges(true);
    // بند ٥: حذف الكلمات حفظ فوري — يتجاوز debounce الـ600ms حتى لا يقرأ
    // المشغّل segmentData قديمة وتُسمع الكلمة المحذوفة.
    immediateSaveRef.current = true;
    toast.success("✂️ تم حذف الكلمات");
  }, [timelineItems, pushUndo]);

  // ك١: إرجاع نطاق كلمات من مقطع محذوف — عكس removeWordsRange. يقسّم المحذوف
  // إلى [محذوف قبل] [الكلمة المرجّعة keep] [محذوف بعد]، فترجع الكلمة وحدها بدل
  // المقطع كامل.
  const restoreWordsRange = useCallback((itemId, rangeStart, rangeEnd, restoredText) => {
    const itemIdx = timelineItems.findIndex(t => t.id === itemId);
    if (itemIdx < 0) return;
    const item = timelineItems[itemIdx];
    pushUndo(timelineItems);

    const PAD = 0.03;
    const keepStart = Math.max(item.start, rangeStart - PAD);
    const keepEnd = Math.min(item.end, rangeEnd + PAD);
    const newItems = [...timelineItems];
    const replacements = [];
    const ts = Date.now();

    // Part 1: before — stays removed
    if (keepStart - item.start > 0.08) {
      replacements.push({ ...item, id: item.id, end: keepStart, type: "remove" });
    }
    // Part 2: the restored word(s) — keep
    replacements.push({
      ...item, id: `${item.id}-kp-${ts}`, start: keepStart, end: keepEnd,
      type: "keep", text: restoredText || item.text, reason: undefined,
    });
    // Part 3: after — stays removed
    if (item.end - keepEnd > 0.08) {
      replacements.push({ ...item, id: `${item.id}-aft-${ts}`, start: keepEnd, end: item.end, type: "remove" });
    }

    newItems.splice(itemIdx, 1, ...replacements);
    setTimelineItems(newItems);
    setHasUnsavedChanges(true);
    immediateSaveRef.current = true; // بند ٥: نفس قاعدة الحذف — حفظ فوري
    toast.success("↩️ رجّعت الكلمة");
  }, [timelineItems, pushUndo]);

  // --- Split ---
  const handleSplitAtTime = useCallback((splitTime) => {
    const itemIdx = timelineItems.findIndex(t => t.start < splitTime && t.end > splitTime);
    if (itemIdx < 0) { toast.warning("لا يوجد مقطع عند هذا الوقت"); return; }
    pushUndo(timelineItems);
    const item = timelineItems[itemIdx];
    const newItems = [...timelineItems];
    const firstHalf = { ...item, end: splitTime, id: item.id };
    const secondHalf = { ...item, start: splitTime, id: `${item.id}-split-${Date.now()}` };
    newItems.splice(itemIdx, 1, firstHalf, secondHalf);
    setTimelineItems(newItems);
    setHasUnsavedChanges(true);
    toast.success(`✂️ تم تقسيم المقطع عند ${formatTime(splitTime)}`);
  }, [timelineItems, pushUndo]);

  // --- Delete B-Roll ---
  const handleSaveAndRebuildRef = useRef(null);
  const handleDeleteBroll = useCallback(async (motionIndex) => {
    try {
      pushMotionUndo(); // snapshot BEFORE delete so Ctrl+Z brings the clip back
      const res = await fetch("/api/project/update-broll", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex, action: "delete" })
      });
      const j = await res.json();
      if (j.error) { console.error("[delete] ", j.error); toast.error("تعذّر حذف اللقطة. حاول مرة ثانية."); return; }
      toast.success("تم حذف اللقطة");
      const data = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
      setProject(data);
      // User reported "السبت كثير من الاحيان يكون ظاهر ولاكن محذوف" — when you
      // delete a broll/split, the rendered final_output.mp4 still shows the
      // old clip because no fresh render runs. Drop back to the live cut
      // preview, which reads motion_codes.json directly so the deletion is
      // reflected instantly. The user can click "👁️ رندر نهائي" again to
      // re-render whenever they want a fresh export-equivalent preview.
      setPreviewVideoUrl(null);
      // Trigger preview rebuild via ref (handleSaveAndRebuild defined later)
      try { if (handleSaveAndRebuildRef.current) await handleSaveAndRebuildRef.current(); } catch(e) {}
    } catch(e) { console.error("[delete] ", e); toast.error("تعذّر حذف اللقطة. حاول مرة ثانية."); }
  }, [projectId, pushMotionUndo]);

  // Listen for "hf:project-changed" — fired by overlays (motion HTML
  // generation, caption design generation) after they mutate
  // motion_codes.json on disk so the editor picks up the new htmlPath
  // without a full page reload.
  useEffect(() => {
    if (!projectId) return;
    const onChange = async () => {
      try {
        const d = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
        if (d && !d.error) setProject(d);
      } catch (e) { /* ignore */ }
    };
    window.addEventListener("hf:project-changed", onChange);
    return () => window.removeEventListener("hf:project-changed", onChange);
  }, [projectId]);

  // --- Update Segment ---
  const updateSegment = useCallback((itemId, field, value) => {
    setTimelineItems(items => {
      const actualIdx = items.findIndex(item => item.id === itemId);
      if (actualIdx === -1) return items;
      if (!dragUndoPushedRef.current || !dragging) {
        pushUndo(items);
        if (dragging) dragUndoPushedRef.current = true;
      }
      const newItems = [...items];
      if (field === 'type') {
        newItems[actualIdx] = { ...newItems[actualIdx], type: value };
        setHasUnsavedChanges(true);
        return newItems;
      }
      let val = parseFloat(value);
      if (isNaN(val) || val < 0) return items;
      if (val > originalDur) val = originalDur;
      newItems[actualIdx] = { ...newItems[actualIdx], [field]: val };
      if (field === 'start' && newItems[actualIdx].start >= newItems[actualIdx].end) newItems[actualIdx].start = newItems[actualIdx].end - 0.1;
      if (field === 'end' && newItems[actualIdx].end <= newItems[actualIdx].start) newItems[actualIdx].end = newItems[actualIdx].start + 0.1;
      setHasUnsavedChanges(true);
      return newItems;
    });
  }, [dragging, originalDur, pushUndo]);

  // --- Timeline Click ---
  const handleTimelineClick = useCallback((e, forceSeek = false) => {
    if (!timelineRef.current || !videoDuration) return;
    if (e.target.classList.contains("timeline-track") || forceSeek) {
      const rect = timelineRef.current.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const scrollLeft = timelineRef.current.scrollLeft;
      const totalWidth = timelineRef.current.scrollWidth;
      const ratio = (x + scrollLeft) / totalWidth;
      const clickTime = ratio * videoDuration;
      seekTo(clickTime, { isOutputTime: true });
    }
  }, [videoDuration, seekTo]);

  // --- Save & Rebuild Timeline ---
  const saveInProgressRef = useRef(false);
  const rebuildTimerRef = useRef(null);
  // بند ٥: علم "حفظ فوري" — حذف/إرجاع الكلمات يرفعه فيتجاوز debounce الحفظ.
  const immediateSaveRef = useRef(false);
  const [rebuildingPreview, setRebuildingPreview] = useState(false);

  // Helper: build decisions/silences from current timelineItems
  const getTimelinePayload = useCallback(() => {
    const decisions = timelineItems.filter(t => t.type === 'keep' || t.type === 'remove')
      .sort((a,b) => a.start - b.start)
      .map((t) => ({ start: t.start, end: t.end, text: t.text, status: t.type, reason: t.reason }));
    const silences = timelineItems.filter(t => t.type === 'silence')
      .sort((a,b) => a.start - b.start)
      .map((t) => ({ start: t.start, end: t.end, duration: t.end - t.start }));
    return { projectId, decisions, silences };
  }, [timelineItems, projectId]);

  // Save + Rebuild in one call (simpler, no stale closure issues)
  const handleSaveAndRebuild = useCallback(async () => {
    if (saveInProgressRef.current) return;
    saveInProgressRef.current = true;
    setSavingTimeline(true);
    setRebuildingPreview(true);
    // Keep the "جاري تطبيق التعديلات…" indicator on screen for at least
    // 500ms even when the save completes in 20ms, so a fast save still
    // registers visually for the user. Without this floor the spinner
    // appears for one frame and the user thinks nothing happened.
    const startedAt = Date.now();
    try {
      const payload = getTimelinePayload();
      console.log("[AutoSave] Saving + rebuilding...", payload.decisions.filter(d => d.status === 'keep').length, "keeps");
      const res = await fetch("/api/project/update-timeline", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      // أعد حساب الساوند إفكت من مواضع الموشن/البيرول الجديدة بعد القص — عشان
      // تبقى الأصوات (motion-in/out, hit, whoosh) **متزامنة مع الموشن** أينما
      // تحرّك. auto-sfx يحسب من نفس مصدر توقيت الموشن (computeOverlayPlan) على
      // الـ segments المحدّثة، ويحتفظ برفوعات المستخدم اليدوية (auto:false).
      try {
        await fetch("/api/project/auto-sfx", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        });
      } catch {}
      setVideoKey(Date.now());
      setHasUnsavedChanges(false);
      setLastSaved(Date.now());
      // User feedback: "اذا مسحت جزء من الفديو او قصيته بالتايم لاين مايتنفذ
      // بشكل فعلي في المعاينة والفديو المرندر". The cause: the rendered
      // final_output.mp4 was still being shown in the player even after the
      // user changed segments — the segment-skip live preview never got a
      // chance to render. Force the player back to the live preview by
      // clearing previewVideoUrl on every save. The user can re-render via
      // the export panel whenever they want a fresh MP4.
      setPreviewVideoUrl(null);
      const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
      setProject(proj);
      console.log("[AutoSave] Done! New duration:", data.newDuration);
    } catch (err) {
      console.error("[AutoSave] Error:", err.message);
      toast.error("فشل الحفظ: " + err.message);
    }
    // Hold the indicator for the remainder of the 500ms minimum window.
    const elapsed = Date.now() - startedAt;
    if (elapsed < 500) {
      await new Promise(r => setTimeout(r, 500 - elapsed));
    }
    setSavingTimeline(false);
    setRebuildingPreview(false);
    saveInProgressRef.current = false;
  }, [getTimelinePayload, projectId]);

  // For backward compatibility
  const handleSaveTimeline = handleSaveAndRebuild;

  // Wire up the ref so handleDeleteBroll can trigger rebuild
  useEffect(() => {
    handleSaveAndRebuildRef.current = handleSaveAndRebuild;
  }, [handleSaveAndRebuild]);

  // --- Upload helper for AI Chat upload requests ---
  const handleUploadForRequest = useCallback(async (file, time, desc) => {
    try {
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("file", file);
      fd.append("startTime", String(time));
      fd.append("duration", "3");
      const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
      const upData = await upRes.json();
      if (upData.error) {
        toast.error("فشل الرفع: " + upData.error);
        setAiMessages(prev => [...prev, { role: "ai", text: `❌ فشل رفع "${file.name}": ${upData.error}` }]);
        return;
      }
      const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
      setProject(proj);
      try { if (handleSaveAndRebuildRef.current) await handleSaveAndRebuildRef.current(); } catch(e) {}
      toast.success(`تم رفع ${file.name}`);
      setAiMessages(prev => [...prev, {
        role: "ai",
        text: `✅ تم رفع "${file.name}" عند الثانية ${time.toFixed(1)} لجملة "${desc}". أضفتها للميديا والتايملاين وأعدت بناء البريفيو.`,
      }]);
      seekTo(time);
    } catch (e) {
      toast.error("فشل الرفع: " + e.message);
    }
  }, [projectId, seekTo]);

  // --- Highlight segment helper ---
  const highlightSegment = useCallback((segId) => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setHighlightedSegmentId(segId);
    highlightTimerRef.current = setTimeout(() => setHighlightedSegmentId(null), 3000);
  }, []);

  // ف٧ب: جسر «وين؟» — زر في الشات يقفز المؤشر لموضع اللقطة/الموشن المقترح
  // على التايم لاين حتى يعرف المستخدم أين ستُضاف قبل التنفيذ.
  useEffect(() => {
    window.__locateClip = (t) => {
      const sec = Number(t) || 0;
      try { seekTo(sec, { isOutputTime: true }); } catch { try { seekTo(sec); } catch {} }
    };
    return () => { try { delete window.__locateClip; } catch {} };
  }, [seekTo]);

  // --- Execute AI actions from parsed response ---
  // selMotionIndex: فهرس الكليب الذي حدّده المستخدم صراحةً (من التايم لاين). حين
  // يكون معرّفاً نستهدفه مباشرةً في تعديل/استبدال الموشن/البيرول بدل التخمين بأقرب
  // وقت — كان التخمين يصيب موشناً مجاوراً فيعدّل/يحذف الغلط (شكوى المستخدم).
  const executeAIActions = useCallback(async (actions, ctx = {}) => {
    const selMotionIndex = Number.isInteger(ctx.selMotionIndex) ? ctx.selMotionIndex : null;
    let resultParts = [];
    // Dedup actions before executing. The agent loop sometimes calls the
    // same tool twice in a row (Claude wasn't sure the first attempt
    // landed and re-tries on its next turn) — that's how the user ended
    // up with the same b-roll added twice. Collapsing identical
    // (type+segment+keywords) tuples here is cheap and side-effect free.
    const seen = new Set();
    actions = (actions || []).filter((a) => {
      if (!a || typeof a !== "object") return false;
      // Only dedup the side-effecting placement actions; messages/seek/etc.
      // are idempotent and harmless to repeat.
      const key = (() => {
        if (a.type === "add_broll_pexels") return `pex|${a.segmentIndex}|${(a.brollKeywords || a.query || "").trim().toLowerCase()}|${a.brollType || "broll"}`;
        if (a.type === "add_broll") return `bro|${a.segmentIndex}|${(a.description || "").trim().toLowerCase().slice(0,40)}`;
        if (a.type === "add_motion") return `mot|${a.segmentIndex}|${(a.motionType || "").toLowerCase()}|${(a.description || "").trim().toLowerCase().slice(0,40)}`;
        if (a.type === "set_segment_status" || a.type === "set_type") return `seg|${a.segmentId}|${a.value || a.status || ""}`;
        return null;
      })();
      if (key === null) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Snapshot motionCodes ONCE before an AI turn that changes motion/broll, so a
    // single Ctrl+Z reverts everything the AI added/removed/replaced this turn.
    const MOTION_MUTATING = new Set(["add_motion","add_broll_pexels","add_image","add_broll","remove_motion","remove_broll","regenerate_motion","replace_broll","edit_motion_text","shift_overlay"]);
    if (actions.some(a => MOTION_MUTATING.has(a?.type))) pushMotionUndo();
    for (const action of actions) {
      switch (action.type) {
        case "set_type": updateSegment(action.segmentId, "type", action.value); break;
        case "set_time": updateSegment(action.segmentId, action.field, action.value); break;
        case "seek": seekTo(action.time); break;
        case "play": if (videoRef.current?.paused) videoRef.current.play(); break;
        case "pause": if (videoRef.current && !videoRef.current.paused) videoRef.current.pause(); break;
        case "split": handleSplitAtTime(action.time); break;
        case "highlight_segment": highlightSegment(action.segmentId); break;
        case "add_motion":
          // Use the dedicated /add-motion endpoint instead of /regenerate-motion.
          // Reason: regenerate ONLY updates an existing index; it rejects
          // motionIndex == motionCodes.length with "خارج النطاق", so AI
          // requests to ADD a new motion silently failed (user complaint:
          // "تاكد اذا قلتله ضيف موشن معين ينفذ لاني مو جالس ينفذ").
          try {
            const addRes = await fetch("/api/project/add-motion", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                projectId,
                segmentIndex: action.segmentIndex,
                motionType: action.motionType || "list",
                motionDescription: action.description || "موشن",
              }),
            });
            const addData = await addRes.json();
            if (addData.error) {
              resultParts.push("❌ " + addData.error);
              break;
            }
            // Trigger AI HTML generation in the background (overlay's auto-
            // hook also fires it on first preview; calling here makes the
            // first frame ready instantly instead of after a re-render).
            try {
              await fetch("/api/project/generate-motion-html", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ projectId, motionIndex: addData.motionIndex }),
              });
            } catch(e) { /* non-fatal — overlay will retry */ }
            // موشن مضاف عبر الشات لازم ياخذ الوش/هت مثل باقي الموشنات.
            try {
              await fetch("/api/project/auto-sfx", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ projectId }),
              });
            } catch(e) { /* non-fatal */ }
            const d = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
            setProject(d);
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push(`✅ تم إضافة موشن "${action.motionType || "list"}" على المقطع ${action.segmentIndex}`);
          } catch(e) { resultParts.push("❌ فشل إضافة الموشن: " + e.message); }
          break;
        case "add_image":
          // Gallery-first → web fallback. User direction: "اذا طلبت من الشات
          // يضيف صورة معينه من المعرض يقوم هو يبحث ويختار الافضل ويضيفها".
          // We try the user's shelf first; if no clip in it scores above
          // the relevance threshold, we fall back to a fresh web search
          // (Wikipedia + Commons + Pexels Photos with vision verification).
          try {
            const q = action.query;
            if (!q) { resultParts.push("❌ يجب توفير اسم الشخصية / التطبيق"); break; }
            const seg = (project?.segmentData?.segments || [])[action.segmentIndex];
            // فضّل الوقت الصريح من الشات (لحظة اللقطة المقصودة) قبل بداية المقطع —
            // وإلا الصورة تروح لبداية المقطع (الهوك) بالفيديو أحادي الكتلة.
            const time = action.time != null ? action.time : (seg?.start ?? 0);

            // 1) Try the user's gallery first.
            resultParts.push(`📚 جاري فحص المعرض عن "${q}"…`);
            try {
              const shelfRes = await fetch("/api/project/pick-from-shelf", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  projectId,
                  description: action.description || q,
                  topic: project?.videoContext?.topic || "",
                  minRelevance: 0.65,
                }),
              });
              const shelfData = await shelfRes.json();
              if (shelfData.success && shelfData.pick) {
                const hit = shelfData.pick;
                const fd = new FormData();
                fd.append("projectId", projectId);
                fd.append("videoUrl", hit.url);
                fd.append("startTime", String(time));
                fd.append("duration", "2.5");
                if (action.brollType === "split") fd.append("type", "split");
                const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
                const upData = await upRes.json();
                if (!upData.error) {
                  const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
                  setProject(proj);
                  try { await handleSaveAndRebuild(); } catch (e) {}
                  resultParts.push(`✅ من المعرض: "${hit.title || q}" (تطابق ${(hit.relevance*100).toFixed(0)}%) عند ${time.toFixed(1)}ث`);
                  break;
                }
              }
            } catch { /* fall through to web search */ }

            // 2) Web fallback with vision verification.
            resultParts.push(`🔎 ما لقيت بالمعرض — جاري البحث عن "${q}"…`);
            const vr = await fetch("/api/project/pick-verified-broll", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                query: q,
                description: action.description || q,
                topic: project?.videoContext?.topic || "",
                mode: "image",
                minRelevance: 0.6,
              }),
            });
            const vd = await vr.json();
            if (vd.error) {
              resultParts.push(`❌ ${vd.message || vd.error} (مسحت ${vd.candidatesScanned ?? 0} لقطة)`);
              break;
            }
            const hit = vd.pick;
            const fd = new FormData();
            fd.append("projectId", projectId);
            fd.append("videoUrl", hit.url);
            fd.append("startTime", String(time));
            fd.append("duration", "2.5");
            if (action.brollType === "split") fd.append("type", "split");
            const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
            const upData = await upRes.json();
            if (upData.error) { resultParts.push("❌ " + upData.error); break; }
            const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(proj);
            try { await handleSaveAndRebuild(); } catch (e) {}
            resultParts.push(`✅ صورة "${hit.title || q}" (${hit.source}، تطابق ${(hit.relevance*100).toFixed(0)}%) عند ${time.toFixed(1)}ث`);
          } catch (e) { resultParts.push("❌ " + e.message); }
          break;
        case "add_broll_pexels":
          try {
            const query = action.query || action.brollKeywords || action.description;
            if (!query) {
              resultParts.push("❌ يجب توفير كلمات بحث (query)");
              break;
            }
            const seg2 = (project?.segmentData?.segments || [])[action.segmentIndex];
            const time = action.time != null ? action.time : (seg2?.start ?? 0);
            const duration = action.duration || 5;

            // Gallery-first: if the user already curated a clip that fits
            // this concept, use it before searching Pexels.
            resultParts.push(`📚 جاري فحص المعرض عن "${query}"…`);
            try {
              const shelfRes = await fetch("/api/project/pick-from-shelf", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  projectId,
                  description: action.description || query,
                  topic: project?.videoContext?.topic || "",
                  minRelevance: 0.6,
                }),
              });
              const shelfData = await shelfRes.json();
              if (shelfData.success && shelfData.pick) {
                const hit = shelfData.pick;
                const fd = new FormData();
                fd.append("projectId", projectId);
                fd.append("videoUrl", hit.url);
                fd.append("startTime", String(time));
                fd.append("duration", String(duration));
                if (action.brollType === "split") fd.append("type", "split");
                const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
                const upData = await upRes.json();
                if (!upData.error) {
                  const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
                  setProject(proj);
                  try { await handleSaveAndRebuild(); } catch(e) {}
                  seekTo(time);
                  resultParts.push(`✅ من المعرض: "${hit.title || query}" (${(hit.relevance*100).toFixed(0)}%) عند ${time.toFixed(1)}ث`);
                  break;
                }
              }
            } catch { /* fall through to Pexels */ }

            resultParts.push(`🔎 بحث Pexels + تحقق بصري لـ "${query}"…`);

            // Pull 6 candidates, vision-verify each thumbnail, pick the
            // one that actually shows the subject. Drops mismatched stock
            // photos before they hit the timeline. User asked for this:
            // "يتم التشيك عليها بصريا هل هي فعلا معبره عن الموضوع".
            const vr = await fetch("/api/project/pick-verified-broll", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                query,
                description: action.description || query,
                topic: project?.videoContext?.topic || "",
                mode: "video",
                minRelevance: 0.55,
              }),
            });
            const vd = await vr.json();
            if (vd.error) {
              resultParts.push(`❌ ${vd.message || vd.error}`);
              break;
            }
            const hit = vd.pick;

            const fd = new FormData();
            fd.append("projectId", projectId);
            fd.append("videoUrl", hit.url);
            fd.append("startTime", String(time));
            fd.append("duration", String(duration));
            if (action.brollType === "split") fd.append("type", "split");
            const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
            const upData = await upRes.json();
            if (upData.error) {
              resultParts.push("❌ فشل التحميل: " + upData.error);
              break;
            }
            const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(proj);
            try { await handleSaveAndRebuild(); } catch(e) {}

            seekTo(time);
            resultParts.push(vd.lowConfidence
              ? `⚠️ ما لقيت تطابق قوي — أضفت أقرب لقطة متاحة (${(hit.relevance*100).toFixed(0)}%) عند ${time.toFixed(1)}ث. بدّلها بكلمات بحث ثانية لو ما عجبتك.`
              : `✅ بي رول مطابق (${(hit.relevance*100).toFixed(0)}%) من Pexels عند ${time.toFixed(1)}ث`);
          } catch (e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "add_broll":
          try {
            if (!action.description) {
              resultParts.push("❌ يجب توفير وصف اللقطة (description)");
              break;
            }
            const time = action.time || 0;
            const duration = action.duration || 5;
            // توليد بيرول AI = أثقل عملية كردت — خصم قبل الإطلاق.
            const brollCredit = await ensureCredits(CREDIT_COSTS.brollAI);
            if (!brollCredit.ok) { resultParts.push(`❌ رصيد الكردت غير كافٍ لتوليد بيرول AI — يحتاج ${CREDIT_COSTS.brollAI} كردت.`); break; }
            resultParts.push(`⏳ جاري توليد بي رول بالـ AI: "${action.description.substring(0, 60)}..." عند ${time.toFixed(1)}ث`);

            // Trigger AI generation (Runway/Kie)
            const brollRes = await fetch("/api/project/generate-broll", {
              method: "POST",
              headers: {"Content-Type":"application/json"},
              body: JSON.stringify({
                projectId,
                description: action.description,
                time,
                duration,
              })
            });
            const brollData = await brollRes.json();
            refreshCredits();

            if (brollData.error) {
              // AI failed → auto-fallback to Pexels
              resultParts.push(`⚠️ فشل توليد الـ AI: ${brollData.error}`);
              resultParts.push(`🔄 جاري المحاولة من Pexels (مجاني وفوري)...`);

              // Extract simple keywords from description for Pexels search
              const queryWords = action.description.split(/[\s,.]+/).filter(w => w.length > 3 && /^[a-zA-Z]+$/.test(w)).slice(0, 4).join(" ");
              const fallbackQuery = queryWords || action.description.substring(0, 40);

              try {
                const searchRes = await fetch(`/api/project/search-stock?q=${encodeURIComponent(fallbackQuery)}&orientation=portrait`);
                const searchData = await searchRes.json();
                if (searchData.results?.length > 0) {
                  const firstResult = searchData.results[0];
                  const fd = new FormData();
                  fd.append("projectId", projectId);
                  fd.append("videoUrl", firstResult.url);
                  fd.append("startTime", String(time));
                  fd.append("duration", String(duration));
                  const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
                  const upData = await upRes.json();
                  if (!upData.error) {
                    const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
                    setProject(proj);
                    try { await handleSaveAndRebuild(); } catch(e) {}
                    seekTo(time);
                    resultParts.push(`✅ تم! استبدلتها بلقطة من Pexels (تصوير: ${firstResult.photographer || "Pexels"})`);
                    break;
                  }
                }
                resultParts.push(`❌ Pexels أيضاً ما لقى نتائج. {{زر: ضيف بي رول من Pexels}}`);
              } catch (fbErr) {
                resultParts.push(`❌ فشل الفولباك: ${fbErr.message}`);
              }
              break;
            }

            // AI succeeded
            const d = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
            setProject(d);
            try { await handleSaveAndRebuild(); } catch(e) {}
            seekTo(time);
            resultParts.push(`✅ تم توليد البي رول بالـ AI وإضافته للتايملاين`);
          } catch(e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "enhance_audio":
          // تحسين الصوت — مهمة خلفية على الطابور. الخصم يتم بالسيرفر.
          try {
            const er = await fetch("/api/project/enhance-resemble", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId }),
            });
            const ed = await er.json();
            refreshCredits();
            if (ed.error) { resultParts.push("❌ " + ed.error); break; }
            resultParts.push("✨ بدأ تحسين الصوت — بياخذ دقائق. لما يخلص افتح تبويب «الإعدادات» وقارن «قبل/بعد».");
          } catch (e) { resultParts.push("❌ تعذّر بدء تحسين الصوت"); }
          break;
        case "propose_icons":
          try {
            const ir = await fetch("/api/project/icons/propose", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId }),
            });
            const idata = await ir.json();
            refreshCredits();
            if (idata.error) { resultParts.push("❌ " + idata.error); break; }
            const pr = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(pr);
            try { await handleSaveAndRebuild(); } catch (e) {}
            resultParts.push(`✅ أضفت ${idata.icons?.length || 0} أيقونة متحركة`);
          } catch (e) { resultParts.push("❌ تعذّر اقتراح الأيقونات"); }
          break;
        case "set_logo_position":
          if (!logoUrl) { resultParts.push("❌ ما فيه لوقو مرفوع — ارفعه من تبويب «الإعدادات» أولاً"); break; }
          setLogoPosition(action.position);
          resultParts.push(`✅ حرّكت اللوقو (${action.position})`);
          break;
        case "remove_logo":
          setLogoUrl(null);
          resultParts.push("✅ شِلت اللوقو");
          break;
        case "apply_text_cleanup": {
          // تطبيق تنظيف النص: حذف المقاطع الموافَق عليها دفعة واحدة ثم إعادة
          // بناء المعاينة — فينعكس على التايم لاين والرندر معاً.
          const ids = new Set((Array.isArray(action.segmentIds) ? action.segmentIds : []).map(String));
          if (!ids.size) { resultParts.push("❌ ما فيه مقاطع محددة للحذف"); break; }
          // ⚠️ لا نستعمل updateSegment + handleSaveAndRebuild هنا: الأخيرة تقرأ
          // timelineItems من إغلاق الرندر، فالحفظ الفوري بعد setState يرسل
          // الحالة **القديمة** ويضيع التنظيف بصمت. نبني الحمولة من نسخة
          // محسوبة يدوياً ونحفظها مباشرة، ثم نحدّث الواجهة.
          const nextItems = timelineItems.map((t) =>
            ids.has(String(t.id)) && (t.type === "keep" || t.type === "remove")
              ? { ...t, type: "remove" }
              : t
          );
          const n = nextItems.filter((t, i) => t.type === "remove" && timelineItems[i].type === "keep").length;
          if (!n) { resultParts.push("❌ ما لقيت المقاطع المطلوبة (أو محذوفة أصلاً)"); break; }
          try {
            pushUndo(timelineItems);            // Ctrl+Z يرجّع النص كما كان
            const payload = {
              projectId,
              decisions: nextItems.filter((t) => t.type === "keep" || t.type === "remove")
                .sort((a, b) => a.start - b.start)
                .map((t) => ({ start: t.start, end: t.end, text: t.text, status: t.type, reason: t.reason })),
              silences: nextItems.filter((t) => t.type === "silence")
                .sort((a, b) => a.start - b.start)
                .map((t) => ({ start: t.start, end: t.end, duration: t.end - t.start })),
            };
            const tr = await fetch("/api/project/update-timeline", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
            const td = await tr.json();
            if (td.error) throw new Error(td.error);
            setTimelineItems(nextItems);
            const pj = await fetch(`/api/project?id=${projectId}`).then((r) => r.json());
            setProject(pj);
            setPreviewVideoUrl(null);
            setVideoKey(Date.now());
            resultParts.push(`✅ نظّفت النص — حذفت ${n} مقطعاً. التغيير ظاهر بالتايم لاين والتصدير.`);
          } catch (e) { resultParts.push("❌ تعذّر حفظ التنظيف: " + e.message); }
          break;
        }
        case "remove_gaps":
          // م١: احذف السكتات بين الجمل (≤0.2s) ثم أعد بناء المعاينة.
          try {
            const gr = await fetch("/api/project/remove-gaps", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId }),
            });
            const gd = await gr.json();
            if (!gr.ok) throw new Error(gd?.error || "فشل حذف الفراغات");
            const dd = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(dd);
            try { await handleSaveAndRebuild(); } catch (e) {}
            resultParts.push(`✅ شِلت الفراغات الطويلة وقرّبت الجمل (${gd.gapsRemoved || 0} سكتة)`);
          } catch (e) { resultParts.push("❌ فشل حذف الفراغات: " + e.message); }
          break;
        case "shift_overlay":
          // تحريك عنصر بصري (موشن/بيرول/سبلت) لوقت جديد — بدون حذف/إعادة توليد.
          try {
            const idx = Number(action.motionIndex);
            const codes = project?.motionCodes || [];
            if (!Number.isInteger(idx) || idx < 0 || idx >= codes.length) {
              resultParts.push("❌ ما لقيت العنصر المطلوب تحريكه");
              break;
            }
            const newStart = Math.max(0, Number(action.newStartTime) || 0);
            const shiftRes = await fetch("/api/project/update-broll", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, motionIndex: idx, customStartTime: newStart }),
            });
            const shiftData = await shiftRes.json();
            if (shiftData.error) { resultParts.push("❌ " + shiftData.error); break; }
            const d = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(d);
            try { await handleSaveAndRebuild(); } catch (e) {}
            resultParts.push(`✅ حرّكت العنصر إلى الثانية ${newStart.toFixed(1)}`);
          } catch (e) { resultParts.push("❌ فشل التحريك: " + e.message); }
          break;
        case "add_sfx":
          try {
            const sfxRes = await fetch("/api/project/upload-audio", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, action: "add-library", kind: action.kind, startTime: action.time, volume: action.volume }),
            });
            const sfxData = await sfxRes.json();
            if (sfxData.error) { resultParts.push("❌ " + sfxData.error); break; }
            setProject(prev => ({ ...prev, audioTracks: sfxData.tracks }));
            resultParts.push(`✅ أضفت مؤثراً صوتياً عند الثانية ${(Number(action.time) || 0).toFixed(1)}`);
          } catch (e) { resultParts.push("❌ فشل إضافة المؤثر: " + e.message); }
          break;
        case "remove_sfx":
          try {
            const delRes = await fetch("/api/project/upload-audio", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, action: "delete", trackId: action.trackId }),
            });
            const delData = await delRes.json();
            if (delData.error) { resultParts.push("❌ " + delData.error); break; }
            setProject(prev => ({ ...prev, audioTracks: delData.tracks }));
            resultParts.push("✅ حذفت المؤثر الصوتي");
          } catch (e) { resultParts.push("❌ فشل حذف المؤثر: " + e.message); }
          break;
        case "remove_motion":
          try {
            // If specific index given, delete it. Otherwise delete ALL motion (not broll)
            if (action.index !== undefined && action.index !== null) {
              await fetch("/api/project/update-broll", {
                method: "POST",
                headers: {"Content-Type":"application/json"},
                body: JSON.stringify({ projectId, motionIndex: action.index, action: "delete" })
              });
            } else {
              // Remove ALL motion items (keep broll)
              const filtered = (project?.motionCodes || []).filter(m => m.type !== "motion");
              await fetch("/api/project/update-broll", {
                method: "POST",
                headers: {"Content-Type":"application/json"},
                body: JSON.stringify({ projectId, motionCodes: filtered })
              });
            }
            const d = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
            setProject(d);
            // Trigger preview rebuild so the rendered video reflects the change
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push("✅ تم حذف الموشن وإعادة بناء الفيديو");
          } catch(e) { resultParts.push("❌ فشل الحذف: " + e.message); }
          break;
        case "remove_broll":
          try {
            if (action.index !== undefined && action.index !== null) {
              await fetch("/api/project/update-broll", {
                method: "POST",
                headers: {"Content-Type":"application/json"},
                body: JSON.stringify({ projectId, motionIndex: action.index, action: "delete" })
              });
            } else {
              const filtered = (project?.motionCodes || []).filter(m => m.type !== "broll");
              await fetch("/api/project/update-broll", {
                method: "POST",
                headers: {"Content-Type":"application/json"},
                body: JSON.stringify({ projectId, motionCodes: filtered })
              });
            }
            const d = await fetch(`/api/project?id=${projectId}`).then(r=>r.json());
            setProject(d);
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push("✅ تم حذف البي رول");
          } catch(e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "regenerate_motion":
          setRegenerating(true);
          try {
            // بند ٢: مع time نعيد توليد الموشن المحدّد فقط (endpoint regenerate-motion
            // الجاهز)؛ بدون time نبقي السلوك القديم (إعادة توليد كل الموشن، step 5).
            if (action.time != null) {
              const codes = project?.motionCodes || [];
              const segs = project?.segmentData?.segments || [];
              const t = Number(action.time) || 0;
              let bestIdx = -1, bestDist = Infinity;
              codes.forEach((m, i) => {
                if (m.type !== "motion") return;
                const seg = segs[m.segmentIndex];
                const s = m.customStartTime != null ? m.customStartTime : (m.originalStartTime ?? seg?.start ?? 0);
                const d = Math.abs(s - t);
                if (d < bestDist) { bestDist = d; bestIdx = i; }
              });
              if (bestIdx < 0) { resultParts.push("❌ ما لقيت موشن عند هذا الوقت"); setRegenerating(false); break; }
              const motionCredit = await ensureCredits(CREDIT_COSTS.motionAI);
              if (!motionCredit.ok) { resultParts.push(`❌ رصيد الكردت غير كافٍ — يحتاج ${CREDIT_COSTS.motionAI} كردت.`); setRegenerating(false); break; }
              const r = await fetch("/api/project/regenerate-motion", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ projectId, motionIndex: bestIdx, newDescription: action.newDescription }),
              });
              const rd = await r.json();
              refreshCredits();
              if (rd.error) { resultParts.push("❌ فشل إعادة التوليد: " + rd.error); setRegenerating(false); break; }
              resultParts.push("✅ أعدت توليد الموشن");
            } else {
              await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 5}) });
            }
            const d = await fetch(`/api/project?id=${projectId}`).then(r=>r.json()); setProject(d); setRegenerating(false);
            window.dispatchEvent(new CustomEvent("hf:project-changed"));
          } catch(e) { setRegenerating(false); resultParts.push("❌ فشل إعادة التوليد: " + e.message); }
          break;
        case "replace_broll": {
          // ف١٦: استبدال بي رول محدّد بلقطة جديدة من Pexels (نفس المكان).
          try {
            const codes = project?.motionCodes || [];
            const segs = project?.segmentData?.segments || [];
            const t = Number(action.time) || 0;
            // الكليب المحدّد صراحةً يفوز — يستهدف بالضبط ما ضغط عليه المستخدم.
            let bestIdx = -1, bestDist = Infinity;
            if (selMotionIndex != null && (codes[selMotionIndex]?.type === "broll" || codes[selMotionIndex]?.type === "split")) {
              bestIdx = selMotionIndex;
            } else {
              // وإلا أوجد فهرس البي رول/السبلت الأقرب للوقت المطلوب (split يُطابَق أيضاً).
              codes.forEach((m, i) => {
                if (m.type !== "broll" && m.type !== "split") return;
                const seg = segs[m.segmentIndex];
                const s = m.customStartTime != null ? m.customStartTime : (m.originalStartTime ?? seg?.start ?? 0);
                const d = Math.abs(s - t);
                if (d < bestDist) { bestDist = d; bestIdx = i; }
              });
            }
            if (bestIdx < 0) { resultParts.push("❌ ما لقيت بي رول عند هذا الوقت"); break; }
            const pexelsCredit = await ensureCredits(CREDIT_COSTS.brollPexels);
            if (!pexelsCredit.ok) { resultParts.push(`❌ رصيد الكردت غير كافٍ — يحتاج ${CREDIT_COSTS.brollPexels} كردت.`); break; }
            const r = await fetch("/api/project/replace-broll", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, motionIndex: bestIdx, newKeywords: action.keywords || "relevant scene" }),
            });
            const rd = await r.json();
            refreshCredits();
            if (rd.error) { resultParts.push("❌ فشل الاستبدال: " + rd.error); break; }
            const proj = await fetch(`/api/project?id=${projectId}`).then(x => x.json()); setProject(proj);
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push("✅ تم استبدال البي رول بلقطة جديدة");
          } catch(e) { resultParts.push("❌ فشل الاستبدال: " + e.message); }
          break;
        }
        case "edit_motion_text": {
          // ن٣: تعديل الكلمات المكتوبة داخل موشن قالب (من الشات). نحلّ أقرب موشن
          // للوقت المحدّد ثم نعدّل نصه ونعيد بناءه.
          try {
            const codes = project?.motionCodes || [];
            const segs = project?.segmentData?.segments || [];
            const t = Number(action.time) || 0;
            // الموشن المحدّد صراحةً يفوز على التخمين بأقرب وقت.
            let bestIdx = -1, bestDist = Infinity;
            if (selMotionIndex != null && codes[selMotionIndex]?.type === "motion") {
              bestIdx = selMotionIndex;
            } else {
              codes.forEach((m, i) => {
                if (m.type !== "motion") return;
                const seg = segs[m.segmentIndex];
                const s = m.customStartTime != null ? m.customStartTime : (m.originalStartTime ?? seg?.start ?? 0);
                const d = Math.abs(s - t);
                if (d < bestDist) { bestDist = d; bestIdx = i; }
              });
            }
            if (bestIdx < 0) { resultParts.push("❌ ما لقيت موشن عند هذا الوقت"); break; }
            const r = await fetch("/api/project/edit-motion-text", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, motionIndex: bestIdx, find: action.find, replace: action.replace, newText: action.newText }),
            });
            let rd = await r.json();
            // الموشن المولّد بالـ AI ليس قالباً → edit-motion-text يرفضه؛ نعيد المحاولة
            // على مسار الموشن الـ AI (يحدّث props ويعيد توليد motion_N.html).
            if (rd.error && (action.newText || action.replace)) {
              const r2 = await fetch("/api/project/edit-motion", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ projectId, motionIndex: bestIdx, newText: action.newText || action.replace }),
              });
              const rd2 = await r2.json();
              if (!rd2.error) rd = { wordsText: action.newText || action.replace };
              else { resultParts.push("⚠️ " + (rd2.error || rd.error)); break; }
            } else if (rd.error) { resultParts.push("⚠️ " + rd.error); break; }
            const proj = await fetch(`/api/project?id=${projectId}`).then(x => x.json()); setProject(proj);
            window.dispatchEvent(new CustomEvent("hf:project-changed"));
            resultParts.push(`✅ عدّلت نص الموشن إلى: «${rd.wordsText || action.newText || ""}»`);
          } catch(e) { resultParts.push("❌ فشل تعديل نص الموشن: " + e.message); }
          break;
        }
        case "edit_motion_image": {
          // ن١: تبديل صورة الموشن المحدّد فقط (جراحي) — بحث ذكي (ترجمة+اختيار بصري)
          // ثم edit-motion-text مع imageUrl (يحفظ النص/القالب). fallback لموشن الـ AI.
          try {
            const codes = project?.motionCodes || [];
            const segs = project?.segmentData?.segments || [];
            const t = Number(action.time) || 0;
            let bestIdx = -1, bestDist = Infinity;
            if (selMotionIndex != null && codes[selMotionIndex]?.type === "motion") {
              bestIdx = selMotionIndex;
            } else {
              codes.forEach((m, i) => {
                if (m.type !== "motion") return;
                const seg = segs[m.segmentIndex];
                const s = m.customStartTime != null ? m.customStartTime : (m.originalStartTime ?? seg?.start ?? 0);
                const d = Math.abs(s - t);
                if (d < bestDist) { bestDist = d; bestIdx = i; }
              });
            }
            if (bestIdx < 0) { resultParts.push("❌ ما لقيت موشن عند هذا الوقت"); break; }
            const q = (action.query || "").trim();
            if (!q) { resultParts.push("❌ ما فهمت أي صورة تبي — وضّح الطلب"); break; }
            // بحث ذكي عن أنسب صورة.
            const si = await fetch("/api/project/smart-image", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, query: q }),
            }).then(x => x.json()).catch(() => ({}));
            if (!si.imageUrl) { resultParts.push("❌ ما لقيت صورة مناسبة للطلب"); break; }
            // تبديل جراحي: قالب فيه صورة → edit-motion-text؛ موشن AI → edit-motion.
            const r = await fetch("/api/project/edit-motion-text", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, motionIndex: bestIdx, imageUrl: si.imageUrl }),
            });
            let rd = await r.json();
            if (rd.error) {
              const r2 = await fetch("/api/project/edit-motion", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ projectId, motionIndex: bestIdx, imageUrl: si.imageUrl }),
              });
              const rd2 = await r2.json();
              if (rd2.error) { resultParts.push("⚠️ " + (rd2.error || rd.error)); break; }
            }
            const proj = await fetch(`/api/project?id=${projectId}`).then(x => x.json()); setProject(proj);
            window.dispatchEvent(new CustomEvent("hf:project-changed"));
            resultParts.push(`✅ بدّلت صورة الموشن (بحث: «${si.query || q}»)`);
          } catch(e) { resultParts.push("❌ فشل تبديل صورة الموشن: " + e.message); }
          break;
        }
        case "enable_hook":
          // بند ٤/٦: تفعيل الهوك على مشروع سبلت من الشات — نفس مسار زر اللوحة.
          try {
            const r = await fetch("/api/project/update-headline", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId, enableHook: true }),
            });
            const rd = await r.json();
            if (rd.error) { resultParts.push("❌ فشل تفعيل الهوك: " + rd.error); break; }
            const proj = await fetch(`/api/project?id=${projectId}`).then(x => x.json()); setProject(proj);
            seekTo(0, { isOutputTime: true });
            resultParts.push("✅ أضفت الهوك — يظهر الآن بالمعاينة والرندر");
          } catch(e) { resultParts.push("❌ فشل تفعيل الهوك: " + e.message); }
          break;
        case "set_caption_style":
          if (["netflix", "creator", "wordbyword"].includes(action.value)) setCaptionStyle(action.value);
          break;
        case "set_caption_color":
          setProject(prev => ({ ...prev, captionColor: action.value }));
          break;
        case "set_caption_size":
          setProject(prev => ({ ...prev, captionSize: action.value }));
          break;
        case "add_transition":
          try {
            const newTransitions = [...(project?.transitions || []), { time: action.time, type: action.transitionType || "fade" }];
            await fetch("/api/project/transitions", {
              method: "POST",
              headers: {"Content-Type":"application/json"},
              body: JSON.stringify({ projectId, transitions: newTransitions })
            });
            setProject(prev => ({ ...prev, transitions: newTransitions }));
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push(`✅ تم إضافة ترانزيشن ${action.transitionType || "fade"} عند ${action.time?.toFixed(1)}ث`);
          } catch(e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "add_key_point":
          try {
            if (!action.text || action.time == null) {
              resultParts.push("❌ يجب توفير text و time");
              break;
            }
            // Check for overlap with existing motion/broll
            const existingMC = project?.motionCodes || [];
            const segs = project?.segmentData?.segments || [];
            const kpStart = parseFloat(action.time);
            const kpDur = parseFloat(action.duration || 4);
            const kpEnd = kpStart + kpDur;
            const overlap = existingMC.find(m => {
              const seg = segs[m.segmentIndex];
              const mStart = m.customStartTime != null ? m.customStartTime : (seg?.start || 0);
              const mEnd = mStart + (m.customDuration || 5);
              return mStart < kpEnd && mEnd > kpStart;
            });
            if (overlap) {
              resultParts.push(`⚠️ النقطة تتداخل مع ${overlap.type === "broll" ? "بي رول" : "موشن"} موجود — هذا التأثير لازم يكون فريد. حاول وقت آخر.`);
              break;
            }
            const res = await fetch("/api/project/key-point", {
              method: "POST",
              headers: {"Content-Type":"application/json"},
              body: JSON.stringify({ projectId, time: kpStart, text: action.text, duration: kpDur })
            });
            const data = await res.json();
            if (data.error) { resultParts.push("❌ " + data.error); break; }
            setProject(prev => ({ ...prev, keyPoint: data.keyPoint }));
            try { await handleSaveAndRebuild(); } catch(e) {}
            seekTo(kpStart);
            resultParts.push(`✅ تم إضافة النقطة المهمة "${data.keyPoint.text}" عند ${kpStart.toFixed(1)}ث`);
          } catch (e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "remove_key_point":
          try {
            await fetch(`/api/project/key-point?id=${projectId}`, { method: "DELETE" });
            setProject(prev => ({ ...prev, keyPoint: null }));
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push("✅ تم حذف النقطة المهمة");
          } catch (e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "request_user_upload":
          // The AI is asking the user to upload a file for a specific time
          // The actual upload button is rendered inline using {{رفع: time=X,desc=...}} syntax
          // This action just acknowledges in the result message
          resultParts.push(`📤 طلب رفع لقطة عند ${(action.time || 0).toFixed(1)}ث: "${action.description || "لقطة"}"`);
          break;
        case "suggest_transitions":
          try {
            const cutPoints = timelineItems
              .filter(s => s.type === "keep")
              .map(s => s.end)
              .filter((t, i, arr) => i < arr.length - 1);
            const suggestedTransitions = cutPoints.map(t => ({ time: t, type: "fade" }));
            await fetch("/api/project/transitions", {
              method: "POST",
              headers: {"Content-Type":"application/json"},
              body: JSON.stringify({ projectId, transitions: suggestedTransitions })
            });
            setProject(prev => ({ ...prev, transitions: suggestedTransitions }));
            try { await handleSaveAndRebuild(); } catch(e) {}
            resultParts.push(`✅ تم اقتراح ${suggestedTransitions.length} ترانزيشن عند نقاط القص`);
          } catch(e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "set_headline":
          try {
            await fetch("/api/project/update-headline", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ projectId, headline: action.text }) });
            setProject(prev => ({ ...prev, headlines: [action.text, ...(prev.headlines || []).slice(1)] }));
          } catch(e) { toast.error(e.message); }
          break;
        case "set_headline_style":
          if (["dark", "white", "yellow"].includes(action.value)) setHeadlineStyle(action.value);
          break;
        case "undo": handleUndo(); break;
        case "redo": handleRedo(); break;
        case "fix_orientation":
          try {
            await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 0}) });
            const projFix = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(projFix);
            resultParts.push(`✅ تم! الأبعاد: ${projFix.videoInfo?.width}×${projFix.videoInfo?.height} (${projFix.videoInfo?.orientation})`);
          } catch(e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "rerender":
          try {
            setRendering(true);
            await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 7, captionStyle, captionTick, captionYPosition, captionScale, captionBlend, hlText, hlBg, hookStyle, headlineYPosition, headlineStyle, fontId, logoUrl, logoPosition, colorSettings, effectsSettings, backgroundOverlay}) });
            resultParts.push("⏳ بدأ التصدير — تابع النسبة بالأعلى");
          } catch(e) { resultParts.push("❌ فشل: " + e.message); }
          break;
        case "recut":
          try {
            await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 2}) });
            await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 3}) });
            await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 4}) });
            const proj = await fetch(`/api/project?id=${projectId}`).then(r => r.json());
            setProject(proj);
            const items = [];
            if (proj.decisions) {
              proj.decisions.forEach((d, id) => {
                items.push({ id: `decision-${id}`, idx: id, rawIndex: id, start: d.start, end: d.end, text: d.text, type: d.status, reason: d.reason, originalType: d.status });
              });
            }
            if (proj.silences) {
              proj.silences.forEach((s, id) => {
                items.push({ id: `silence-${id}`, idx: -1, start: s.start, end: s.end, text: "سكتة", type: "silence" });
              });
            }
            items.sort((a, b) => a.start - b.start);
            setTimelineItems(items);
            setVideoKey(Date.now());
            resultParts.push("✅ تم إعادة قص الفيديو! راجع النتيجة بالتايملاين");
          } catch(e) {
            resultParts.push("❌ فشل إعادة القص: " + e.message);
          }
          break;
        case "export":
          setRendering(true);
          try {
            await fetch("/api/process", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({projectId, step: 7, captionStyle, captionTick, captionYPosition, captionScale, captionBlend, hlText, hlBg, hookStyle, headlineYPosition, headlineStyle, fontId, logoUrl, logoPosition, colorSettings, effectsSettings, backgroundOverlay}) });
            resultParts.push("⏳ بدأ التصدير");
          } catch(e) { resultParts.push("❌ " + e.message); }
          break;
        case "set_font":
          // ف١٧: كان مفقوداً — الأداة موجودة بدون handler (تنفيذ صامت فاشل).
          if (action.fontId) { setFontId(action.fontId); resultParts.push("✅ تم تغيير الخط"); }
          break;
        case "message": resultParts.push(action.text); break;
        default:
          // ف١٧: أي أكشن غير مدعوم — لا تتجاهله بصمت (وإلا الشات يقول "تم"
          // بدون ما ينفّذ). نبلّغ صراحةً إنه ما اتنفّذ.
          if (action.type && action.type !== "noop") {
            console.warn("[AI] unsupported action:", action.type, action);
            resultParts.push(`⚠️ ما قدرت أنفّذ "${action.type}" (غير مدعوم بعد).`);
          }
          break;
      }
    }
    return resultParts;
  }, [projectId, timelineItems, project, updateSegment, seekTo, handleSplitAtTime, setCaptionStyle, setHeadlineStyle, setFontId, handleUndo, handleRedo, highlightSegment, captionStyle, hookStyle, headlineYPosition, headlineStyle, logoUrl, logoPosition, handleSaveAndRebuild, pushMotionUndo]);

  // --- AI Command (Streaming) ---
  // Cancel support: lets the user abort the current AI turn mid-stream
  // (user ask — being able to take back a message before it fully executes).
  const aiAbortRef = useRef(null);
  const cancelAICommand = useCallback(() => {
    if (aiAbortRef.current) {
      try { aiAbortRef.current.abort(); } catch {}
    }
    setAiProcessing(false);
    setStreamingText("");
    setAiMessages(prev => [...prev, { role: "ai", text: "🛑 ألغيت العملية." }]);
  }, []);

  const executeAICommand = useCallback(async (cmd) => {
    if (!cmd.trim() || aiProcessing) return;
    // Fresh AbortController per turn — so cancel only kills THIS request.
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiProcessing(true);
    // طلب المستخدم: لو فيه لقطة معلّمة، نرفق صورتها المصغّرة مع رسالة المستخدم
    // (عشان يعرف إن الرسالة طلبت تعديل هذي اللقطة) ثم نخفي الكارت الكبير فوق
    // الإدخال — بدل ما يضل ثابت. snapshot هنا لأن منطق الرفع/الاستبدال تحت
    // لا يزال يقرأ window.__chatSelectedClip بشكل متزامن.
    const _selClip = (typeof window !== "undefined") ? window.__chatSelectedClip : null;
    const _clipThumb = _selClip?.previewUrl
      ? { url: _selClip.previewUrl, kind: _selClip.previewKind || "image" }
      : null;
    setAiMessages(prev => [...prev, { role: "user", text: cmd, clipThumb: _clipThumb }]);
    if (_selClip) { try { window.dispatchEvent(new CustomEvent("chat:clear-clip")); } catch {} }
    setAiCommand("");
    setStreamingText("");

    // ف١٨: احفظ أي تعديل يدوي معلّق على التايم لاين قبل تنفيذ أمر الشات —
    // أوامر مثل remove_gaps تقرأ من القرص (segments_decision.json)، فلو التعديل
    // اليدوي ما انحفظ بعد (debounce) الأمر يشتغل على بيانات قديمة.
    if (hasUnsavedChanges) { try { await handleSaveAndRebuild(); } catch {} }

    // Handle pending file drops — upload them first, then include info in command
    let enhancedCmd = cmd;
    // Prepend selected-clip context (if any) so the AI sees which clip the
    // user is talking about. Structured tag the backend prompt can parse.
    // نستخدم الـ snapshot المحلي (_selClip) بدل window.__chatSelectedClip لأن
    // الكارت يُمسح فوق بشكل غير متزامن — فالقراءة من window قد ترجع null بعد أول
    // await. الكليب يبقى مرجعاً ضمن هذه الرسالة عبر الـ snapshot.
    if (_selClip) {
      const c = _selClip;
      const startS = typeof c.start === "number" ? c.start.toFixed(2) : "?";
      const endS = typeof c.end === "number" ? c.end.toFixed(2) : startS;
      const miTag = Number.isInteger(c.motionIndex) ? ` motionIndex=${c.motionIndex}` : "";
      enhancedCmd = `[المقطع المحدّد: kind=${c.kind || "segment"}${miTag} time=${startS}–${endS}s text="${(c.text || "").slice(0, 200)}"]\n${enhancedCmd}`;
    }
    // الفهرس المحدّد يُمرَّر للمنفّذ ليستهدف الكليب الصحيح بدل التخمين بأقرب وقت.
    const _selMotionIndex = (_selClip && Number.isInteger(_selClip.motionIndex)) ? _selClip.motionIndex : null;
    if (typeof window !== "undefined" && window.__chatPendingFiles?.length > 0) {
      // ك٢: لو فيه كليب محدّد (بي رول/سبلت)، الملف المرفوع يستبدله بدل ما يُضاف
      // جديد — استعمل فهرسه ووقته. وإلا أضِف جديد عند المؤشر.
      const sel = _selClip;
      let replaceIdx = null, replaceStart = null, replaceType = null;
      if (sel && (sel.kind === "broll" || sel.kind === "split")) {
        const codes = project?.motionCodes || [];
        const segs = project?.segmentData?.segments || [];
        let best = -1, bestD = Infinity;
        codes.forEach((m, i) => {
          if (m.type !== "broll" && m.type !== "split") return;
          const seg = segs[m.segmentIndex];
          const s = m.customStartTime != null ? m.customStartTime : (m.originalStartTime ?? seg?.start ?? 0);
          const d = Math.abs(s - (sel.start ?? 0));
          if (d < bestD) { bestD = d; best = i; replaceStart = sel.start ?? s; replaceType = m.type; }
        });
        if (best >= 0) replaceIdx = best;
      }
      let first = true;
      for (const file of window.__chatPendingFiles) {
        try {
          const fd = new FormData();
          fd.append("projectId", projectId);
          // أول ملف يستبدل المحدّد (إن وُجد)؛ الباقي يُضاف جديد.
          const useReplace = first && replaceIdx != null;
          fd.append("motionIndex", useReplace ? replaceIdx : (project?.motionCodes?.length || 0));
          fd.append("file", file);
          fd.append("startTime", useReplace ? (replaceStart || 0) : (currentTime || 0));
          fd.append("duration", 2);
          if (useReplace && replaceType) fd.append("type", replaceType);
          const upRes = await fetch("/api/project/upload-broll", { method: "POST", body: fd });
          const upData = await upRes.json();
          if (upData.success) {
            enhancedCmd += useReplace
              ? `\n[تم استبدال اللقطة المحدّدة بالملف المرفوع "${file.name}"]`
              : `\n[تم رفع الملف "${file.name}" كبي رول عند الثانية ${currentTime?.toFixed(1) || 0}]`;
          } else {
            enhancedCmd += `\n[فشل رفع "${file.name}": ${upData.error}]`;
          }
          first = false;
        } catch(e) {
          enhancedCmd += `\n[فشل رفع "${file.name}": ${e.message}]`;
        }
      }
      window.__chatPendingFiles = [];
      // Refresh project after upload
      try { const proj = await fetch(`/api/project?id=${projectId}`).then(r=>r.json()); setProject(proj); } catch {}
    }
    const finalCmd = enhancedCmd;

    try {
      // Use Anthropic-direct agent (real tool-use) by default; fall back to OpenRouter on error
      let res = await fetch("/api/project/ai-agent", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, command: finalCmd, segments: timelineItems, chatHistory: aiMessages }),
        signal: controller.signal,
      });
      // 503 = المزوّد نفسه غير متاح (رصيد/حد طلبات) → السقوط لمزوّد ثانٍ
      // بلا فائدة، وكان يحوّل خطأً مفهوماً إلى رسالة أسوأ. نمرّرها كما هي.
      if (!res.ok && res.status === 500) {
        // Agent failed (e.g. ANTHROPIC_API_KEY missing) → try OpenRouter fallback
        console.warn("[AI] Agent endpoint failed, falling back to ai-command");
        res = await fetch("/api/project/ai-command", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, command: finalCmd, segments: timelineItems, chatHistory: aiMessages }),
          signal: controller.signal,
        });
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: "خطأ غير معروف" }));
        setAiMessages(prev => [...prev, { role: "ai", text: "❌ " + (errData.error || "خطأ") }]);
        setAiProcessing(false);
        return;
      }

      // Check if streaming (SSE) or JSON fallback
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("text/event-stream")) {
        // --- STREAMING MODE ---
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let fullText = "";
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n");
          buffer = lines.pop();

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith("data: ")) continue;
            const data = trimmed.slice(6);
            if (data === "[DONE]") continue;
            try {
              const parsed = JSON.parse(data);
              if (parsed.token) {
                fullText += parsed.token;
                setStreamingText(fullText);
              }
              if (parsed.error) {
                fullText += "\n❌ " + parsed.error;
                setStreamingText(fullText);
              }
            } catch (e) {}
          }
        }

        // Stream done — parse actions from full text
        setStreamingText("");
        let actions = [];
        let textBeforeJson = fullText;
        try {
          const match = fullText.match(/\[[\s\S]*\]$/);
          if (match) {
            actions = JSON.parse(match[0]);
            textBeforeJson = fullText.substring(0, match.index).trim();
          }
        } catch (e) {
          // JSON parse failed, treat as pure text
        }

        // Execute actions
        const executedActions = actions.filter(a => a.type !== "message");
        const resultParts = await executeAIActions(actions, { selMotionIndex: _selMotionIndex });

        // Build final message
        const allParts = [];
        // textBeforeJson = كلام الـ AI قبل تنفيذ الأكشن (غالباً متفائل: "ضفت
        // لقطة..."). لو نُفّذت أكشنات وكلها فشلت (❌ بلا أي ✅) لا نعرض هذا
        // الوعد — يكون نجاحاً كاذباً. نكتفي بنتيجة التنفيذ الصادقة (resultParts).
        const hasSuccess = resultParts.some(p => p.includes("✅"));
        const hasFailure = resultParts.some(p => p.includes("❌"));
        const actionsFailed = executedActions.length > 0 && hasFailure && !hasSuccess;
        if (textBeforeJson && !actionsFailed) allParts.push(textBeforeJson);
        allParts.push(...resultParts);
        const finalText = allParts.join("\n") || (executedActions.length > 0 ? `✅ تم تنفيذ ${executedActions.length} أكشن` : fullText);

        setAiMessages(prev => [...prev, { role: "ai", text: finalText, actions: executedActions }]);
      } else {
        // --- FALLBACK (non-streaming) ---
        const data = await res.json();
        if (data.error) {
          setAiMessages(prev => [...prev, { role: "ai", text: "❌ " + data.error }]);
        } else {
          const actions = data.actions || [];
          const resultParts = await executeAIActions(actions, { selMotionIndex: _selMotionIndex });
          const executedActions = actions.filter(a => a.type !== "message");
          // Detect an empty or unhelpful response (the agent should never
          // ship a "couldn't analyze" wall of text per its prompt). If we
          // somehow get nothing executable AND no result text, stay silent
          // — don't push a fake "✅ تم تنفيذ 0 أكشن" that confuses the user.
          if (resultParts.length === 0 && executedActions.length === 0) {
            // No-op: the auto-analyze on first project open would otherwise
            // post a misleading checkmark. Skip the bubble entirely.
          } else {
            const finalText = resultParts.join("\n") || `✅ تم تنفيذ ${executedActions.length} أكشن`;
            setAiMessages(prev => [...prev, { role: "ai", text: finalText, actions: executedActions }]);
          }
        }
      }
    } catch (err) {
      setStreamingText("");
      // AbortError → user clicked cancel, already surfaced by cancelAICommand.
      if (err?.name !== "AbortError") {
        setAiMessages(prev => [...prev, { role: "ai", text: "❌ خطأ: " + err.message }]);
      }
    }
    aiAbortRef.current = null;
    setAiProcessing(false);
  }, [aiProcessing, projectId, timelineItems, aiMessages, executeAIActions, currentTime, project?.motionCodes?.length]);

  // ==================== Effects ====================

  // Initial fetch
  useEffect(() => {
    async function fetchProject() {
      try {
        const res = await fetch(`/api/project?id=${projectId}`);
        if (res.ok) {
          const data = await res.json();
          setProject(data);
          const items = [];
          if (data.decisions) {
            data.decisions.forEach((d, id) => {
              items.push({ id: `decision-${id}`, idx: id, rawIndex: id, start: d.start, end: d.end, text: d.text, type: d.status, reason: d.reason, originalType: d.status });
            });
          }
          if (data.silences) {
            data.silences.forEach((s, id) => {
              items.push({ id: `silence-${id}`, idx: -1, start: s.start, end: s.end, text: "سكتة", type: "silence" });
            });
          }
          items.sort((a, b) => a.start - b.start);
          setTimelineItems(items);
          if (data.motionCodes) {
            const pending = data.motionCodes.map((m, idx) => m.type === "broll" && !m.filename && m.needsGeneration ? idx : -1).filter(i => i >= 0);
            if (pending.length > 0) {
              setGeneratingBroll(new Set(pending));
              pending.forEach(idx => {
                fetch("/api/project/generate-broll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, motionIndex: idx }) })
                  .then(r => r.json()).then(d => {
                    setGeneratingBroll(prev => { const next = new Set(prev); next.delete(idx); return next; });
                    if (d.success) fetch(`/api/project?id=${projectId}`).then(r => r.json()).then(setProject);
                  }).catch(() => { setGeneratingBroll(prev => { const next = new Set(prev); next.delete(idx); return next; }); });
              });
            }
          }
        }
      } catch (err) { console.error("Failed to fetch project:", err); }
      setLoading(false);
    }
    fetchProject();
  }, [projectId]);

  // ── اقتراح لقطات تلقائي أول ما يُفتح المشروع ──
  // يملأ «المعرض» بـ١٥ لقطة مناسبة لموضوع الفيديو وموزّعة على طوله كامل،
  // يسحب منها المستخدم اللي يعجبه. **ما تُوضع على التايم لاين** — اقتراح فقط.
  // السيرفر يختمها بـ meta.shelfSuggestedAt فتشتغل مرّة واحدة لكل مشروع مهما
  // أعاد الفتح (لا استهلاك متكرر لـClaude/Pexels).
  const suggestedRef = useRef(false);
  useEffect(() => {
    if (!projectId || !project || suggestedRef.current) return;
    // ‎/api/project‎ يفرد meta.json على المستوى الأول (‎{...meta}‎) فالعلم هنا مباشرة.
    if (project.shelfSuggestedAt) { suggestedRef.current = true; return; }
    // ننتظر جاهزية التفريغ — بلا كابشن ما فيه أساس للاقتراح.
    if (!project.captions?.length && !project.segmentData?.segments?.length) return;
    suggestedRef.current = true;
    (async () => {
      try {
        const r = await fetch("/api/project/suggest-shelf", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        });
        const d = await r.json();
        if (d?.added > 0) {
          const fresh = await fetch(`/api/project?id=${projectId}`).then((x) => x.json());
          if (fresh && !fresh.error) setProject(fresh);
          toast.info(`💡 اقترحت ${d.added} لقطة في المعرض — اسحب اللي يعجبك`);
        }
      } catch (e) { console.warn("[suggest-shelf]", e); }
    })();
  }, [projectId, project, toast]);

  // Auto AI review on first load — REMOVED. This path used the legacy
  // /api/project/ai-review (OpenRouter) which falls back to the literal
  // string "ما قدرت أحلل المشروع" when the key is missing or the call
  // fails — and the user kept seeing that as the very first message every
  // time they opened a project.
  // The AIChatPanel already auto-fires its own analysis through the
  // Anthropic-direct agent (/api/project/ai-agent), which produces real
  // executable buttons. We rely on that single path now and skip the
  // legacy review so the chat starts clean.

  // Export progress polling
  useEffect(() => {
    let interval;
    if (rendering) {
      interval = setInterval(async () => {
        try {
          const res = await fetch(`/api/project/progress?id=${projectId}`);
          const data = await res.json();
          if (data.progress !== undefined) {
            setRenderProgress(data.progress);
            if (data.status === 'rendering') setExportStage(`جاري التصدير: ${data.progress}%`);
            // الخادم مشغول بتصديرات أخرى — دورك محفوظ ويبدأ تلقائياً.
            else if (data.status === 'queued') setExportStage(`في الطابور — ترتيبك ${data.position || 1}`);
            else if (data.status === 'success') {
              setRenderProgress(100);
              // Cache-bust by ms timestamp. Without this a re-render finishes
              // but the browser shows the OLD cached MP4 because the path is
              // identical — that's why "إعادة الرندر" felt broken.
              setExportedVideoUrl(`/api/video?id=${projectId}&type=file&filename=final_output.mp4&v=${Date.now()}`);
              toast.success("تم التصدير بنجاح! 🎬");
              setRendering(false); clearInterval(interval);
            } else if (data.status === 'failed') {
              toast.error("تعذّر إنشاء الفيديو. اضغط «تصدير» مرة ثانية للمحاولة."); setRendering(false); clearInterval(interval);
            }
          }
        } catch(e) {}
      }, 3500);
    }
    return () => clearInterval(interval);
  }, [rendering, projectId]);

  // Preview render polling
  useEffect(() => {
    let interval;
    if (previewRendering) {
      interval = setInterval(async () => {
        try {
          const res = await fetch(`/api/project/progress?id=${projectId}`);
          const data = await res.json();
          if (data.progress !== undefined) {
            setPreviewProgress(data.progress);
            if (data.status === 'success') {
              setPreviewProgress(100);
              setPreviewVideoUrl(`/api/video?id=${projectId}&type=file&filename=final_output.mp4&v=${Date.now()}`);
              toast.success("تم المعاينة! الفيديو تحدث تلقائيا");
              setPreviewRendering(false); clearInterval(interval);
            } else if (data.status === 'failed') {
              toast.error("تعذّرت المعاينة. حاول مرة ثانية."); setPreviewRendering(false); clearInterval(interval);
            }
          }
        } catch(e) {}
      }, 3500);
    }
    return () => clearInterval(interval);
  }, [previewRendering, projectId]);

  // Preview render function
  const startPreviewRender = useCallback(async () => {
    if (previewRendering || rendering) return;
    setPreviewRendering(true); setPreviewProgress(5);
    toast.info("جاري تجهيز المعاينة (كابشن + هدلاين + بي رول)...");
    try {
      const res = await fetch("/api/process", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, step: 7, captionStyle, captionTick, captionYPosition, captionScale, captionBlend, hlText, hlBg, hookStyle, headlineYPosition: headlineYPosition || 0, headlineStyle: headlineStyle || "dark", fontId: fontId || "ibm-plex", logoUrl: logoUrl || null, logoPosition: logoPosition || "top-right", colorSettings: colorSettings || null, effectsSettings: effectsSettings || null, backgroundOverlay: backgroundOverlay || null, skipMotion: true })
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setPreviewProgress(10);
    } catch (e) {
      toast.error("فشلت المعاينة: " + e.message);
      setPreviewRendering(false);
    }
  }, [previewRendering, rendering, projectId, captionStyle, hookStyle, headlineYPosition, headlineStyle, fontId, logoUrl, logoPosition]);

  // Restore playback position after video reload (auto-save rebuild)
  const lastTimeRef = useRef(0);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const restoreTime = () => {
      if (lastTimeRef.current > 0 && video.duration > 0) {
        const t = Math.min(lastTimeRef.current, video.duration - 0.1);
        if (t > 0.5) video.currentTime = t;
      }
    };
    video.addEventListener("loadeddata", restoreTime);
    return () => video.removeEventListener("loadeddata", restoreTime);
  }, [videoKey]);

  // Video events — handles both showOriginal/previewVideoUrl AND segment-skip mode
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let intervalId = null;
    // خفّة الأداء: منطق قفز المقاطع يبقى 30fps (سلاسة)، لكن تحديث حالة React
    // (الذي يعيد رسم الكابشن/الموشن/المؤشّر) نخنقه لـ~15fps أثناء التشغيل —
    // غير محسوس للعين لكنه ينصّف إعادة الرسم. عند الإيقاف/السحب نحدّث فوراً.
    let lastStateTick = 0;
    const commitTime = (outT, rawT) => {
      const now = performance.now();
      if (!video.paused && now - lastStateTick < 66) return;
      lastStateTick = now;
      setCurrentTime(outT);
      setRawVideoTime(rawT);
    };
    const update = () => {
      const raw = video.currentTime;
      const segs = project?.segmentData?.segments;
      const isSegmentSkip = !showOriginal && (!previewUrlRef.current || compareModeRef.current) && segs?.length;
      if (isSegmentSkip) {
        // بند ٥ (قفز تفاؤلي): النطاقات المحذوفة تُقرأ من حالة timelineItems
        // المحلية فوراً — لا ننتظر حفظ السيرفر وتحديث segmentData. لحظة حذف
        // كلمة، المشغّل يقفزها مباشرة حتى لو الحفظ لسه شغال.
        if (!video.paused) {
          const hit = removedRangesRef.current.find(r => raw >= r.start + 0.01 && raw < r.end - 0.01);
          if (hit) {
            video.currentTime = hit.end + 0.01;
            return;
          }
        }
        const inSeg = segs.find(s => raw >= s.start - 0.02 && raw <= s.end + 0.02);
        if (!inSeg && !video.paused) {
          const next = segs.find(s => s.start > raw);
          if (next) {
            video.currentTime = next.start;
            return;
          } else {
            // لوب: وصلنا نهاية الفيديو أثناء التشغيل → أعِد من بداية أول مقطع واستمر.
            video.currentTime = segs[0]?.start ?? 0;
            return;
          }
        }
        commitTime(origToOutRef.current(raw), raw); // ORIGINAL time — used for transcript/timeline sync
      } else {
        commitTime(raw, raw);
      }
      lastTimeRef.current = raw;
    };
    // 30fps polling while playing — handles seamless segment-skip + state updates
    const startInterval = () => {
      if (intervalId) clearInterval(intervalId);
      intervalId = setInterval(update, 33);
    };
    const stopInterval = () => {
      if (intervalId) { clearInterval(intervalId); intervalId = null; }
    };
    const onTimeUpdate = update;
    const onLoadedMetadata = () => {
      const segs = project?.segmentData?.segments;
      const isSegmentSkip = !showOriginal && (!previewUrlRef.current || compareModeRef.current) && segs?.length;
      if (isSegmentSkip && segs[0] && video.currentTime < segs[0].start - 0.1) {
        video.currentTime = segs[0].start;
      }
    };
    const onDurationChange = () => {
      const segs = project?.segmentData?.segments;
      const isSegmentSkip = !showOriginal && (!previewUrlRef.current || compareModeRef.current) && segs?.length;
      if (isSegmentSkip) {
        const outDur = segs.reduce((sum, s) => sum + Math.max(0, (s.end || 0) - (s.start || 0)), 0);
        setVideoDuration(outDur);
      } else {
        setVideoDuration(video.duration);
      }
    };
    const onPlay = () => { setIsPlaying(true); startInterval(); };
    const onPause = () => { setIsPlaying(false); stopInterval(); };
    const onSeeked = update;
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("durationchange", onDurationChange);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    // If video already playing when effect runs (HMR or remount), start interval
    if (!video.paused) startInterval();
    return () => {
      stopInterval();
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("durationchange", onDurationChange);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
    };
  }, [project, videoKey, showOriginal]);

  // When project loads/changes in segment-skip mode — set output duration from segments
  useEffect(() => {
    if (!project?.segmentData?.segments?.length) return;
    if (showOriginal) return;
    // Allow duration calc in compare mode (LEFT video is skip-mode)
    if (previewUrlRef.current && !compareModeRef.current) return;
    const segs = project.segmentData.segments;
    const outDur = segs.reduce((sum, s) => sum + Math.max(0, (s.end || 0) - (s.start || 0)), 0);
    setVideoDuration(outDur);
    const video = videoRef.current;
    if (video && video.readyState > 0) {
      setCurrentTime(origToOutRef.current(video.currentTime));
      setRawVideoTime(video.currentTime);
    }
  }, [project, showOriginal]);

  // Volume sync
  useEffect(() => { if (videoRef.current) videoRef.current.volume = videoVolume; }, [videoVolume, videoKey]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      const v = videoRef.current;
      // المسطرة (Space) و J/K/L يملكها معالج التايم لاين (Timeline.jsx) وحده —
      // يحسب وقت الإخراج بدقّة. أُزيلت من هنا لمنع تبديل مزدوج كان يُشغّل الفيديو
      // ثم يوقفه في نفس الضغطة فيبدو وكأن المسطرة معطّلة.
      if (e.code === 'ArrowLeft') {
        e.preventDefault();
        if (v) v.currentTime = Math.max(0, v.currentTime - 5);
      }
      if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (v) v.currentTime += 5;
      }
      if (e.code === 'KeyC') { e.preventDefault(); handleSplitAtTime(effectiveOriginalTime); }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); handleSaveTimeline(); }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) { e.preventDefault(); handleUndo(); }
      if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyY' || (e.shiftKey && e.code === 'KeyZ'))) { e.preventDefault(); handleRedo(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleSaveTimeline, handleUndo, handleRedo, handleSplitAtTime, effectiveOriginalTime]);

  // Auto-save + rebuild: 600ms debounce after any edit. User feedback —
  // "اذا مسحت جزء من الفديو او قصيته بالتايم لاين مايتنفذ بشكل فعلي".
  // The previous 3-second window meant cuts/deletes lagged behind for
  // ~3s before the segment-skip preview reflected them. 600ms still
  // batches a flurry of edits (drag + drag + delete) into one save while
  // feeling instant for single actions. The "جاري تطبيق التعديلات…"
  // indicator covers any visible delay.
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    if (rebuildTimerRef.current) clearTimeout(rebuildTimerRef.current);
    // بند ٥: حذف الكلمات يحفظ فوراً (delay 0 — بعد اكتمال الرندر بالحالة
    // الجديدة) بدل 600ms، حتى يقرأ المشغّل segmentData المحدّثة بأسرع وقت.
    const delay = immediateSaveRef.current ? 0 : 600;
    immediateSaveRef.current = false;
    rebuildTimerRef.current = setTimeout(() => { handleSaveAndRebuild(); }, delay);
    return () => { if (rebuildTimerRef.current) clearTimeout(rebuildTimerRef.current); };
  }, [hasUnsavedChanges, handleSaveAndRebuild]);

  // ==================== Render ====================

  if (loading) {
    return (
      <div className="processing-page">
        <div style={{ textAlign: "center" }}>
          <div className="spinner" style={{ width: 40, height: 40, margin: "0 auto 16px", borderWidth: 3 }} />
          <p style={{ color: "var(--text-secondary)" }}>جاري تحميل المحرر...</p>
        </div>
      </div>
    );
  }

  if (!project) return <div style={{ padding: 40, textAlign: "center", color: "var(--text-secondary)" }}>المشروع غير موجود</div>;


  return (
    <div className="editor-layout-v2" style={{ "--left-panel-w": `${paneSize.left}px` }}>
      <toast.ToastContainer />

      {/* Icon Bar (rightmost in RTL) */}
      <IconBar activePanel={activeLeftPanel} setActivePanel={setActiveLeftPanel} />

      {/* Left Panel */}
      <LeftPanel
        activePanel={activeLeftPanel}
        onClose={() => setActiveLeftPanel(null)}
        panelProps={{
          projectId, project, setProject, toast, setVideoKey,
          timelineItems, effectiveOriginalTime, updateSegment, seekTo, setSelectedItemIdx, removeWordsRange, restoreWordsRange,
          generatingBroll, regenerating, setRegenerating,
          captionStyle, setCaptionStyle, captionTick, setCaptionTick, captionYPosition, setCaptionYPosition, captionScale, setCaptionScale, captionBlend, setCaptionBlend, hlText, setHlText, hlBg, setHlBg, hookStyle, setHookStyle, headlineYPosition, setHeadlineYPosition, headlineXPosition, setHeadlineXPosition, headlineScale, setHeadlineScale, headlineStyle, setHeadlineStyle,
          fontId, setFontId,
          logoUrl, setLogoUrl, logoPosition, setLogoPosition,
          rendering, setRendering, renderProgress, setRenderProgress,
          exportStage, setExportStage, exportedVideoUrl, setExportedVideoUrl,
          aiCommand, setAiCommand, aiProcessing, aiMessages, executeAICommand, streamingText,
          colorSettings, setColorSettings,
          effectsSettings, setEffectsSettings,
          backgroundOverlay, setBackgroundOverlay,
          hasUnsavedChanges, handleSaveAndRebuild,
          setPreviewVideoUrl,
        }}
      />

      {/* فاصل: عرض اللوحة الجانبية (الاتجاه يُقاس تلقائياً من موضع اللوحة) */}
      {activeLeftPanel && (
        <ResizeHandle
          axis="x" dir={1} target=".left-panel" value={paneSize.left} min={260} max={640}
          defaultValue={PANE_DEFAULTS.left}
          onChange={(v) => setPane("left", v)} onDone={persistPanes}
          title="اسحب لتغيير عرض اللوحة · دبل-كليك للافتراضي"
        />
      )}

      {/* Center area */}
      <div className="editor-center">
        {/* Video */}
        <div
          ref={videoBoxRef}
          className="video-pane"
          style={{
            flex: "0 0 auto",
            height: paneSize.video ? `${paneSize.video}px` : undefined,
            maxHeight: paneSize.video ? "none" : "55vh",
            overflow: "hidden",
          }}
        >
          <VideoPlayer
            projectId={projectId} videoKey={videoKey}
            showOriginal={showOriginal} setShowOriginal={setShowOriginal}
            videoRef={videoRef} remotionPlayerRef={remotionPlayerRef}
            isPlaying={isPlaying} currentTime={currentTime}
            videoVolume={videoVolume} setVideoVolume={setVideoVolume}
            sfxVolume={sfxVolume} setSfxVolume={setSfxVolume}
            effectiveOriginalTime={effectiveOriginalTime} lastSaved={lastSaved}
            handleUndo={handleUndo} handleRedo={handleRedo}
            undoStackLen={undoStack.length + (useEditorStore.temporal.getState().pastStates.length || 0)} redoStackLen={redoStack.length + (useEditorStore.temporal.getState().futureStates.length || 0)}
            handleSplitAtTime={handleSplitAtTime} seekTo={seekTo}
            project={project} setProject={setProject}
            pushMotionUndo={pushMotionUndo}
            captionStyle={captionStyle}
            captionTick={captionTick}
            captionYPosition={captionYPosition}
            captionScale={captionScale}
            captionBlend={captionBlend}
            hlText={hlText}
            hlBg={hlBg}
            hookStyle={hookStyle}
            headlineStyle={headlineStyle}
            fontId={fontId}
            previewVideoUrl={previewVideoUrl}
            setPreviewVideoUrl={setPreviewVideoUrl}
            headlineYPosition={headlineYPosition}
            headlineXPosition={headlineXPosition}
            headlineScale={headlineScale}
            logoUrl={logoUrl} logoPosition={logoPosition}
            previewRendering={previewRendering} previewProgress={previewProgress}
            startPreviewRender={startPreviewRender} rendering={rendering}
            rebuildingPreview={rebuildingPreview} savingTimeline={savingTimeline}
            colorSettings={colorSettings}
            effectsSettings={effectsSettings}
            backgroundOverlay={backgroundOverlay}
            compareMode={compareMode} setCompareMode={setCompareMode}
          />
        </div>


        {/* فاصل: ارتفاع الفيديو مقابل التايم لاين (السحب لتحت = فيديو أكبر) */}
        <ResizeHandle
          axis="y" dir={1} target=".video-pane"
          value={paneSize.video ?? (videoBoxRef.current?.offsetHeight || 320)}
          /* أرضية 480 تحمي من نافذة/لوحة بارتفاع صفر (innerHeight=0) فينحصر
             الفيديو عند حدّ صغير ولا يتوسّع. */
          min={160} max={Math.max(480, winH * 0.72)}
          defaultValue={PANE_DEFAULTS.video}
          onChange={(v) => setPane("video", v)} onDone={persistPanes}
          title="اسحب لتغيير ارتفاع الفيديو · دبل-كليك للافتراضي"
        />

        {/* شريط تعديل المقطع المحدَّد أُزيل بطلب المستخدم — كان يكرّر ما توفّره
            قائمة كليك-اليمين (إبقاء/استبعاد) ومقابض التايم لاين (ضبط البداية
            والنهاية بالسحب)، ويأخذ مساحة رأسية دائمة فوق التايم لاين. */}

        <Timeline
          projectId={projectId} project={project} setProject={setProject}
          timelineRef={timelineRef} timelineItems={timelineItems}
          selectedItemIdx={selectedItemIdx} setSelectedItemIdx={setSelectedItemIdx}
          zoomLevel={zoomLevel} setZoomLevel={setZoomLevel}
          originalDur={originalDur} videoDuration={videoDuration}
          effectiveOriginalTime={effectiveOriginalTime}
          dragging={dragging} setDragging={setDragging}
          dragUndoPushedRef={dragUndoPushedRef}
          generatingBroll={generatingBroll}
          updateSegment={updateSegment} seekTo={seekTo}
          handleTimelineClick={handleTimelineClick}
          handleDeleteBroll={handleDeleteBroll} toast={toast}
          hasUnsavedChanges={hasUnsavedChanges}
          savingTimeline={savingTimeline} handleSaveTimeline={handleSaveTimeline}
          rebuildingPreview={rebuildingPreview} rebuildPreview={handleSaveAndRebuild}
          videoRef={videoRef} isPlaying={isPlaying} currentTime={currentTime}
          showOriginal={showOriginal} setShowOriginal={setShowOriginal}
          mergedView={mergedView} setMergedView={setMergedView}
          previewVideoUrl={previewVideoUrl} setPreviewVideoUrl={setPreviewVideoUrl}
          previewRendering={previewRendering} previewProgress={previewProgress}
          startPreviewRender={startPreviewRender} rendering={rendering}
          handleUndo={handleUndo} handleRedo={handleRedo}
          undoStackLen={undoStack.length} redoStackLen={redoStack.length}
          handleSplitAtTime={handleSplitAtTime}
          highlightedSegmentId={highlightedSegmentId}
          compareMode={compareMode} setCompareMode={setCompareMode}
          pushMotionUndo={pushMotionUndo}
        />
      </div>

      {/* فاصل: عرض الشات (الاتجاه يُقاس تلقائياً من موضع الشات) */}
      <ResizeHandle
        axis="x" dir={-1} target='[data-tour="chat"]' value={paneSize.chat} min={280} max={720}
        defaultValue={PANE_DEFAULTS.chat}
        onChange={(v) => setPane("chat", v)} onDone={persistPanes}
        title="اسحب لتغيير عرض الشات · دبل-كليك للافتراضي"
      />

      {/* AI Chat — always visible, right side (طلب المستخدم: أعرض) */}
      <div data-tour="chat" style={{ display: "flex", flexDirection: "column", width: `${paneSize.chat}px`, minWidth: "280px", borderRight: "1px solid var(--border)", background: "var(--bg-secondary)", overflow: "hidden", flexShrink: 0 }}>
        <div style={{ padding: "8px 12px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: "6px" }}>
          <span style={{ fontWeight: 700, fontSize: "13px" }}>⚡ مساعد AI</span>
        </div>
        <div style={{ flex: 1, overflow: "hidden" }}>
          <AIChatPanel
            projectId={projectId}
            aiCommand={aiCommand} setAiCommand={setAiCommand}
            aiProcessing={aiProcessing} aiMessages={aiMessages}
            executeAICommand={executeAICommand} streamingText={streamingText}
            handleUploadForRequest={handleUploadForRequest}
            cancelAICommand={cancelAICommand}
            chatHistoryReady={chatHistoryReady}
          />
        </div>
      </div>

      <EditorTour onGoToTab={setActiveLeftPanel} />
    </div>
  );
}
