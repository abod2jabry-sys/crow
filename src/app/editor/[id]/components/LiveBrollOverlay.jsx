"use client";
// طبقة البي رول/السبلت الموحّدة — "بنفس طريقة الموشن" (طلب المستخدم).
//
// هذا المكوّن لم يعد يرسم اللقطات بنفسه. يستضيف iframe يعرض
// /api/project/broll-layer — **نفس الـ HTML** الذي يدمجه الرندر في master
// عبر data-composition-src (يُبنى من نفس buildLayerParts + computeOverlayPlan
// + نفس ملفات القرص). فما تراه في المعاينة هو حرفياً ما يخرج في الرندر:
// نفس اللقطات، نفس النوافذ، نفس الحركة. المسار يقرأ القرص عند كل تحميل،
// فأي تعديل تايم لاين محفوظ ينعكس هنا وفي الرندر معاً.
//
// الباقي هنا شيئان فقط:
//   1. قيادة الـ iframe بالزمن (seek/play/pause postMessage — نمط الموشن).
//   2. نزول/طلوع المتحدث مع سلاسل السبلت (transform على فيديو المتحدث خارج
//      الـ iframe) — توقيته من computeSplitRuns المشترك مع الرندر.

import { useEffect, useMemo, useRef } from "react";
import { computeOverlayPlan, computeSplitRuns } from "@/lib/overlay-timing";

const FADE_SEC = 0.18; // نفس قيمة الطبقة وtweens الرندر على #cut

export default function LiveBrollOverlay({ project, projectId, currentTime, isPlaying }) {
  const segments = project?.segmentData?.segments || [];
  const fps = project?.videoInfo?.fps || 30;
  const motionCodes = project?.motionCodes || [];
  const allSplit = project?.mode === "split-broll";

  // نفس المخطط الذي يستخدمه الرندر — للسلاسل (نزول المتحدث) ولمعرفة وجود لقطات.
  const plan = useMemo(
    () => computeOverlayPlan({ motionCodes, segments, fps, allSplit }),
    [motionCodes, segments, fps, allSplit]
  );
  const hasClips = plan.brolls.some((b) => b.m?.filename);
  const totalSec = useMemo(
    () => segments.reduce((s, seg) => Math.max(s, seg.outputEnd ?? 0), 0),
    [segments]
  );

  // كسر كاش الـ iframe عند تغيّر البيانات الفعلي فقط (المسار نفسه no-store،
  // لكن تغيير src يجبر إعادة التحميل عندما تتغيّر الخطة في حالة React).
  const layerVersion = useMemo(() => {
    const sig = plan.brolls
      .map((b) => `${b.m?.filename}|${b.startSec.toFixed(2)}|${b.endSec.toFixed(2)}`)
      .join(",");
    let h = 0;
    for (let i = 0; i < sig.length; i++) h = ((h << 5) - h + sig.charCodeAt(i)) | 0;
    return Math.abs(h);
  }, [plan.brolls]);

  // ───── قيادة الـ iframe (نمط HyperframesMotionOverlay) ─────
  const iframeRef = useRef(null);
  const readyRef = useRef(false);
  const ctRef = useRef(currentTime);
  ctRef.current = currentTime;
  const playingRef = useRef(!!isPlaying);
  playingRef.current = !!isPlaying;

  useEffect(() => {
    const onMsg = (e) => {
      if (e.data?.type !== "hf-ready" || e.data?.layer !== "broll") return;
      if (iframeRef.current?.contentWindow !== e.source) return;
      readyRef.current = true;
      e.source.postMessage({ type: playingRef.current ? "play" : "seek", time: ctRef.current }, "*");
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: currentTime }, "*");
  }, [currentTime]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: isPlaying ? "play" : "pause", time: ctRef.current }, "*"
    );
  }, [isPlaying]);

  // ───── نزول المتحدث مع سلاسل السبلت ─────
  // نفس سلاسل الرندر (computeSplitRuns) ونفس منحنى tweens #cut: نزول فوري لو
  // السلسلة من بداية الفيديو، تدرّج FADE_SEC عند الحدود، بقاء نازلاً حتى نهاية
  // الفيديو لو السلسلة تنتهي عنده.
  const splitRuns = useMemo(() => computeSplitRuns(plan.brolls), [plan.brolls]);

  // يُعاد التطبيق مع **كل نبضة وقت** (وليس فقط عند تغيّر قيمة النزول): في
  // split-broll السلسلة تغطي الفيديو كله فالقيمة ثابتة = 1، وeffect معلّق على
  // القيمة ينفّذ مرة واحدة ثم يضيع الـ transform عند إعادة تركيب عنصر الفيديو
  // (videoKey يتغيّر بعد فتح المشروع) — وهذا ما جعل المتحدث لا ينزل في
  // المعاينة بينما ينزل في الرندر. التطبيق لكل نبضة يضمن الالتصاق دائماً.
  const wrapperRef = useRef(null);
  useEffect(() => {
    const root = wrapperRef.current;
    if (!root) return;
    const stage = root.closest(".player-container");
    if (!stage) return;
    const speakerVideo = stage.querySelector(":scope > div > video");
    if (!speakerVideo) return;
    // نفس منحنى tweens الرندر على #cut: نزول فوري لو السلسلة من بداية
    // الفيديو، تدرّج FADE_SEC عند الحدود، بقاء نازلاً حتى النهاية لو تنتهي عندها.
    let factor = 0;
    for (const r of splitRuns) {
      if (currentTime < r.startSec || currentTime > r.endSec) continue;
      const startsVideo = r.startSec < 0.5;
      const endsVideo = totalSec > 0 && r.endSec >= totalSec - 0.1;
      const fadeIn = startsVideo ? 1 : Math.min(1, (currentTime - r.startSec) / FADE_SEC);
      const fadeOut = endsVideo ? 1 : Math.min(1, (r.endSec - currentTime) / FADE_SEC);
      factor = Math.max(0, Math.min(fadeIn, fadeOut));
      break;
    }
    speakerVideo.style.transform = factor > 0
      ? `translateY(${(25 * factor).toFixed(2)}%)`
      : "";
    speakerVideo.style.transition = "transform 0.18s ease-out";
  }, [currentTime, splitRuns, totalSec]);

  if (!projectId || !hasClips) return <div ref={wrapperRef} style={{ display: "none" }} />;

  return (
    <div ref={wrapperRef} style={{ display: "contents" }}>
      <iframe
        ref={iframeRef}
        src={`/api/project/broll-layer?id=${projectId}&v=${layerVersion}`}
        title="broll-layer"
        style={{
          position: "absolute", inset: 0,
          width: "100%", height: "100%",
          border: "none", background: "transparent",
          zIndex: 5, pointerEvents: "none",
        }}
        sandbox="allow-scripts allow-same-origin"
      />
    </div>
  );
}
