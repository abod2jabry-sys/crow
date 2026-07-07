"use client";
// الواجهة الرئيسية = تصميم المستخدم (public/home.html عربي، public/home-en.html إنجليزي)
// معروضاً ملء الشاشة عبر iframe. التصميم صادر من «design composer» ويعيد بناء
// الـdocument داخله، فأي سكربت محقون داخله يُمسح. لذلك نربط التنقّل من **السياق
// الأب** هنا، وأيضاً:
//   - نكزة scroll/resize لإجبار البندلر على إكمال كشف/رندر العناصر داخل الإطار
//     (بعض تصاميم design-composer تبقى تحت الـthumbnail بلا هذه الأحداث).
//   - حارس: لو بقي الـthumbnail ظاهراً (لم يكتمل الرندر) أعد تحميل الإطار مرّة.
// زر اللغة يعيش هنا (خارج الـiframe) فلا يُمسح أبداً؛ التفضيل في localStorage.
import { useEffect, useRef, useState } from "react";

const LANG_KEY = "lang_pref";

export default function HomePage() {
  const iframeRef = useRef(null);
  const [lang, setLang] = useState(null); // null = لم يُحسم بعد (تفادي وميض اللغة الخطأ)

  // حسم اللغة الافتراضية: التفضيل المحفوظ، وإلا لغة المتصفح.
  useEffect(() => {
    let pref = null;
    try { pref = localStorage.getItem(LANG_KEY); } catch {}
    if (pref !== "ar" && pref !== "en") {
      pref = (navigator.language || "ar").toLowerCase().startsWith("ar") ? "ar" : "en";
    }
    setLang(pref);
  }, []);

  useEffect(() => {
    if (!lang) return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    let stopped = false;
    let reloaded = false;
    let ticks = 0;

    const onClick = (e) => {
      const el = e.target?.closest?.('button, a, [role="button"]');
      if (!el) return;
      const t = (el.innerText || el.textContent || "").trim();
      if (/ابدأ|ابدا|جرّب|جرب|start|try|get started/i.test(t)) {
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
  }, [lang]);

  const toggleLang = () => {
    const next = lang === "ar" ? "en" : "ar";
    try { localStorage.setItem(LANG_KEY, next); } catch {}
    setLang(next); // تغيير src يعيد التحميل، وeffect [lang] يعيد الربط والنكز والحارس
  };

  if (!lang) return <div style={{ position: "fixed", inset: 0, background: "#0a0a0b", zIndex: 1 }} />;

  return (
    <>
      {/* زر لغة ثابت أعلى — الأكسنت البرتقالي لهوية الهبوط */}
      <button
        onClick={toggleLang}
        aria-label={lang === "ar" ? "Switch to English" : "التبديل إلى العربية"}
        style={{
          position: "fixed", top: 62, insetInlineStart: 14, zIndex: 10000,
          padding: "7px 14px", borderRadius: 999,
          background: "rgba(16,16,18,0.9)", backdropFilter: "blur(8px)",
          border: "1px solid rgba(255,138,89,0.4)", color: "#ffd089",
          fontWeight: 700, fontSize: 13, cursor: "pointer",
        }}
      >
        {lang === "ar" ? "EN" : "ع"}
      </button>
      <iframe
        ref={iframeRef}
        src={lang === "ar" ? "/home.html" : "/home-en.html"}
        title={lang === "ar" ? "مونتاج — الصفحة الرئيسية" : "Montage — Home"}
        onLoad={() => {
          const f = iframeRef.current;
          const fire = () => { try { const w = f?.contentWindow; w?.dispatchEvent(new Event("resize")); w?.dispatchEvent(new Event("scroll")); } catch {} };
          fire(); setTimeout(fire, 200); setTimeout(fire, 800);
        }}
        style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: "none", zIndex: 1 }}
      />
    </>
  );
}
