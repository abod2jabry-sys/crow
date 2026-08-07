"use client";
import { useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";

// قائمة منبثقة على جنب الصف عند مرور الماوس (بدل أكورديون بسهم يخفي المحتوى).
// تُرسم عبر portal بموضع fixed لأن اللوحة اليسرى overflow:hidden فتقصّ أي عنصر
// يمتد خارجها. الاستخدام: بلور/زوم/شعار/أيقونات — التخصيص يظهر جنب الخانة لا تحتها.
//
//   trigger : JSX الصف الظاهر دائماً (يحمل onMouseEnter للفتح).
//   children: جسم القائمة المنبثقة.
//   active  : هل يُسمح بالفتح (مثلاً بعد تفعيل التوغل / وجود شعار).
//   side    : "left" | "right" — اتجاه الظهور بالنسبة للصف.
export default function HoverFlyout({
  trigger, children, active = true, side = "left",
  width = 260, gap = 10, title, icon, accent = "var(--accent)",
  rowStyle = {}, closeDelay = 160,
}) {
  const rowRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState(null);
  const timer = useRef(null);

  const cancelClose = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const openFly = () => {
    if (!active) return;
    cancelClose();
    const r = rowRef.current?.getBoundingClientRect();
    if (r) { setRect({ top: r.top, left: r.left, right: r.right, bottom: r.bottom }); setOpen(true); }
  };
  const scheduleClose = () => { cancelClose(); timer.current = setTimeout(() => setOpen(false), closeDelay); };
  useEffect(() => () => cancelClose(), []);

  // موضع القائمة: يسار الصف افتراضياً؛ لو ما فيه مكان نقلبها للجهة الأخرى.
  //
  // الارتفاع كان `min(rect.top, vh - 260)` — رقم ٢٦٠ ثابت يفترض أن كل قائمة
  // بهذا الطول. القوائم الطويلة (تخصيص الأيقونات مثلاً) تتجاوزه، فيبدأ الجزء
  // السفلي تحت حافة الشاشة ولا يمكن الوصول له — حتى مع overflow الداخلي، لأن
  // الحاوية نفسها خرجت من الشاشة.
  // الآن: نحسب المتاح فعلياً ونشتقّ منه maxHeight والموضع معاً.
  let flyLeft = 0, flyTop = 0, flyMaxH = "72vh";
  if (rect && typeof window !== "undefined") {
    const vw = window.innerWidth, vh = window.innerHeight;
    if (side === "right") {
      flyLeft = rect.right + gap;
      if (flyLeft + width > vw - 8) flyLeft = Math.max(8, rect.left - width - gap);
    } else {
      flyLeft = rect.left - width - gap;
      if (flyLeft < 8) flyLeft = Math.min(rect.right + gap, vw - width - 8);
    }
    // أقصى ارتفاع = الأصغر بين ٧٢٪ من الشاشة والمساحة الحقيقية المتاحة.
    const maxH = Math.min(Math.round(vh * 0.72), vh - 16);
    flyMaxH = maxH + "px";
    // ثم نثبّت الأعلى بحيث لا يتجاوز أسفلُها حافةَ الشاشة أبداً.
    flyTop = Math.max(8, Math.min(rect.top, vh - maxH - 8));
  }

  return (
    <div
      ref={rowRef}
      onMouseEnter={openFly}
      onMouseLeave={scheduleClose}
      style={{ position: "relative", ...rowStyle }}
    >
      {trigger}
      {open && active && rect && typeof document !== "undefined" && createPortal(
        <div
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          style={{
            position: "fixed", top: flyTop, left: flyLeft, width,
            maxHeight: flyMaxH, overflowY: "auto", overscrollBehavior: "contain", zIndex: 9999,
            background: "var(--bg-secondary, #14141c)",
            border: `1px solid ${accent}66`, borderRadius: "10px",
            boxShadow: "0 12px 40px rgba(0,0,0,0.55)", padding: "12px",
            animation: "panelSlideIn 0.15s ease-out",
          }}
        >
          {title && (
            <div style={{ fontSize: "12px", fontWeight: 700, color: accent, marginBottom: "8px", display: "flex", alignItems: "center", gap: "6px" }}>
              {icon && <span>{icon}</span>}<span>{title}</span>
            </div>
          )}
          {children}
        </div>,
        document.body
      )}
    </div>
  );
}
