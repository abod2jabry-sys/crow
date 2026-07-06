"use client";
// جولة تعليمية للمحرّر — زر دائري أسفل اليسار يفتح شرحاً تفاعلياً يُبرز
// كل عنصر مهم بإطار مضيء ويشرحه. مكوّن مستقل تماماً: يرسو على الكلاسات
// الموجودة ولا يلمس أي منطق تحرير. آمن — مجرد طبقة عرض فوق الصفحة.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const SEEN_KEY = "editor_tour_seen_v1";

// كل خطوة: العنصر المستهدف (CSS selector)، التبويب الذي يجب فتحه قبلها،
// العنوان، الشرح، وأين يظهر البالون بالنسبة للعنصر.
const STEPS = [
  {
    tab: null, selector: null, center: true,
    title: "جولة سريعة 👋",
    body: "خلّني أعرّفك على المحرّر بأهم ٧ محطات. تقدر تتخطاها أي وقت، وترجّعها من الزر ⓘ أسفل اليسار.",
  },
  {
    tab: null, selector: ".icon-bar", side: "left",
    title: "التبويبات",
    body: "من هنا تتنقّل بين أدوات التحرير: التفريغ والقص، اللقطات، الموشن، الهوك، الإعدادات، والتصدير. كل أيقونة تفتح لوحتها.",
  },
  {
    tab: "transcript", selector: ".left-panel", side: "left",
    title: "القص الذكي ✂️",
    body: "هذا نص الفيديو بعد التفريغ. كل جملة إمّا «مُبقاة» أو «محذوفة». اضغط أي كلمة لتحديدها للحذف، أو بدّل حالة الجملة كاملة من زر «مبقى/حذف». الأداة قصّت التكرارات والسكتات تلقائياً — وهنا تراجعها.",
  },
  {
    tab: "transcript", selector: ".left-panel-body", side: "left",
    title: "طريقتان للعرض",
    body: "«قائمة» تعرض كل جملة كبطاقة مع وقتها وزر حذفها. «فقرة تفاعلية» تعرض النص متصلاً — اضغط كلمة لمسحها مباشرة. ابحث في التفريغ من خانة البحث بالأعلى.",
  },
  {
    tab: null, selector: ".editor-center", side: "right",
    title: "المعاينة الحية 🎬",
    body: "هنا تشوف الفيديو بكل الطبقات (كابشن، موشن، لقطات، هوك) قبل التصدير — نفس ما بيطلع بالضبط. شغّل/أوقف وتنقّل بالزمن.",
  },
  {
    tab: null, selector: ".timeline-container", side: "top",
    title: "الخط الزمني",
    body: "شريط المقاطع. اسحب أي مقطع، احذفه، أو اضغطه لتعديل بدايته ونهايته بدقة. المقاطع المحذوفة تختفي من الناتج.",
  },
  {
    tab: null, selector: "[data-tour='chat']", side: "left",
    title: "مساعد AI ⚡",
    body: "اطلب أي تعديل بالكلام: «احذف الفراغات»، «بدّل هاللقطة»، «كبّر الخط». المساعد ينفّذ لك بدل ما تدوّر الخانة بنفسك.",
  },
  {
    tab: "export", selector: ".left-panel", side: "left",
    title: "التصدير 📤",
    body: "لمّا تخلص، افتح تبويب التصدير واطلب الفيديو النهائي. ينبني بنفس المعاينة تماماً وينزّل عندك. بالتوفيق!",
  },
];

