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

import { useCallback, useEffect, useMemo, useRef } from "react";
import { computeOverlayPlan } from "@/lib/overlay-timing";
import { TRANSITION_BLEND } from "@/lib/broll-layer";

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

  // كسر كاش الـ iframe عند تغيّر البيانات الفعلي فقط (المسار نفسه no-store،
  // لكن تغيير src يجبر إعادة التحميل عندما تتغيّر الخطة في حالة React).
  const layerVersion = useMemo(() => {
    // ⚠️ البصمة لازم تشمل **كل** ما يؤثّر في شكل الطبقة — لا التوقيت فقط.
    // كان `transform` (الحجم/الإزاحة/الدوران) خارجها، فتغيير حجم لقطة يُحفظ
    // على القرص ويظهر في الرندر لكن **المعاينة ما تتحدّث أبداً** (نفس src
    // ⇒ لا إعادة تحميل للـiframe). النتيجة: المستخدم يسحب السلايدر وما يشوف
    // شيئاً فيظنّ الميزة معطّلة — وهي شغّالة وغير مرئية.
    //
    // ونستعمل `transformSavedAt` (ختم يُضرب **بعد** نجاح الحفظ) لا قيمة
    // التحويل الحيّة: المسار يقرأ القرص، فلو أعدنا التحميل مع كل حركة سلايدر
    // لقرأ القيمة القديمة (الحفظ لم يتم بعد) وبقيت المعاينة على القديم. بالختم
    // تُعاد الطبقة **مرّة واحدة بعد الحفظ** فتقرأ القيمة الصحيحة.
    const tfSig = (m) => m?.transformSavedAt || "";
    const sig = plan.brolls
      .map((b) => `${b.m?.filename}|${b.startSec.toFixed(2)}|${b.endSec.toFixed(2)}|${b.m?.transition || ""}|${tfSig(b.m)}`)
      .join(",");
    let h = 0;
    for (let i = 0; i < sig.length; i++) h = ((h << 5) - h + sig.charCodeAt(i)) | 0;
    return Math.abs(h);
  }, [plan.brolls]);

  // ───── قيادة الـ iframe (نمط HyperframesMotionOverlay) ─────
  const iframeRef = useRef(null);
  // إطار ثانٍ للومضات فقط. سببه أن mix-blend-mode لا يعبر حدود الـiframe ولا
  // سياق التكديس: الدمج يُطبَّق على هذا الإطار **نفسه**، فيدمج مع الفيديو
  // والبي رول تحته. (داخل إطار البي رول كان أسود الومضة يُرسم صلباً.)
  const transRef = useRef(null);
  const readyRef = useRef(false);
  const ctRef = useRef(currentTime);
  ctRef.current = currentTime;
  const playingRef = useRef(!!isPlaying);
  playingRef.current = !!isPlaying;

  useEffect(() => {
    const onMsg = (e) => {
      if (e.data?.type !== "hf-ready" || e.data?.layer !== "broll") return;
      // الإطاران يبثّان نفس الرسالة — نردّ على مَن أرسل فقط.
      const mine = e.source === iframeRef.current?.contentWindow
        || e.source === transRef.current?.contentWindow;
      if (!mine) return;
      readyRef.current = true;
      e.source.postMessage({ type: playingRef.current ? "play" : "seek", time: ctRef.current }, "*");
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // الطبقتان تُقادان بنفس الزمن حرفياً — أي انفصال يعني ومضة في غير لحظتها.
  const postBoth = useCallback((msg) => {
    iframeRef.current?.contentWindow?.postMessage(msg, "*");
    transRef.current?.contentWindow?.postMessage(msg, "*");
  }, []);

  useEffect(() => {
    postBoth({ type: "seek", time: currentTime });
  }, [currentTime, postBoth]);

  useEffect(() => {
    postBoth({ type: isPlaying ? "play" : "pause", time: ctRef.current });
  }, [isPlaying, postBoth]);

  // نزول المتكلم مع السبلت يملكه VideoPlayer الآن (حلقة rAF تركّبه مع الـhandoff
  // على نفس عنصر الفيديو) — فلا نكتب transform هنا حتى لا يتعارض كاتبان عليه
  // (كان الـrAF يمسح النزول كل فريم فلا ينزل المتكلم في المعاينة).
  const wrapperRef = useRef(null);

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
      {/* طبقة الومضات: الدمج على الإطار نفسه ⇒ الأسود يختفي فوق ما تحته */}
      <iframe
        ref={transRef}
        src={`/api/project/broll-layer?id=${projectId}&layer=trans&v=${layerVersion}`}
        title="broll-transitions"
        // allow=autoplay: الإطار يشغّل صوت الومضة، والمتصفح يمنع التشغيل
        // بصوت داخل iframe بدون هذا التصريح.
        allow="autoplay"
        style={{
          position: "absolute", inset: 0,
          width: "100%", height: "100%",
          border: "none", background: "transparent",
          zIndex: 6, pointerEvents: "none",
          mixBlendMode: TRANSITION_BLEND,
        }}
        sandbox="allow-scripts allow-same-origin"
      />
    </div>
  );
}
