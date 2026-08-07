"use client";
// تحكّم مباشر بحجم/موضع اللقطة **على المعاينة نفسها** — نمط برامج تحرير الصور.
//
// لماذا: التحكم كان سلايدرات فوق التايم لاين — بعيدة عن الصورة، والمستخدم
// يسحب ويرفع عينه ليشوف الأثر. الآن: تختار لقطة بي رول/سبلت فيظهر إطار
// متقطّع على الفيديو بمقابض — تسحب من النص لتحريكها، ومن الزوايا لتكبيرها.
//
// المطابقة مع الرندر: الإطار يُرسم بنفس تحويل الطبقة حرفياً
//   transform: translate(ox%, oy%) scale(s) rotate(r)
// وهو نفس ما يكتبه src/lib/broll-layer.js على عنصر الميديا — فما تسحبه هنا
// هو ما يخرج في الفيديو النهائي.
//
// النسب: translate بالنسبة المئوية محسوبة على حجم العنصر نفسه، والعنصر يملأ
// الحاوية (100%) — فإزاحة بكسل واحد = (1 / عرض الحاوية) × 100 بالمئة.

import { useCallback, useEffect, useRef, useState } from "react";
import { SPLIT_TOP_PCT, SPLIT_TOP_SHIFT_PCT } from "@/lib/broll-layer";
import { notify } from "@/lib/notify";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const LIMITS = { scale: [0.2, 3], offset: [-100, 100] };

