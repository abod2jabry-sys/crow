"use client";
import { useState, useEffect, useCallback, useRef, use } from "react";
import { useRouter } from "next/navigation";
import { subscribeUpload, uploadStateFor } from "@/lib/upload-manager";

// خطوات البايبلاين الفعلية (API /api/process) — ٦ خطوات، لا تُعرض مباشرة.
const API_STEPS = [
  { id: 0, title: "فحص الفيديو" },
  { id: 1, title: "تحويل الكلام لنص" },
  { id: 2, title: "القص الذكي" },
  { id: 3, title: "القص الذكي" },
  { id: 4, title: "الكابشن" },
  { id: 5, title: "اللمسات البصرية" },
];

// مراحل العرض للمستخدم — ٥ مراحل بأسماء بسيطة (خطوتا القص 2+3 مدموجتان).
const STAGES = [
  { title: "فحص الفيديو", desc: "نقرأ الفيديو ونجهّز الصوت", apiSteps: [0] },
  { title: "تحويل الكلام لنص", desc: "نفرّغ كلامك كلمة كلمة", apiSteps: [1] },
  { title: "القص الذكي", desc: "نحذف التكرارات والسكتات ونبني المقاطع", apiSteps: [2, 3] },
  { title: "الكابشن", desc: "نركّب الترجمة بتوقيت كلامك", apiSteps: [4] },
  { title: "اللمسات البصرية", desc: "عناوين + موشن + لقطات معبّرة", apiSteps: [5] },
];

// أي مرحلة عرض تخص كل خطوة API.
const STAGE_OF_API = [0, 1, 2, 2, 3, 4];

// ───── تقدير الوقت المتبقّي ─────
// الأوزان مقاسة من مرور حقيقي (فيديو ٨٣ث): تفريغ ٣١٪ · قص ٣١٪ · لمسات ٢٧٪
// · كابشن ١٠٪. والزمن الكلي ≈ ١.٣× مدة الفيديو + ثابت تجهيز.
// التقدير الأولي من مدة الفيديو، ثم **يُعاد معايرته بعد كل خطوة** من الزمن
// المنقضي فعلاً — فبطء الشبكة أو ازدحام الخادم ينعكس على الرقم بدل أن يكذب.
const STEP_WEIGHTS = [0.02, 0.31, 0.28, 0.03, 0.10, 0.26];
const TOTAL_FACTOR = 1.30;   // نسبة الزمن الكلي لمدة الفيديو
const SETUP_SEC = 12;        // ثابت لا يعتمد على الطول

function fmtEta(sec) {
  if (!isFinite(sec) || sec <= 0) return null;
  const s = Math.max(5, Math.round(sec));
  if (s < 60) return `أقل من دقيقة`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r < 10 ? `~${m} دقيقة` : `~${m}:${String(r).padStart(2, "0")} دقيقة`;
}

// رسائل ودّية: التفاصيل التقنية للكونسول فقط
function friendlyError(msg) {
  const technical = /ENOENT|EACCES|ECONN|ETIMEDOUT|no such file|\/Users\/|\/var\/|\/tmp\/|fetch failed|spawn |errno/i;
  if (!msg || technical.test(msg)) return "صار خلل مؤقت أثناء المعالجة. جرّب «إعادة المحاولة»، ولو تكرر تواصل مع الدعم.";
  return msg;
}

// مدارات المجرّة (٥): قطر كل مدار كنسبة من الحاوية + مدة دورانه + إزاحة بداية.
// التباعد 14% بين مدار وآخر (كان 11%) بطلب المستخدم.
const ORBITS = [
  { size: 42, dur: 34, delay: -4 },
  { size: 56, dur: 46, delay: -14 },
  { size: 70, dur: 58, delay: -27 },
  { size: 84, dur: 72, delay: -9 },
  { size: 98, dur: 88, delay: -41 },
];

