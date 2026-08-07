"use client";
import { sfxUrl, SFX_LIBRARY, captionTickDef } from "@/lib/sfx-library";
import { mergeFirstSentence } from "@/lib/accum-hook";
import { buildCaptionParts } from "@/lib/caption-layer";
// بند ١: طبقة الكابشن الموحّدة — هذا المكوّن لم يعد يرسم الكابشن بنفسه.
// يستضيف iframe يعرض /api/project/caption-layer — **نفس الـ HTML** الذي يدمجه
// الرندر في master عبر data-composition-src (يُبنى من نفس buildCaptionParts
// + نفس ملفات القرص). فما تراه في المعاينة هو حرفياً ما يخرج في الرندر:
// نفس التقسيم، نفس النوافذ، نفس الأحجام بالـ cqh، نفس الحركة.
//
// الباقي هنا شيئان فقط:
//   1. قيادة الـ iframe بالزمن (seek/play/pause postMessage — نمط broll-layer).
//   2. صوت (hit) مع كل كلمة هوك (لوك 1/2) — يُطلق من مشغّل المعاينة (قرار
//      الخطة: مصدر التوقيت واحد، والصوت بالرندر <audio> في master بنفس الأوقات).

import { useEffect, useMemo, useRef } from "react";

export default function LiveCaptionsOverlay({ project, projectId, currentTime, isPlaying, fontId, captionStyle, hookStyle, noHook = false, captionTick = false, captionY = 0, captionScale = 1, captionBlend = "", hlText = "#000000", hlBg = "#ffffff", onWordClick }) {
  const captions = project?.captions || [];

  // ───── تك الكابشن: نفس أوقات الرندر حرفياً ─────
  // نستدعي buildCaptionParts (نفس الدالة التي يبني بها الرندر الطبقة) ونأخذ
  // tickTimes منها — لا نعيد اشتقاق التوقيت هنا، فلا مجال لانحراف المعاينة عن
  // الرندر. الصوت يُشغَّل من المشغّل (لا من داخل الـiframe) تماماً كصوت الهوك.
  const tickTimes = useMemo(() => {
    if (!captionTick || captionStyle === "netflix" || !captions.length) return [];
    try {
      return buildCaptionParts({
        captions,
        motionCodes: project?.motionCodes || [],
        segments: project?.segmentData?.segments || [],
        fps: project?.videoInfo?.fps || 30,
        captionStyle, hookStyle, noHook, captionTick: true,
      }).tickTimes || [];
    } catch { return []; }
  }, [captionTick, captionStyle, hookStyle, noHook, captions, project?.motionCodes, project?.segmentData, project?.videoInfo?.fps]);

  // آخر وقت تك مرّ عليه المؤشر — نطلق الصوت مرة واحدة عند تجاوزه أثناء التشغيل.
  const tickIdx = useMemo(() => {
    if (!tickTimes.length) return -1;
    let lo = -1;
    for (let i = 0; i < tickTimes.length; i++) {
      if (currentTime >= tickTimes[i] - 0.02) lo = i; else break;
    }
    return lo;
  }, [tickTimes, currentTime]);

  const tickSfxRef = useRef(-1);
  useEffect(() => {
    if (!tickTimes.length) { tickSfxRef.current = -1; return; }
    // لا نطلق إلا أثناء التشغيل الفعلي — السحب على التايم لاين ما يفرقع أصوات.
    if (!isPlaying) { tickSfxRef.current = tickIdx; return; }
    if (tickIdx >= 0 && tickIdx !== tickSfxRef.current) {
      const jumped = tickIdx - tickSfxRef.current > 1; // قفزة (seek) لا تشغيل متسلسل
      tickSfxRef.current = tickIdx;
      if (!jumped) {
        const def = captionTickDef(captionTick) || SFX_LIBRARY.captionTick;
        try { const a = new Audio(sfxUrl(def.file)); a.volume = def.volume; a.play().catch(() => {}); } catch {}
      }
    }
  }, [tickTimes, tickIdx, isPlaying]);

  // ───── صوت hit مع كل كلمة هوك (لوك 1/2) — منطق المعاينة السابق نفسه ─────
  const hookWords = useMemo(() => {
    if (noHook || captionStyle === "dialogue" || hookStyle === 3 || hookStyle === 4 || hookStyle === 5 || hookStyle === 6) return [];
    // الجملة الأولى الكاملة (عبر البلوكات) — نفس مصدر الرندر (computeHookHits)،
    // فصوت الـ tick يغطّي كل كلمات الهوك ويقف مع نهاية الجملة بدقّة.
    const ms = mergeFirstSentence(captions);
    return (ms?.words || []).map((w) => ({
      outStart: w.globalStart ?? w.startTime,
      outEnd: w.globalEnd ?? w.endTime,
    })).filter((w) => w.outStart != null);
  }, [captions, noHook, captionStyle, hookStyle]);

  const hookWordIdx = useMemo(() => {
    if (!hookWords.length) return -1;
    return hookWords.findIndex((w, i) => {
      const nextStart = i < hookWords.length - 1 ? hookWords[i + 1].outStart : w.outEnd;
      return currentTime >= w.outStart && currentTime < nextStart;
    });
  }, [hookWords, currentTime]);

  const hookSfxRef = useRef(-1);
  useEffect(() => {
    if (!hookWords.length) { hookSfxRef.current = -1; return; }
    if (hookWordIdx >= 0 && hookWordIdx !== hookSfxRef.current) {
      hookSfxRef.current = hookWordIdx;
      try { const a = new Audio(sfxUrl("hit.wav")); a.volume = 0.5; a.play().catch(() => {}); } catch {}
    }
  }, [hookWords, hookWordIdx]);

  // ───── كسر كاش الـ iframe عند تغيّر البيانات/الستايل الفعلي فقط ─────
  const layerVersion = useMemo(() => {
    const motionSig = (project?.motionCodes || [])
      .map((m) => `${m.type}|${m.segmentIndex}|${m.customStartTime ?? ""}|${m.customDuration ?? ""}`)
      .join(",");
    // نضمّن نص الكلمات في التوقيع حتى يُعاد تحميل الـiframe عند تصحيح كلمة (وإلا
    // تعديل النص لا يغيّر الطول/التوقيت فيبقى الكابشن القديم معروضاً).
    const capSig = captions.map((c) => `${c.startTime}|${c.endTime}|${(c.words || []).map((w) => w.text || w.content).join("~")}`).join(",");
    const segSig = (project?.segmentData?.segments || []).map((s) => `${s.outputStart}|${s.outputEnd}`).join(",");
    const hookSig = `${project?.hookEnabled ?? ""}|${(project?.headlines || [])[0] || ""}`;
    const sig = `${capSig}#${motionSig}#${segSig}#${hookSig}`;
    let h = 0;
    for (let i = 0; i < sig.length; i++) h = ((h << 5) - h + sig.charCodeAt(i)) | 0;
    return Math.abs(h);
  }, [captions, project?.motionCodes, project?.segmentData, project?.hookEnabled, project?.headlines]);

  // ───── قيادة الـ iframe (نمط LiveBrollOverlay) ─────
  const iframeRef = useRef(null);
  const ctRef = useRef(currentTime);
  ctRef.current = currentTime;
  const playingRef = useRef(!!isPlaying);
  playingRef.current = !!isPlaying;

  useEffect(() => {
    const onMsg = (e) => {
      if (e.data?.type !== "hf-ready" || e.data?.layer !== "captions") return;
      if (iframeRef.current?.contentWindow !== e.source) return;
      e.source.postMessage({ type: playingRef.current ? "play" : "seek", time: ctRef.current }, "*");
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // استقبل نتيجة hit-test الكلمة من الـ iframe (بعد دبل-كليك على المسرح) ومرّرها
  // للأب ليعرض حقل التعديل (event-driven، مستمع واحد خفيف، بلا polling).
  useEffect(() => {
    const onMsg = (e) => {
      if (e.data?.type !== "caption-line-click") return;
      if (iframeRef.current?.contentWindow !== e.source) return;
      onWordClick?.(e.data);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [onWordClick]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: "seek", time: currentTime }, "*");
  }, [currentTime]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: isPlaying ? "play" : "pause", time: ctRef.current }, "*"
    );
  }, [isPlaying]);

  if (!projectId || !captions.length) return null;

  const src = `/api/project/caption-layer?id=${projectId}`
    + `&style=${encodeURIComponent(captionStyle || "creator")}`
    + `&hook=${hookStyle || 1}`
    + `&fontId=${encodeURIComponent(fontId || "")}`
    + `&cy=${captionY || 0}`
    + `&cs=${captionScale || 1}`
    + `&blend=${encodeURIComponent(captionBlend || '')}`
    + `&hlt=${encodeURIComponent(hlText || '#000000')}`
    + `&hlb=${encodeURIComponent(hlBg || '#ffffff')}`
    + `&edit=1`
    + `&v=${layerVersion}`;

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title="caption-layer"
      style={{
        position: "absolute", inset: 0,
        width: "100%", height: "100%",
        border: "none", background: "transparent",
        // يبقى شفّافاً للنقر دائماً — التحرير عبر hit-test من الأب (دبل-كليك)، فلا
        // يكسر تشغيل الفيديو بالنقر.
        zIndex: 7, pointerEvents: "none",
        // الدمج على الـiframe نفسه — لا يصل الفيديو لو وُضع داخل الطبقة.
        mixBlendMode: (captionBlend && captionStyle !== "highlight" && captionStyle !== "netflix")
          ? captionBlend : "normal",
      }}
      sandbox="allow-scripts allow-same-origin"
    />
  );
}
