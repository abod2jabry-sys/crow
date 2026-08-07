"use client";
// فاصل قابل للسحب بين أقسام المحرّر (اللوحة الجانبية · الشات · الفيديو/التايم لاين).
//
//   axis="x" → فاصل عمودي يغيّر **العرض**   · axis="y" → فاصل أفقي يغيّر **الارتفاع**
//   target   → مُحدِّد CSS للقسم الذي يتغيّر حجمه. **الاتجاه يُحسب تلقائياً** عند
//              بدء السحب بمقارنة موضع القسم بموضع الفاصل، فيمشي الحجم دائماً مع
//              حركة الماوس. (الحساب اليدوي كان يخطئ: الصفحة `dir="rtl"` مع
//              `flex-direction: row-reverse` يلغيان بعضهما، فينقلب ترتيب الأقسام
//              عكس المتوقّع — وظهر فعلياً كسحب معاكس للماوس في الشات.)
//   dir      → احتياطي فقط لو تعذّر القياس.
//
// السحب يُدار على مستوى **window** (لا على العنصر) — نفس درس سحب الكليبات: لو
// خرج المؤشّر من الفاصل أثناء السحب يتجمّد. ودبل-كليك يرجّع الحجم الافتراضي.
//
// **Pointer Events لا Mouse Events**: واجهة واحدة تغطي الماوس واللمس والقلم.
// سلوك الماوس مطابق تماماً للسابق (المتصفح يطلق pointer* لكل مدخل)، والفرق
// الوحيد أن الفاصل صار يشتغل بالإصبع على الآيباد بدل ما تسكرول الصفحة.
import { useEffect, useRef, useState } from "react";

export default function ResizeHandle({
  axis = "x", dir = 1, target, value, min = 100, max = 900,
  onChange, onDone, defaultValue, title,
}) {
  const [dragging, setDragging] = useState(false);
  const drag = useRef({ start: 0, base: 0 });

  useEffect(() => {
    if (!dragging) return;
    const move = (e) => {
      const cur = axis === "x" ? e.clientX : e.clientY;
      const delta = (cur - drag.current.start) * drag.current.dir;
      onChange(Math.max(min, Math.min(max, drag.current.base + delta)));
    };
    const up = () => { setDragging(false); onDone?.(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    // pointercancel: يطلقه النظام لو خطف الإصبع (مكالمة/إيماءة نظام) — بدونه
    // يبقى الفاصل "ماسكاً" السحب للأبد على اللمس.
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging, axis, dir, min, max, onChange, onDone]);

  // مؤشّر السحب + منع تحديد النص أثناء السحب (يشمل كل الصفحة، لا الفاصل وحده).
  useEffect(() => {
    if (!dragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [dragging, axis]);

  return (
    <div
      className={`resize-handle resize-${axis}${dragging ? " dragging" : ""}`}
      title={title || "اسحب لتغيير الحجم · دبل-كليك للحجم الافتراضي"}
      onPointerDown={(e) => {
        if (e.button != null && e.button > 0) return; // زر يمين/أوسط: تجاهل (كما كان)
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        // اتجاه التوسيع = جهة القسم بالنسبة للفاصل. القسم على اليسار/فوق ⇒ السحب
        // في الاتجاه الموجب يوسّعه، والعكس صحيح. يُقاس لحظة السحب فيصحّ مهما كان
        // ترتيب الفلكس/الاتجاه (rtl/row-reverse).
        let d = dir;
        const el = target ? document.querySelector(target) : null;
        const hb = e.currentTarget.getBoundingClientRect();
        if (el) {
          const tb = el.getBoundingClientRect();
          const tMid = axis === "x" ? (tb.left + tb.right) / 2 : (tb.top + tb.bottom) / 2;
          const hMid = axis === "x" ? (hb.left + hb.right) / 2 : (hb.top + hb.bottom) / 2;
          if (Math.abs(tMid - hMid) >= 1) d = tMid < hMid ? 1 : -1; // وإلا نُبقي الاحتياطي
        }
        drag.current = { start: axis === "x" ? e.clientX : e.clientY, base: value, dir: d };
        setDragging(true);
      }}
      onDoubleClick={() => {
        // null قيمة صالحة (= ارتفاع تلقائي)؛ undefined فقط يعني «بلا إرجاع».
        if (defaultValue === undefined) return;
        onChange(defaultValue);
        onDone?.();
      }}
    />
  );
}