export default function ProcessingPage({ params }) {
  const { id: projectId } = use(params);
  const [currentStep, setCurrentStep] = useState(0);
  const [stepResults, setStepResults] = useState({});
  const [error, setError] = useState(null);
  const [processing, setProcessing] = useState(true);
  const router = useRouter();

  // حالة الرفع — الملف قد يكون ما زال يُرفع من صفحة الرفع (المدير يعيش خارج
  // React فيبقى شغّالاً بعد الانتقال). null = ما فيه رفع يديره المدير
  // (فتح مباشر أو إعادة محاولة) ⇒ نبدأ المعالجة فوراً.
  const [upload, setUpload] = useState(() => uploadStateFor(projectId));
  useEffect(() => subscribeUpload((s) => {
    setUpload(String(s.projectId) === String(projectId) ? s : null);
  }), [projectId]);
  const waitingUpload = !!upload && upload.phase !== "done" && upload.phase !== "error";

  // ───── الوقت المتبقّي ─────
  const [eta, setEta] = useState(null);
  const timing = useRef({ startedAt: 0, stepStart: 0, totalEst: 0 });
  // مدة الفيديو تُقرأ من **مرجع** لا من قيمة في مصفوفة الاعتماديات: لو دخلت
  // الاعتماديات لأعادت تشغيل البايبلاين من الخطوة ٠ لحظة معرفتها (بعد الخطوة ٠).
  const videoDurRef = useRef(0);
  videoDurRef.current = stepResults[0]?.videoInfo?.duration || 0;

  const processStep = useCallback(async (step) => {
    try {
      const res = await fetch("/api/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, step }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || "فشل الخطوة");
      }

      const result = await res.json();
      setStepResults((prev) => ({ ...prev, [step]: result }));
      return result;
    } catch (err) {
      throw err;
    }
  }, [projectId]);

  // مؤقّت العدّ التنازلي — يحدّث الرقم كل ثانية بين الخطوات.
  useEffect(() => {
    if (!processing || waitingUpload || error) { setEta(null); return; }
    const t = setInterval(() => {
      const { startedAt, totalEst } = timing.current;
      if (!startedAt || !totalEst) return;
      setEta(totalEst - (Date.now() - startedAt) / 1000);
    }, 1000);
    return () => clearInterval(t);
  }, [processing, waitingUpload, error]);

  useEffect(() => {
    let cancelled = false;
    // لا نبدأ قبل اكتمال الرفع — الملف ببساطة ليس على القرص بعد.
    if (waitingUpload) return;

    async function runPipeline() {
      timing.current.startedAt = Date.now();
      for (let step = 0; step < API_STEPS.length; step++) {
        if (cancelled) break;
        setCurrentStep(step);
        timing.current.stepStart = Date.now();

        try {
          await processStep(step);
          // إعادة معايرة: الوزن المنجز مقابل الزمن المنقضي فعلاً.
          const doneW = STEP_WEIGHTS.slice(0, step + 1).reduce((a, b) => a + b, 0);
          const elapsed = (Date.now() - timing.current.startedAt) / 1000;
          const measured = doneW > 0.04 ? elapsed / doneW : 0;
          // قبل أول قياس معتبر نعتمد مدة الفيديو؛ بعده نمزج الاثنين فلا يقفز الرقم.
          const vd = videoDurRef.current;
          const fromDur = vd ? SETUP_SEC + vd * TOTAL_FACTOR : 0;
          timing.current.totalEst = measured && fromDur
            ? measured * 0.7 + fromDur * 0.3
            : (measured || fromDur || 0);
        } catch (err) {
          console.error(`[processing] step ${step} failed:`, err);
          setError(`خطأ في "${API_STEPS[step].title}": ${friendlyError(err.message)}`);
          setProcessing(false);
          return;
        }
      }

      if (!cancelled) {
        // #8: ضع لقطات المستخدم الخاصة (إن رفعها) في الموشن تلقائياً قبل فتح المحرّر
        // — الـendpoint يرجع فوراً بلا تكلفة لو ما فيه لقطات، فالنداء آمن دائماً.
        try {
          await fetch("/api/project/analyze-place-user-brolls", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId }),
          });
        } catch {}
        if (cancelled) return;
        setProcessing(false);
        // Navigate to editor after short delay
        setTimeout(() => {
          router.push(`/editor/${projectId}`);
        }, 1500);
      }
    }

    runPipeline();
    return () => { cancelled = true; };
  }, [projectId, processStep, router, waitingUpload]);

  const formatDuration = (sec) => {
    if (!sec) return "--:--";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const percent = Math.min(100, Math.round(((currentStep + (processing ? 0.5 : 1)) / API_STEPS.length) * 100));
  const activeStage = STAGES[STAGE_OF_API[currentStep]] || STAGES[0];

  const completedInfo = [];
  if (stepResults[0]?.videoInfo) {
    const v = stepResults[0].videoInfo;
    // عزل الأبعاد باتجاه LTR (LRI…PDI) وإلا ينعكس ترتيبها في الصفحة RTL فتظهر
    // «1280×720» بدل «720×1280» فيُوهِم أن الفيديو الطولي أفقي (بلاغ المستخدم).
    completedInfo.push(`⁦${v.width}×${v.height}⁩ · ${formatDuration(v.duration)} · ${stepResults[0]?.silencesCount || 0} سكتة`);
  }
  if (stepResults[1]?.count) completedInfo.push(`${stepResults[1].count} بلوك`);
  if (stepResults[4]?.count) completedInfo.push(`${stepResults[4].count} سطر كابشن`);

  return (
    <div className="processing-page page-enter">
      <style>{`
        .galaxy-wrap {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          direction: rtl;
          width: 100%;
        }
        .galaxy {
          position: relative;
          width: min(92vw, 620px);
          aspect-ratio: 1;
          flex-shrink: 0;
        }
        .galaxy-star {
          position: absolute;
          border-radius: 50%;
          background: rgba(255,255,255,0.5);
          animation: gStarTwinkle 3s ease-in-out infinite;
          pointer-events: none;
        }
        @keyframes gStarTwinkle {
          0%, 100% { opacity: 0.15; }
          50% { opacity: 0.7; }
        }
        .galaxy-core {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 30%;
          aspect-ratio: 1;
          border-radius: 50%;
          overflow: hidden;
          border: 1px solid rgba(255,255,255,0.18);
          box-shadow: 0 0 40px rgba(255,255,255,0.12), 0 0 90px rgba(203,213,225,0.08), inset 0 0 24px rgba(0,0,0,0.5);
          z-index: 3;
          background: #000;
        }
        .galaxy-core video {
          width: 100%;
          height: 100%;
          object-fit: cover;
          opacity: 0.85;
        }
        .galaxy-core-scan {
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;
          height: 3px;
          background: linear-gradient(90deg, transparent, rgba(255,255,255,0.85), transparent);
          box-shadow: 0 0 14px rgba(255,255,255,0.5), 0 0 30px rgba(203,213,225,0.3);
          animation: gCoreScan 2s linear infinite;
          pointer-events: none;
        }
        @keyframes gCoreScan {
          0% { top: -3px; opacity: 0; }
          8% { opacity: 1; }
          92% { opacity: 1; }
          100% { top: 100%; opacity: 0; }
        }
        .galaxy-core-glow {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 34%;
          aspect-ratio: 1;
          border-radius: 50%;
          background: radial-gradient(circle, rgba(255,255,255,0.1) 0%, rgba(255,255,255,0) 70%);
          animation: gCorePulse 4s ease-in-out infinite;
          z-index: 2;
          pointer-events: none;
        }
        @keyframes gCorePulse {
          0%, 100% { opacity: 0.5; transform: translate(-50%, -50%) scale(1); }
          50% { opacity: 1; transform: translate(-50%, -50%) scale(1.08); }
        }
        .galaxy-orbit {
          position: absolute;
          top: 50%;
          left: 50%;
          aspect-ratio: 1;
          border-radius: 50%;
          border: 1px solid rgba(255,255,255,0.07);
          animation: gSpin linear infinite;
          transform: translate(-50%, -50%);
          /* الحلقة نفسها ما تلتقط الماوس — وإلا المدار الخارجي الكبير يغطّي
             الكواكب الداخلية فما يطلع التولتيب عنها. الكوكب فقط قابل للتمرير. */
          pointer-events: none;
        }
        .galaxy-orbit.orbit-done { border-color: rgba(255,255,255,0.16); }
        .galaxy-orbit.orbit-active {
          border-color: rgba(203,213,225,0.3);
          box-shadow: 0 0 24px rgba(203,213,225,0.06), inset 0 0 24px rgba(203,213,225,0.04);
        }
        @keyframes gSpin {
          from { transform: translate(-50%, -50%) rotate(0deg); }
          to { transform: translate(-50%, -50%) rotate(360deg); }
        }
        .galaxy-planet-anchor {
          position: absolute;
          top: 0;
          left: 50%;
          transform: translate(-50%, -50%);
          animation: gCounterSpin linear infinite;
          /* منطقة تمرير مريحة (44px) حول كل كوكب — النقطة صغيرة ومتحركة،
             فنكبّر الهدف حتى يسهل تمرير الماوس عليها. */
          width: 44px;
          height: 44px;
          display: flex;
          align-items: center;
          justify-content: center;
          pointer-events: auto;
          cursor: help;
        }
        @keyframes gCounterSpin {
          from { transform: translate(-50%, -50%) rotate(0deg); }
          to { transform: translate(-50%, -50%) rotate(-360deg); }
        }
        .galaxy-planet {
          border-radius: 50%;
          transition: all 0.6s ease;
        }
        .planet-pending .galaxy-planet {
          width: 18px;
          height: 18px;
          background: rgba(255,255,255,0.18);
          border: 1px solid rgba(255,255,255,0.12);
        }
        .planet-done .galaxy-planet {
          width: 24px;
          height: 24px;
          background: #f8fafc;
          box-shadow: 0 0 16px rgba(248,250,252,0.8), 0 0 36px rgba(203,213,225,0.4);
        }
        .planet-active .galaxy-planet {
          width: 32px;
          height: 32px;
          background: #ffffff;
          box-shadow: 0 0 22px rgba(255,255,255,0.9), 0 0 52px rgba(203,213,225,0.5);
          animation: gPlanetPulse 1.4s ease-in-out infinite;
        }
        @keyframes gPlanetPulse {
          0%, 100% { box-shadow: 0 0 14px rgba(255,255,255,0.8), 0 0 34px rgba(203,213,225,0.4); transform: scale(1); }
          50% { box-shadow: 0 0 24px rgba(255,255,255,1), 0 0 60px rgba(203,213,225,0.7); transform: scale(1.18); }
        }
        .galaxy-planet-tip {
          position: absolute;
          bottom: calc(100% + 14px);
          right: 50%;
          transform: translateX(50%);
          min-width: 175px;
          text-align: right;
          direction: rtl;
          background: rgba(9,9,11,0.94);
          border: 1px solid rgba(203,213,225,0.3);
          border-radius: 12px;
          padding: 10px 14px;
          backdrop-filter: blur(8px);
          box-shadow: 0 8px 30px rgba(0,0,0,0.7);
          opacity: 0;
          pointer-events: none;
          transition: opacity 0.15s ease;
          z-index: 20;
        }
        .galaxy-planet-anchor:hover .galaxy-planet-tip { opacity: 1; }
        .galaxy-planet-anchor:hover .galaxy-planet { transform: scale(1.15); }
        .galaxy-planet-tip .tip-title { font-size: 13px; font-weight: 800; color: #f8fafc; }
        .galaxy-planet-tip .tip-desc { font-size: 11px; color: var(--text-tertiary); margin-top: 3px; line-height: 1.6; }
        .galaxy-planet-tip .tip-status { font-size: 11px; font-weight: 700; color: var(--text-tertiary); margin-top: 6px; }
        .galaxy-planet-tip .tip-done { color: #f8fafc; }
        .galaxy-planet-tip .tip-active { color: #ffffff; }
        .galaxy-planet-label {
          position: absolute;
          top: 50%;
          right: calc(100% + 10px);
          transform: translateY(-50%);
          white-space: nowrap;
          font-size: 12px;
          font-weight: 600;
          color: #f8fafc;
          background: rgba(9,9,11,0.85);
          border: 1px solid rgba(203,213,225,0.25);
          border-radius: 999px;
          padding: 4px 12px;
          backdrop-filter: blur(6px);
          box-shadow: 0 0 20px rgba(0,0,0,0.6);
          animation: gLabelIn 0.5s ease;
        }
        @keyframes gLabelIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        .galaxy-status {
          text-align: center;
          max-width: 480px;
          padding: 0 16px;
        }
        .galaxy-percent {
          font-size: 34px;
          font-weight: 800;
          color: var(--text-primary);
          letter-spacing: 1px;
          font-variant-numeric: tabular-nums;
        }
        .galaxy-stage-name {
          font-size: 16px;
          font-weight: 700;
          color: var(--text-primary);
          margin-top: 2px;
        }
        .galaxy-stage-desc {
          font-size: 13px;
          color: var(--text-tertiary);
          margin-top: 4px;
        }
        .galaxy-info-row {
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          gap: 6px 14px;
          margin-top: 10px;
          font-size: 11px;
          color: var(--text-tertiary);
        }
        @media (max-width: 600px) {
          .galaxy-percent { font-size: 26px; }
          .galaxy-planet-label { display: none; }
          .galaxy-wrap { overflow: clip; }
          .galaxy-stage-name { font-size: 17px; }
        }
      `}</style>

      <div className="particles">
        {Array.from({ length: 15 }).map((_, i) => (
          <div key={i} className="particle" style={{
            left: `${(i * 7) % 100}%`,
            animationDelay: `${(i * 0.5) % 8}s`,
            animationDuration: `${6 + (i % 6)}s`,
          }} />
        ))}
      </div>

      <div className="galaxy-wrap">
        <div className="galaxy">
          {Array.from({ length: 26 }).map((_, i) => (
            <div key={`star-${i}`} className="galaxy-star" style={{
              width: `${1 + (i % 3)}px`,
              height: `${1 + (i % 3)}px`,
              top: `${(i * 37 + 13) % 100}%`,
              left: `${(i * 53 + 29) % 100}%`,
              animationDelay: `${(i * 0.7) % 3}s`,
            }} />
          ))}

          <div className="galaxy-core-glow" />
          <div className="galaxy-core">
            <video
              src={`/api/video?id=${projectId}&original=true`}
              muted
              playsInline
              loop
              autoPlay
            />
            {processing && !error && <div className="galaxy-core-scan" />}
          </div>

          {STAGES.map((stage, i) => {
            const orbit = ORBITS[i];
            const isCompleted = stage.apiSteps.every((s) => stepResults[s] !== undefined);
            const isActive = STAGE_OF_API[currentStep] === i && !isCompleted && processing && !error;
            const planetClass = isCompleted ? "planet-done" : isActive ? "planet-active" : "planet-pending";
            const orbitClass = isCompleted ? "orbit-done" : isActive ? "orbit-active" : "";
            const statusText = isCompleted ? "✓ خلصت" : isActive ? "شغّالة الآن…" : "لسّا ما جا دورها";

            return (
              <div
                key={i}
                className={`galaxy-orbit ${orbitClass} ${planetClass}`}
                style={{
                  width: `${orbit.size}%`,
                  animationDuration: `${orbit.dur}s`,
                  animationDelay: `${orbit.delay}s`,
                }}
              >
                <div
                  className="galaxy-planet-anchor"
                  style={{ animationDuration: `${orbit.dur}s`, animationDelay: `${orbit.delay}s` }}
                >
                  <div className="galaxy-planet" />
                  {isActive && (
                    <div className="galaxy-planet-label">{stage.title}</div>
                  )}
                  <div className="galaxy-planet-tip">
                    <div className="tip-title">{stage.title}</div>
                    <div className="tip-desc">{stage.desc}</div>
                    <div className={`tip-status ${isCompleted ? "tip-done" : isActive ? "tip-active" : ""}`}>{statusText}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="galaxy-status">
          {error ? (
            <div className="fade-in">
              <div className="galaxy-stage-name" style={{ color: "var(--error)" }}>حصل خطأ</div>
              <div className="galaxy-stage-desc">{error}</div>
              <button
                className="btn btn-primary"
                style={{ marginTop: "16px" }}
                onClick={() => {
                  setError(null);
                  setProcessing(true);
                  // Re-run from current step
                  (async () => {
                    for (let step = currentStep; step < API_STEPS.length; step++) {
                      setCurrentStep(step);
                      try {
                        await processStep(step);
                      } catch (err) {
                        console.error(`[processing] retry step ${step} failed:`, err);
                        setError(`خطأ في "${API_STEPS[step].title}": ${friendlyError(err.message)}`);
                        setProcessing(false);
                        return;
                      }
                    }
                    setProcessing(false);
                    setTimeout(() => router.push(`/editor/${projectId}`), 1500);
                  })();
                }}
              >
                إعادة المحاولة
              </button>
            </div>
          ) : waitingUpload ? (
            /* الرفع ما زال جارياً — بدأ في صفحة الرفع ويكمل هنا. */
            <div>
              <div className="galaxy-percent">{upload.progress}٪</div>
              <div className="galaxy-stage-name">جاري رفع الفيديو</div>
              <div className="galaxy-stage-desc">{upload.label || "تقدر تنتظر هنا — المعالجة تبدأ تلقائياً"}</div>
              <div style={{
                width: "min(280px, 70vw)", height: 4, margin: "14px auto 0",
                background: "rgba(255,255,255,0.1)", borderRadius: 999, overflow: "hidden",
              }}>
                <div style={{
                  width: `${upload.progress}%`, height: "100%", background: "#cbd5e1",
                  borderRadius: 999, transition: "width 0.3s ease",
                }} />
              </div>
            </div>
          ) : processing ? (
            <div>
              <div className="galaxy-percent">{percent}٪</div>
              <div className="galaxy-stage-name">{activeStage?.title}</div>
              <div className="galaxy-stage-desc">{activeStage?.desc}</div>
              {/* الوقت المتبقّي — يظهر بعد أول خطوة (لمّا يصير عندنا قياس فعلي) */}
              {fmtEta(eta) && (
                <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--text-tertiary)", direction: "rtl" }}>
                  المتبقّي {fmtEta(eta)}
                </div>
              )}
              {completedInfo.length > 0 && (
                <div className="galaxy-info-row">
                  {completedInfo.map((info, i) => (
                    <span key={i}>{info}</span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="fade-in">
              <div className="galaxy-percent">١٠٠٪</div>
              <div className="galaxy-stage-name">اكتملت المعالجة!</div>
              <div className="galaxy-stage-desc">جاري الانتقال للمحرر...</div>
              {stepResults[3] && (
                <div className="galaxy-info-row" style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "12px" }}>
                  <span>المدة الأصلية {formatDuration(stepResults[3]?.originalDuration)}</span>
                  <span>←</span>
                  <span style={{ color: "var(--text-primary)", fontWeight: 700 }}>المدة الجديدة {formatDuration(stepResults[3]?.totalDuration)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
