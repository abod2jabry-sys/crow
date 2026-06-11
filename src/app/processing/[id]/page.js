"use client";
import { useState, useEffect, useCallback, use } from "react";
import { useRouter } from "next/navigation";

const STEPS = [
  { id: 0, title: "تحليل وتجهيز", desc: "فحص الفيديو + استخراج الصوت + كشف السكتات", icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg> },
  { id: 1, title: "تفريغ النص", desc: "تحويل الكلام لنص", icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg> },
  { id: 2, title: "كشف التكرارات", desc: "تحليل ذكي وحذف التكرار", icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg> },
  { id: 3, title: "بناء السقمنتات", desc: "تحديد أجزاء الفيديو النهائية", icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><line x1="20" y1="4" x2="8.12" y2="15.88"></line><line x1="14.47" y1="14.48" x2="20" y2="20"></line><line x1="8.12" y1="8.12" x2="12" y2="12"></line></svg> },
  { id: 4, title: "كابشن + معاينة", desc: "تقسيم النص لأسطر", icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg> },
  { id: 5, title: "عناوين + موشن + بي رول", desc: "اقتراح وبناء كل العناصر البصرية", icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"></path></svg> },
];

export default function ProcessingPage({ params }) {
  const { id: projectId } = use(params);
  const [currentStep, setCurrentStep] = useState(0);
  const [stepResults, setStepResults] = useState({});
  const [error, setError] = useState(null);
  const [processing, setProcessing] = useState(true);
  const router = useRouter();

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

  useEffect(() => {
    let cancelled = false;

    async function runPipeline() {
      for (let step = 0; step < STEPS.length; step++) {
        if (cancelled) break;
        setCurrentStep(step);

        try {
          await processStep(step);
        } catch (err) {
          setError(`خطأ في "${STEPS[step].title}": ${err.message}`);
          setProcessing(false);
          return;
        }
      }

      if (!cancelled) {
        setProcessing(false);
        // Navigate to editor after short delay
        setTimeout(() => {
          router.push(`/editor/${projectId}`);
        }, 1500);
      }
    }

    runPipeline();
    return () => { cancelled = true; };
  }, [projectId, processStep, router]);

  const formatDuration = (sec) => {
    if (!sec) return "--:--";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  return (
    <div className="processing-page page-enter">
      <style>{`
        .processing-layout {
          display: flex;
          width: 100%;
          max-width: 1200px;
          gap: 32px;
          direction: rtl;
        }
        .processing-sidebar {
          flex: 1;
          display: flex;
          flex-direction: column;
        }
        .processing-video-container {
          flex: 1;
          background: rgba(0,0,0,0.5);
          border-radius: 16px;
          border: 1px solid rgba(255,255,255,0.05);
          overflow: hidden;
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          min-height: 400px;
        }
        .processing-video {
          width: 100%;
          height: 100%;
          object-fit: contain;
          opacity: 0.8;
        }
        .scan-line {
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background: linear-gradient(to bottom, rgba(52, 211, 153, 0) 0%, rgba(52, 211, 153, 0.4) 50%, rgba(52, 211, 153, 0) 100%);
          animation: scan 1.5s linear infinite;
          pointer-events: none;
          box-shadow: 0 0 30px rgba(52, 211, 153, 0.3);
          transform-origin: top;
        }
        @keyframes scan {
          0% { transform: translateY(-100%); }
          100% { transform: translateY(100%); }
        }
        @media (max-width: 900px) {
          .processing-layout {
            flex-direction: column-reverse;
          }
          .processing-video-container {
            min-height: 300px;
          }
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

      <div className="processing-layout">
        {/* Right Section: Video Player with Scanline */}
        <div className="processing-video-container">
          <video 
            className="processing-video" 
            src={`/api/video?id=${projectId}&original=true`} 
            muted 
            playsInline 
            loop 
            autoPlay 
          />
          {processing && !error && <div className="scan-line" style={{ height: '2px', background: '#34d399' }}></div>}
        </div>

        {/* Left Section: Details */}
        <div className="processing-sidebar">
          <div className="processing-card" style={{ height: '100%', maxWidth: '100%' }}>
            <div className="processing-header">
              <h1>{processing ? "جاري المعالجة..." : error ? "حصل خطأ" : "اكتملت المعالجة!"}</h1>
              <p style={{ color: "var(--text-tertiary)" }}>
                {processing
                  ? "الذكاء الاصطناعي يحلل الفيديو — هذا يأخذ دقيقة أو دقيقتين"
                  : error
                  ? error
                  : "جاري الانتقال للمحرر..."}
              </p>
            </div>

            {/* Progress bar */}
            <div className="progress-bar" style={{ marginBottom: "24px" }}>
              <div
                className="progress-bar-fill"
                style={{ width: `${((currentStep + (processing ? 0.5 : 1)) / STEPS.length) * 100}%` }}
              />
            </div>

            {/* Steps */}
            <div className="steps-container">
              {STEPS.map((step) => {
                const isCompleted = stepResults[step.id] !== undefined;
                const isActive = currentStep === step.id && processing;
                const isPending = step.id > currentStep;

                return (
                  <div
                    key={step.id}
                    className={`step-item ${isCompleted ? "completed" : isActive ? "active" : "pending"}`}
                  >
                    <div className="step-number" style={{ color: isCompleted ? "var(--success)" : isActive ? "var(--accent)" : "var(--text-tertiary)", opacity: isPending ? 0.4 : 1 }}>
                      {isCompleted ? (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : isActive ? (
                        <div className="spinner" style={{ width: "16px", height: "16px", borderWidth: "2px" }} />
                      ) : (
                        <span style={{ fontSize: '12px', fontWeight: 'bold' }}>{step.id + 1}</span>
                      )}
                    </div>
                    <div className="step-info" style={{ opacity: isPending ? 0.6 : 1 }}>
                      <div className="step-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ opacity: 0.8, display: 'flex' }}>{step.icon}</span>
                        {step.title}
                      </div>
                      <div className="step-desc">{step.desc}</div>
                    </div>

                    {/* Step result info */}
                    {isCompleted && stepResults[step.id] && (
                      <div style={{ fontSize: "var(--font-xs)", color: "var(--success)" }}>
                        {step.id === 0 && stepResults[0]?.videoInfo && (
                          <span>{stepResults[0].videoInfo.width}×{stepResults[0].videoInfo.height} · {formatDuration(stepResults[0].videoInfo.duration)} · {stepResults[0]?.silencesCount || 0} سكتة</span>
                        )}
                        {step.id === 1 && <span>{stepResults[1]?.count} بلوك</span>}
                        {step.id === 4 && <span>{stepResults[4]?.count} سطر كابشن</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Error retry */}
            {error && (
              <div style={{ textAlign: "center", marginTop: "24px" }}>
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    setError(null);
                    setProcessing(true);
                    // Re-run from current step
                    (async () => {
                      for (let step = currentStep; step < STEPS.length; step++) {
                        setCurrentStep(step);
                        try {
                          await processStep(step);
                        } catch (err) {
                          setError(`خطأ في "${STEPS[step].title}": ${err.message}`);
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
            )}

            {/* Stats after completion */}
            {!processing && !error && stepResults[3] && (
              <div className="fade-in" style={{
                marginTop: "24px",
                padding: "16px",
                background: "var(--success-bg)",
                borderRadius: "var(--radius-md)",
                border: "1px solid rgba(52, 211, 153, 0.2)",
              }}>
                <div style={{ display: "flex", justifyContent: "space-around", textAlign: "center" }}>
                  <div>
                    <div style={{ fontSize: "var(--font-2xl)", fontWeight: 700, color: "var(--success)" }}>
                      {formatDuration(stepResults[3]?.originalDuration)}
                    </div>
                    <div style={{ fontSize: "var(--font-xs)", color: "var(--text-secondary)" }}>المدة الأصلية</div>
                  </div>
                  <div style={{ fontSize: "var(--font-2xl)", color: "var(--text-tertiary)", alignSelf: "center" }}>→</div>
                  <div>
                    <div style={{ fontSize: "var(--font-2xl)", fontWeight: 700, color: "var(--accent)" }}>
                      {formatDuration(stepResults[3]?.totalDuration)}
                    </div>
                    <div style={{ fontSize: "var(--font-xs)", color: "var(--text-secondary)" }}>المدة الجديدة</div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
