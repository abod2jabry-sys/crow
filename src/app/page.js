"use client";
// الواجهة الرئيسية = تصميم المستخدم (public/home.html) معروضاً ملء الشاشة عبر
// iframe. التصميم صادر من «design composer» ويعيد بناء الـdocument داخله، فأي
// سكربت محقون داخله يُمسح. لذلك نربط التنقّل من **السياق الأب** هنا، وأيضاً:
//   - نكزة scroll/resize لإجبار البندلر على إكمال كشف/رندر العناصر داخل الإطار
//     (بعض تصاميم design-composer تبقى تحت الـthumbnail بلا هذه الأحداث).
//   - حارس: لو بقي الـthumbnail ظاهراً (لم يكتمل الرندر) أعد تحميل الإطار مرّة.
import { useEffect, useRef } from "react";

export default function HomePage() {
  const iframeRef = useRef(null);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let stopped = false;
    let reloaded = false;
    let ticks = 0;

    const onClick = (e) => {
      const el = e.target?.closest?.('button, a, [role="button"]');
      if (!el) return;
      const t = (el.innerText || el.textContent || "").trim();
      if (/ابدأ|ابدا|جرّب|جرب/.test(t)) {
        e.preventDefault();
        e.stopPropagation();
        window.location.href = "/projects";
      }
    };

    // ربط التنقّل (يُعاد لو أعاد البندلر بناء الـdocument) + نكزة الكشف.
    const attach = () => {
      try {
        const doc = iframe.contentDocument;
        if (doc && !doc.__navBound) {
          doc.__navBound = true;
          doc.addEventListener("click", onClick, true);
        }
      } catch { /* same-origin؛ تجاهل سباق التحميل */ }
    };
    const nudge = () => {
      try {
        const w = iframe.contentWindow;
        w?.dispatchEvent(new Event("resize"));
        w?.dispatchEvent(new Event("scroll"));
      } catch {}
    };
    // حارس: thumbnail البندلر ما زال ظاهراً بعد ~4.5s ⇒ الرندر علق ⇒ أعد التحميل مرّة.
    const watchdog = () => {
      try {
        const doc = iframe.contentDocument;
        const thumb = doc?.getElementById("__bundler_thumbnail");
        if (thumb && thumb.offsetParent !== null && !reloaded) {
          reloaded = true;
          iframe.contentWindow.location.reload();
        }
      } catch {}
    };

    const id = setInterval(() => {
      if (stopped) return;
      attach();
      if (ticks < 14) nudge(); // نكز أول ~7s فقط
      ticks++;
    }, 500);
    attach();
    const wd = setTimeout(() => { if (!stopped) watchdog(); }, 4500);

    return () => { stopped = true; clearInterval(id); clearTimeout(wd); };
  }, []);

  return (
    <iframe
      ref={iframeRef}
      src="/home.html"
      title="مونتاج — الصفحة الرئيسية"
      onLoad={() => {
        const f = iframeRef.current;
        const fire = () => { try { const w = f?.contentWindow; w?.dispatchEvent(new Event("resize")); w?.dispatchEvent(new Event("scroll")); } catch {} };
        fire(); setTimeout(fire, 200); setTimeout(fire, 800);
      }}
      style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: "none", zIndex: 1 }}
    />
  );
}