export default function ClipTransformOverlay({ project, setProject, projectId, pushMotionUndo }) {
  const [sel, setSel] = useState(null);           // { idx, type } أو null
  const boxRef = useRef(null);
  const dragRef = useRef(null);

  // التحديد يصل من التايم لاين عبر حدث (نفس قناة chat:select-clip الموجودة).
  useEffect(() => {
    const onSel = (e) => {
      const d = e.detail;
      setSel(d && Number.isInteger(d.idx) && (d.type === "broll" || d.type === "split")
        ? { idx: d.idx, type: d.type }
        : null);
    };
    const onClear = () => setSel(null);
    window.addEventListener("editor:transform-clip", onSel);
    window.addEventListener("editor:clear-selection", onClear);
    return () => {
      window.removeEventListener("editor:transform-clip", onSel);
      window.removeEventListener("editor:clear-selection", onClear);
    };
  }, []);

  const mc = sel ? project?.motionCodes?.[sel.idx] : null;
  const tf = mc?.transform || {};
  const scale = tf.scale ?? 1;
  const ox = tf.offsetX ?? 0;
  const oy = tf.offsetY ?? 0;
  const rot = tf.rotate ?? 0;

  // كتابة محلية فورية (المعاينة داخل iframe ما تتحدّث إلا بعد الحفظ، لكن
  // الإطار نفسه يتحرّك مع الإصبع فيبقى الإحساس مباشراً).
  const apply = useCallback((next) => {
    setProject((p) => {
      if (!p?.motionCodes?.[sel.idx]) return p;
      const codes = [...p.motionCodes];
      codes[sel.idx] = {
        ...codes[sel.idx],
        transform: { scale, offsetX: ox, offsetY: oy, rotate: rot, ...next },
      };
      return { ...p, motionCodes: codes };
    });
  }, [setProject, sel, scale, ox, oy, rot]);

  // الحفظ + ختم transformSavedAt (يجبر طبقة المعاينة تُعاد من القرص).
  const persist = useCallback(async (t) => {
    try {
      const r = await fetch("/api/project/update-broll", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, motionIndex: sel.idx, transform: t }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setProject((p) => {
        if (!p?.motionCodes?.[sel.idx]) return p;
        const codes = [...p.motionCodes];
        codes[sel.idx] = { ...codes[sel.idx], transform: t, transformSavedAt: Date.now() };
        return { ...p, motionCodes: codes };
      });
    } catch {
      notify.error("تعذّر حفظ الحجم — تأكد أن الخادم شغّال");
    }
  }, [projectId, sel, setProject]);

  const onPointerDown = (mode) => (e) => {
    if (e.button !== 0 || !boxRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    // لقطة تراجع **قبل** أول تغيير في السحبة — بلاها ينكسر Ctrl+Z بصمت
    // (قاعدة المشروع: أي مسار يعدّل motionCodes ينادي pushMotionUndo قبله).
    // مرّة واحدة لكل سحبة لا لكل حركة ماوس، وإلا امتلأ المكدّس بخطوات دقيقة.
    pushMotionUndo?.();
    const rect = boxRef.current.getBoundingClientRect();
    dragRef.current = {
      mode, startX: e.clientX, startY: e.clientY,
      w: rect.width, h: rect.height,
      base: { scale, offsetX: ox, offsetY: oy, rotate: rot },
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  useEffect(() => {
    if (!sel) return;
    const onMove = (e) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (d.mode === "move") {
        apply({
          offsetX: clamp(d.base.offsetX + (dx / d.w) * 100, ...LIMITS.offset),
          offsetY: clamp(d.base.offsetY + (dy / d.h) * 100, ...LIMITS.offset),
        });
      } else {
        // الزوايا: المسافة القطرية تكبّر/تصغّر حول المركز. الإشارة تعتمد على
        // الزاوية حتى يكون السحب للخارج = تكبير في الزوايا الأربع.
        const sx = d.mode.includes("e") ? 1 : -1;
        const sy = d.mode.includes("s") ? 1 : -1;
        const delta = ((dx * sx) / d.w + (dy * sy) / d.h) / 2;
        apply({ scale: clamp(+(d.base.scale + delta * 2).toFixed(3), ...LIMITS.scale) });
      }
    };
    const onUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      const cur = project?.motionCodes?.[sel.idx]?.transform;
      if (cur) persist(cur);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [sel, apply, persist, project]);

  if (!sel || !mc?.filename) return null;

  // السبلت يشغل النصف العلوي (مرفوعاً قليلاً) — الإطار يطابق منطقته تماماً.
  const isSplit = sel.type === "split";
  const frame = isSplit
    ? { top: `-${SPLIT_TOP_SHIFT_PCT}%`, left: 0, right: 0, height: `${SPLIT_TOP_PCT}%` }
    : { inset: 0 };

  const handle = (mode, style) => (
    <div
      key={mode}
      onPointerDown={onPointerDown(mode)}
      style={{
        position: "absolute", width: 16, height: 16, background: "#fff",
        border: "2px solid #6366f1", borderRadius: 3, cursor: `${mode}-resize`,
        boxShadow: "0 1px 4px rgba(0,0,0,0.5)", pointerEvents: "auto", ...style,
      }}
    />
  );

  return (
    // data-clip-transform: يقرأه حارس «الضغط خارج التحديد» في التايم لاين
    // فلا يُلغي تحديد الكليب أثناء السحب على المعاينة — وإلا اختفت المقابض
    // مع كل تعديل واضطرّ المستخدم يعيد الضغط على الكليب في كل مرّة.
    <div
      ref={boxRef}
      data-clip-transform="1"
      style={{ position: "absolute", ...frame, zIndex: 40, pointerEvents: "none", overflow: "hidden" }}
    >
      <div
        style={{
          position: "absolute", inset: 0,
          transform: `translate(${ox}%, ${oy}%) scale(${scale}) rotate(${rot}deg)`,
          transformOrigin: "center",
          border: "1.5px dashed rgba(99,102,241,0.95)",
          boxShadow: "0 0 0 9999px rgba(0,0,0,0.12)",
          pointerEvents: "none",
        }}
      >
        {/* منطقة السحب للتحريك — كل مساحة اللقطة */}
        <div
          onPointerDown={onPointerDown("move")}
          style={{ position: "absolute", inset: 0, cursor: "move", pointerEvents: "auto" }}
        />
        {handle("nw", { top: -8, left: -8 })}
        {handle("ne", { top: -8, right: -8 })}
        {handle("sw", { bottom: -8, left: -8 })}
        {handle("se", { bottom: -8, right: -8 })}
        <div style={{
          position: "absolute", top: 4, left: "50%", transform: "translateX(-50%)",
          background: "rgba(17,17,20,0.85)", color: "#c7d2fe", fontSize: 10, fontWeight: 700,
          padding: "2px 8px", borderRadius: 4, whiteSpace: "nowrap", pointerEvents: "none",
        }}>
          {(scale * 100).toFixed(0)}%
        </div>
      </div>
    </div>
  );
}