export default function EditorTour({ onGoToTab }) {
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState(null);
  const rafRef = useRef(0);

  const step = STEPS[i];

  // فتح تلقائي أول زيارة.
  useEffect(() => {
    try {
      if (!localStorage.getItem(SEEN_KEY)) {
        const t = setTimeout(() => setOpen(true), 900);
        return () => clearTimeout(t);
      }
    } catch {}
  }, []);

  const measure = useCallback(() => {
    if (!step?.selector) { setRect(null); return; }
    const el = document.querySelector(step.selector);
    if (!el) { setRect(null); return; }
    const r = el.getBoundingClientRect();
    setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, [step]);

  // عند كل خطوة: افتح تبويبها (إن لزم) ثم قِس العنصر بعد ما يظهر.
  useLayoutEffect(() => {
    if (!open) return;
    if (step?.tab && onGoToTab) onGoToTab(step.tab);
    // نقيس بعد إطارين ليكتمل فتح اللوحة/الانتقال.
    let n = 0;
    const tick = () => {
      measure();
      if (++n < 8) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [open, i, step, onGoToTab, measure]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open, measure]);

  function close() {
    setOpen(false);
    setI(0);
    try { localStorage.setItem(SEEN_KEY, "1"); } catch {}
  }
  function next() { i < STEPS.length - 1 ? setI(i + 1) : close(); }
  function prev() { if (i > 0) setI(i - 1); }

  // موضع البالون بالنسبة للعنصر المُبرز.
  const PAD = 8;
  const tipStyle = computeTipPosition(rect, step, PAD);

  return (
    <>
      {/* الزر الدائري — أسفل اليسار، ثابت */}
      <button
        onClick={() => { setI(0); setOpen(true); }}
        title="جولة تعليمية"
        aria-label="جولة تعليمية"
        style={{
          position: "fixed", bottom: 18, left: 18, zIndex: 100000,
          width: 46, height: 46, borderRadius: "50%",
          background: "rgba(16,16,20,0.92)", backdropFilter: "blur(8px)",
          border: "1px solid rgba(203,213,225,0.4)", color: "#e5e7eb",
          fontSize: 20, cursor: "pointer", display: "flex",
          alignItems: "center", justifyContent: "center",
          boxShadow: "0 6px 22px rgba(0,0,0,0.5)",
        }}
      >
        ⓘ
      </button>

      {open && (
        <div style={{ position: "fixed", inset: 0, zIndex: 100001 }}>
          {/* ستارة معتمة: عنصر مُبرز = فتحة عبر box-shadow ضخم؛ بلا عنصر = ستارة كاملة */}
          {rect ? (
            <div
              style={{
                position: "fixed",
                top: rect.top - PAD, left: rect.left - PAD,
                width: rect.width + PAD * 2, height: rect.height + PAD * 2,
                borderRadius: 12, pointerEvents: "none", zIndex: 100002,
                boxShadow: "0 0 0 9999px rgba(0,0,0,0.72), 0 0 0 2px rgba(203,213,225,0.9), 0 0 26px 4px rgba(203,213,225,0.55)",
                transition: "all 0.25s cubic-bezier(0.4,0,0.2,1)",
              }}
            />
          ) : (
            <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.72)", zIndex: 100002 }} />
          )}

          {/* منطقة إغلاق بالضغط على الخلفية */}
          <div style={{ position: "fixed", inset: 0 }} onClick={close} />

          {/* بالون الشرح */}
          <div
            className="fade-in-up"
            style={{
              position: "fixed", ...tipStyle, zIndex: 100003,
              width: "min(340px, 88vw)", padding: "16px 18px",
              background: "var(--bg-secondary, #121214)",
              border: "1px solid rgba(203,213,225,0.3)", borderRadius: 14,
              boxShadow: "0 12px 40px rgba(0,0,0,0.6)", color: "var(--text-primary, #f8fafc)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 8 }}>{step.title}</div>
            <div style={{ fontSize: 13.5, lineHeight: 1.85, color: "var(--text-secondary, #cbd5e1)" }}>{step.body}</div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 16, gap: 8 }}>
              <button
                onClick={close}
                style={{ background: "none", border: "none", color: "var(--text-tertiary, #64748b)", fontSize: 12.5, cursor: "pointer", fontFamily: "inherit" }}
              >تخطّي</button>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 11.5, color: "var(--text-tertiary, #64748b)" }}>{i + 1}/{STEPS.length}</span>
                {i > 0 && (
                  <button className="btn btn-sm" onClick={prev}
                    style={{ padding: "5px 12px", fontSize: 12.5 }}>السابق</button>
                )}
                <button className="btn btn-sm btn-primary" onClick={next}
                  style={{ padding: "5px 14px", fontSize: 12.5 }}>
                  {i === STEPS.length - 1 ? "تمّ" : "التالي"}
                </button>
              </div>
            </div>

            {/* نقاط التقدّم */}
            <div style={{ display: "flex", gap: 5, justifyContent: "center", marginTop: 12 }}>
              {STEPS.map((_, k) => (
                <span key={k} style={{
                  width: k === i ? 16 : 6, height: 6, borderRadius: 999,
                  background: k === i ? "var(--text-secondary, #cbd5e1)" : "rgba(203,213,225,0.25)",
                  transition: "all 0.2s",
                }} />
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// يحسب موضع البالون قرب العنصر مع البقاء داخل الشاشة.
function computeTipPosition(rect, step, PAD) {
  if (!rect || step?.center) {
    return { top: "50%", left: "50%", transform: "translate(-50%, -50%)" };
  }
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const TIP_W = Math.min(340, vw * 0.88);
  const GAP = 18;
  let top, left;

  if (step.side === "left") {
    left = rect.left - PAD - GAP - TIP_W;
    top = rect.top;
    if (left < 12) left = rect.left + rect.width + PAD + GAP; // ما يكفي يسار → يمين
  } else if (step.side === "right") {
    left = rect.left + rect.width + PAD + GAP;
    top = rect.top;
    if (left + TIP_W > vw - 12) left = rect.left - PAD - GAP - TIP_W;
  } else if (step.side === "top") {
    left = rect.left + rect.width / 2 - TIP_W / 2;
    top = rect.top - PAD - GAP - 190;
    if (top < 12) top = rect.top + rect.height + PAD + GAP;
  } else {
    left = rect.left;
    top = rect.top + rect.height + PAD + GAP;
  }

  left = Math.max(12, Math.min(left, vw - TIP_W - 12));
  top = Math.max(12, Math.min(top, vh - 220));
  return { top, left };
}
