"use client";
// صفحة الهبوط — المقاربة B: إعادة بناء تصميم design-composer كصفحة React أصلية
// بنفس الملامح (ثيم داكن #0a0a0b + أكسنت برتقالي ffd089→ff7a59) مع:
//   - حركة ٣دي مع السكرول: reveal بعمق rotateX + parallax لتوهّجات الخلفية وكرت المحرّر.
//   - تفاعل الماوس: توهّج يتبع المؤشر + إمالة ٣دي للكروت + مغناطيسية أزرار CTA.
//   - لغتان (عربي/إنجليزي) من قاموس واحد src/lib/landing-i18n.js وزر تبديل في النافبار.
// كل الحركة تحترم prefers-reduced-motion. النسخة القديمة (iframe + public/home.html)
// محفوظة في git وpublic كنسخة احتياطية.
import { useEffect, useRef, useState } from "react";
import LogoMark from "./components/LogoMark";
import { LANDING } from "@/lib/landing-i18n";
import DotField from "@/components/DotField/DotField";

const LANG_KEY = "lang_pref";
const PLEX_MONO_URL = "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&display=swap";

const CSS = `
  nav.navbar { display: none; } /* نافبار الموقع العام — الهبوط له نافباره الخاص */
  html { scroll-behavior: smooth; }
  .ln-root { position:relative; min-height:100vh; background:#0a0a0b; color:#f3f2ef; overflow-x:hidden;
    font-family:'IBM Plex Sans Arabic',system-ui,-apple-system,sans-serif; -webkit-font-smoothing:antialiased;
    --accent:#ffd089; --accent-2:#ff7a59; --glow-rgb:255,122,89; }
  .ln-root ::selection { background:#ff7a59; color:#0a0a0b; }
  .ln-root a { color:inherit; }
  .ln-mono { font-family:'IBM Plex Mono',monospace; }

  @keyframes ln-marquee  { from { transform:translateX(0); }    to { transform:translateX(-50%); } }
  @keyframes ln-marqueeR { from { transform:translateX(-50%); } to { transform:translateX(0); } }
  @keyframes ln-glowDrift { 0%{ transform:translate(0,0) scale(1);} 50%{ transform:translate(4%,-3%) scale(1.08);} 100%{ transform:translate(0,0) scale(1);} }
  @keyframes ln-playhead { 0%{ left:6%;} 50%{ left:82%;} 100%{ left:6%;} }

  /* ظهور تدريجي بعمق ٣دي مع السكرول */
  .ln-reveal { opacity:0; transform:perspective(900px) rotateX(7deg) translateY(30px) scale(.985); transform-origin:50% 100%;
    transition:opacity .8s cubic-bezier(.2,.7,.2,1), transform .8s cubic-bezier(.2,.7,.2,1); will-change:opacity,transform; }
  .ln-reveal.is-in { opacity:1; transform:none; }

  /* نافبار الهبوط */
  .ln-nav { position:fixed; top:0; right:0; left:0; z-index:50; display:flex; align-items:center; justify-content:space-between;
    gap:24px; padding:15px clamp(18px,5vw,56px); border-bottom:1px solid transparent;
    transition:background .3s ease, border-color .3s ease, backdrop-filter .3s ease; }
  .ln-nav.is-scrolled { background:rgba(10,10,11,0.72); border-bottom-color:rgba(255,255,255,0.08);
    backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px); }
  .ln-navlinks { display:flex; align-items:center; gap:clamp(14px,2vw,30px); font-size:15px; color:#9a9aa2; }
  .ln-navlinks a { text-decoration:none; transition:color .2s; }
  .ln-navlinks a:hover { color:#f3f2ef; }
  @media (max-width:760px){ .ln-navlinks { display:none; } }

  /* أزرار */
  .ln-btn-grad { display:inline-flex; align-items:center; justify-content:center; gap:8px; border-radius:13px;
    background:linear-gradient(135deg, var(--accent), var(--accent-2)); color:#0a0a0b; font-weight:600; text-decoration:none;
    box-shadow:0 16px 40px -12px rgba(var(--glow-rgb),0.6); transition:transform .25s, box-shadow .25s; border:none; cursor:pointer; }
  .ln-btn-grad:hover { box-shadow:0 24px 52px -12px rgba(var(--glow-rgb),0.78); }
  .ln-btn-ghost { display:inline-flex; align-items:center; justify-content:center; gap:8px; border-radius:13px;
    background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.14); color:#f3f2ef; font-weight:500; text-decoration:none;
    transition:background .25s, border-color .25s, transform .25s; cursor:pointer; }
  .ln-btn-ghost:hover { background:rgba(255,255,255,0.08); border-color:rgba(255,255,255,0.28); }
  .ln-magnet { will-change:transform; transition:transform .25s cubic-bezier(.2,.7,.2,1); }

  /* كروت قابلة للإمالة نحو المؤشر */
  .ln-tilt { will-change:transform; transition:transform .35s cubic-bezier(.2,.7,.2,1); transform-style:preserve-3d; height:100%; }

  .ln-card { position:relative; padding:30px; border:1px solid rgba(255,255,255,0.08); border-radius:18px;
    background:linear-gradient(180deg, rgba(20,20,23,0.6), rgba(14,14,16,0.6)); overflow:hidden; }
  .ln-feature { padding:28px; border:1px solid rgba(255,255,255,0.08); border-radius:18px; background:rgba(18,18,21,0.5);
    transition:border-color .3s, background .3s; }
  .ln-feature:hover { border-color:rgba(var(--glow-rgb),0.35); background:rgba(22,22,26,0.7); }

  .ln-marquee-row { display:flex; gap:18px; width:max-content; }
  .ln-marquee-row:hover { animation-play-state:paused !important; }
  .ln-vcard { position:relative; flex:none; width:190px; aspect-ratio:9/16; border-radius:16px; overflow:hidden;
    border:1px solid rgba(255,255,255,0.08); background:#121214; box-shadow:0 22px 54px -26px rgba(0,0,0,0.75);
    transition:transform .4s cubic-bezier(.2,.7,.2,1), box-shadow .4s; }
  .ln-vcard:hover { transform:translateY(-9px) scale(1.02); box-shadow:0 32px 72px -26px rgba(0,0,0,0.88); }

  .ln-flink { text-decoration:none; transition:color .2s; }
  .ln-flink:hover { color:#f3f2ef; }

  .ln-kicker { display:inline-flex; align-items:center; gap:9px; font-size:13.5px; font-weight:600; color:var(--accent); margin-bottom:18px; }
  .ln-kicker::before { content:""; width:18px; height:1px; background:var(--accent); }
  .ln-h2 { margin:0; font-size:clamp(2rem,4.2vw,3.2rem); font-weight:700; line-height:1.2; }
  .ln-secsub { margin:18px 0 0; color:#9a9aa2; font-size:1.12rem; line-height:1.7; }

  /* توهّج يتبع المؤشر */
  .ln-cursor-glow { position:fixed; inset:0; pointer-events:none; z-index:3; opacity:0; transition:opacity .5s;
    background:radial-gradient(560px circle at var(--mx,-600px) var(--my,-600px), rgba(var(--glow-rgb),0.065), transparent 65%); }
  .ln-cursor-glow.is-on { opacity:1; }

  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior:auto; }
    .ln-root *, .ln-root *::before { animation:none !important; transition:none !important; }
    .ln-reveal { opacity:1; transform:none; }
    .ln-cursor-glow { display:none; }
  }
`;

export default function HomePage() {
  const [lang, setLang] = useState(null); // null = لم يُحسم بعد (تفادي وميض اللغة الخطأ)
  // خلفية النقاط التفاعلية (DotField): فقط على أجهزة بمؤشر دقيق (ماوس) وبلا
  // تقليل حركة — الجوّال/اللمس بلا مؤشر فلا فائدة منها (وتوفيراً للأداء).
  const [dotBg, setDotBg] = useState(false);
  const rootRef = useRef(null);
  const navRef = useRef(null);
  const glowRef = useRef(null);

  // حسم اللغة: التفضيل المحفوظ، وإلا لغة المتصفح.
  useEffect(() => {
    let pref = null;
    try { pref = localStorage.getItem(LANG_KEY); } catch {}
    if (pref !== "ar" && pref !== "en") {
      pref = (navigator.language || "ar").toLowerCase().startsWith("ar") ? "ar" : "en";
    }
    // حسم اللغة لازم يكون بعد الماونت (localStorage/navigator غير متاحين بالسيرفر،
    // وقراءتهما في initializer تكسر الهيدريشن) — رندر إضافي واحد مقصود.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLang(pref);
    try {
      const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (fine && !reduce) setDotBg(true);
    } catch {}
  }, []);

  // كل تأثيرات الحركة/الماوس — تُعاد عند تبديل اللغة (إعادة رندر كاملة).
  useEffect(() => {
    if (!lang) return;
    const root = rootRef.current;
    if (!root) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const cleanups = [];

    // ١) ظهور الأقسام مع السكرول — مستمع scroll + فحص إحداثيات (لا IntersectionObserver/rAF:
    // يتجمّدان في التبويب غير المرسوم، نفس علّة التصميم الأصلي الموثقة فيه)
    let revealEls = [...root.querySelectorAll(".ln-reveal")];
    const checkReveals = () => {
      const vh = window.innerHeight || 800;
      revealEls = revealEls.filter((el) => {
        if (el.getBoundingClientRect().top < vh * 0.92) {
          el.classList.add("is-in");
          // تثبيت الحالة النهائية: الترانزشن يتجمّد في تبويب غير مرسوم، فبعد انتهاء
          // مدته نسقطه حتى تُرسم الحالة الظاهرة دائماً (نفس حيلة التصميم الأصلي).
          setTimeout(() => { el.style.transition = "none"; }, 1400);
          return false;
        }
        return true;
      });
    };
    if (reduce) {
      revealEls.forEach((el) => el.classList.add("is-in"));
      revealEls = [];
    }

    // ٢) نافبار يتغبّش بعد السكرول + parallax للتوهّجات وكرت المحرّر (عمل خفيف — بلا rAF)
    const plxEls = [...root.querySelectorAll("[data-plx]")].map((el) => [el, parseFloat(el.dataset.plx)]);
    const onScroll = () => {
      const y = window.scrollY;
      navRef.current?.classList.toggle("is-scrolled", y > 20);
      if (!reduce) for (const [el, speed] of plxEls) el.style.transform = `translate3d(0, ${(y * speed).toFixed(1)}px, 0)`;
      checkReveals();
    };
    onScroll();
    const t1 = setTimeout(onScroll, 250);
    const t2 = setTimeout(onScroll, 700);
    window.addEventListener("scroll", onScroll, { passive: true });
    cleanups.push(() => { window.removeEventListener("scroll", onScroll); clearTimeout(t1); clearTimeout(t2); });

    if (!reduce) {
      // ٣) توهّج يتبع المؤشر
      const onMove = (e) => {
        const g = glowRef.current;
        if (g) { g.style.setProperty("--mx", e.clientX + "px"); g.style.setProperty("--my", e.clientY + "px"); g.classList.add("is-on"); }
      };
      const onLeave = () => glowRef.current?.classList.remove("is-on");
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      cleanups.push(() => {
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", onLeave);
      });

      // ٤) إمالة ٣دي للكروت نحو المؤشر (حد أقصى ~7°)
      root.querySelectorAll(".ln-tilt").forEach((el) => {
        const move = (e) => {
          const r = el.getBoundingClientRect();
          const dx = (e.clientX - r.left) / r.width - 0.5;
          const dy = (e.clientY - r.top) / r.height - 0.5;
          el.style.transform = `perspective(900px) rotateX(${(-dy * 7).toFixed(2)}deg) rotateY(${(dx * 7).toFixed(2)}deg) translateY(-2px)`;
        };
        const leave = () => { el.style.transform = ""; };
        el.addEventListener("mousemove", move);
        el.addEventListener("mouseleave", leave);
        cleanups.push(() => { el.removeEventListener("mousemove", move); el.removeEventListener("mouseleave", leave); });
      });

      // ٥) مغناطيسية أزرار CTA
      root.querySelectorAll(".ln-magnet").forEach((el) => {
        const move = (e) => {
          const r = el.getBoundingClientRect();
          const dx = e.clientX - (r.left + r.width / 2);
          const dy = e.clientY - (r.top + r.height / 2);
          el.style.transform = `translate(${(dx * 0.14).toFixed(1)}px, ${(dy * 0.3).toFixed(1)}px)`;
        };
        const leave = () => { el.style.transform = ""; };
        el.addEventListener("mousemove", move);
        el.addEventListener("mouseleave", leave);
        cleanups.push(() => { el.removeEventListener("mousemove", move); el.removeEventListener("mouseleave", leave); });
      });
    }

    return () => cleanups.forEach((fn) => fn());
  }, [lang]);

  const toggleLang = () => {
    const next = lang === "ar" ? "en" : "ar";
    try { localStorage.setItem(LANG_KEY, next); } catch {}
    setLang(next);
  };

  if (!lang) return <div style={{ position: "fixed", inset: 0, background: "#0a0a0b" }} />;

  const t = LANDING[lang];
  const glowRGB = "255,122,89";
  const border = "1px solid rgba(255,255,255,0.08)";
  const marqueeA = [...t.work.items, ...t.work.items];
  const marqueeB = [...t.work.items].reverse();
  const marqueeBFull = [...marqueeB, ...marqueeB];

  const playIcon = (size, borderW) => (
    <span style={{ display: "grid", placeItems: "center", width: size, height: size, borderRadius: "50%", background: "rgba(255,255,255,0.1)", border: "1px solid rgba(255,255,255,0.2)", backdropFilter: "blur(6px)" }}>
      <span style={{ width: 0, height: 0, borderTop: `${borderW}px solid transparent`, borderBottom: `${borderW}px solid transparent`, borderLeft: `${Math.round(borderW * 1.55)}px solid #fff`, marginRight: -2 }} />
    </span>
  );

  return (
    <div ref={rootRef} className="ln-root" dir={t.dir} lang={lang}>
      <link rel="stylesheet" href={PLEX_MONO_URL} />
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* خلفية نقاط تفاعلية (DotField) — ثابتة تملأ الشاشة خلف المحتوى، تتبع الماوس.
          ألوان النقاط مطابقة لأكسنت الموقع البرتقالي؛ للرجوع للبنفسجي الأصلي بدّل
          gradientFrom/To/glowColor بقيم السنِبت. تُعرض فقط على أجهزة الماوس بلا تقليل حركة. */}
      {dotBg && (
        <div aria-hidden="true" style={{ position: "fixed", inset: 0, zIndex: 0, pointerEvents: "none" }}>
          <DotField
            dotRadius={1.5}
            dotSpacing={14}
            cursorRadius={500}
            cursorForce={0.1}
            bulgeOnly
            bulgeStrength={67}
            glowRadius={160}
            sparkle={false}
            waveAmplitude={0}
            gradientFrom="rgba(255, 208, 137, 0.30)"
            gradientTo="rgba(255, 122, 89, 0.18)"
            glowColor="#1a1206"
          />
        </div>
      )}

      {/* توهّجات الخلفية (مع parallax) */}
      <div aria-hidden="true" style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", zIndex: 0 }}>
        <div data-plx="0.14" style={{ position: "absolute", top: "-12%", insetInlineEnd: "-6%", width: "62vw", height: "62vw", maxWidth: 920, maxHeight: 920 }}>
          <div style={{ width: "100%", height: "100%", borderRadius: "50%", background: `radial-gradient(circle at center, rgba(${glowRGB},0.16), transparent 62%)`, filter: "blur(16px)", animation: "ln-glowDrift 18s ease-in-out infinite" }} />
        </div>
        <div data-plx="-0.08" style={{ position: "absolute", bottom: "-16%", insetInlineStart: "-12%", width: "56vw", height: "56vw", maxWidth: 820, maxHeight: 820 }}>
          <div style={{ width: "100%", height: "100%", borderRadius: "50%", background: `radial-gradient(circle at center, rgba(${glowRGB},0.10), transparent 60%)`, filter: "blur(22px)", animation: "ln-glowDrift 24s ease-in-out infinite reverse" }} />
        </div>
      </div>

      {/* توهّج يتبع المؤشر */}
      <div ref={glowRef} aria-hidden="true" className="ln-cursor-glow" />

      <div style={{ position: "relative", zIndex: 1 }}>

        {/* النافبار */}
        <nav ref={navRef} className="ln-nav">
          <a href="#top" style={{ display: "flex", alignItems: "center", gap: 10, textDecoration: "none" }}>
            {/* الشعار المتحرك — نفس مكوّن بقية الصفحات (LogoMark) فيتطابق
                الموقع كلّه، وشعار الاسم يظهر هنا فقط (الصفحة الرئيسية). */}
            <LogoMark size={56} />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/wordmark-crow.png" alt="CROW" className="logo-wordmark" style={{ height: 26 }} />
          </a>
          <div className="ln-navlinks">
            <a href="#how">{t.nav.how}</a>
            <a href="#work">{t.nav.work}</a>
            <a href="#features">{t.nav.features}</a>
            <a href="#cta">{t.nav.contact}</a>
            <a href="/login">{t.nav.login}</a>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              onClick={toggleLang}
              aria-label={lang === "ar" ? "Switch to English" : "التبديل إلى العربية"}
              className="ln-mono"
              style={{ padding: "6px 12px", borderRadius: 999, background: "rgba(255,255,255,0.04)", border: `1px solid rgba(${glowRGB},0.4)`, color: "var(--accent)", fontWeight: 700, fontSize: 12, cursor: "pointer" }}
            >
              {lang === "ar" ? "EN" : "ع"}
            </button>
            <a href="/projects" className="ln-btn-grad" style={{ padding: "9px 18px", borderRadius: 11, fontSize: 14 }}>{t.nav.start}</a>
          </div>
        </nav>

        {/* الهيرو */}
        <section id="top" style={{ position: "relative", padding: "clamp(120px,18vh,210px) clamp(20px,5vw,56px) clamp(40px,6vh,80px)", display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }}>
          <div className="ln-reveal" style={{ display: "inline-flex", alignItems: "center", gap: 9, padding: "7px 15px", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 999, background: "rgba(255,255,255,0.03)", fontSize: 13.5, color: "#c9c9d0", marginBottom: 30 }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--accent-2)", boxShadow: "0 0 10px var(--accent-2)" }} />
            {t.hero.badge}
          </div>
          <h1 className="ln-reveal" style={{ transitionDelay: "90ms", margin: 0, fontSize: "clamp(2.6rem,6.6vw,5.4rem)", fontWeight: 700, lineHeight: 1.1, maxWidth: "17ch" }}>
            {t.hero.h1}
            <span style={{ background: "linear-gradient(120deg, var(--accent), var(--accent-2))", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>{t.hero.h1Grad}</span>
          </h1>
          <p className="ln-reveal" style={{ transitionDelay: "170ms", margin: "26px 0 0", fontSize: "clamp(1.05rem,1.6vw,1.3rem)", lineHeight: 1.75, color: "#9a9aa2", maxWidth: "56ch" }}>
            {t.hero.sub}
          </p>
          <div className="ln-reveal" style={{ transitionDelay: "250ms", display: "flex", flexWrap: "wrap", gap: 14, justifyContent: "center", marginTop: 38 }}>
            <a href="/projects" className="ln-btn-grad ln-magnet" style={{ padding: "15px 28px", fontSize: "1.02rem" }}>{t.hero.ctaPrimary}</a>
            <a href="#work" className="ln-btn-ghost" style={{ padding: "15px 28px", fontSize: "1.02rem" }}>{t.hero.ctaSecondary}</a>
          </div>

          {/* كرت المحرّر (معاينة) — مع parallax خفيف */}
          <div data-plx="-0.04" style={{ marginTop: "clamp(54px,7vh,92px)", width: "min(1040px,100%)" }}>
            <div className="ln-reveal" style={{ transitionDelay: "360ms" }}>
              <div style={{ position: "relative", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 20, background: "linear-gradient(180deg, rgba(23,23,26,0.92), rgba(15,15,18,0.92))", boxShadow: "0 50px 130px -34px rgba(0,0,0,0.85)", padding: 14, backdropFilter: "blur(10px)" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 6px 13px" }}>
                  <div style={{ display: "flex", gap: 7 }}>
                    <span style={{ width: 11, height: 11, borderRadius: "50%", background: "rgba(255,255,255,0.16)" }} />
                    <span style={{ width: 11, height: 11, borderRadius: "50%", background: "rgba(255,255,255,0.12)" }} />
                    <span style={{ width: 11, height: 11, borderRadius: "50%", background: "rgba(255,255,255,0.09)" }} />
                  </div>
                  <span className="ln-mono" style={{ fontSize: 12, color: "#6b6b73" }}>montage.ai / editor</span>
                </div>
                <div style={{ position: "relative", aspectRatio: "16/9", borderRadius: 13, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)", background: "#0d0d0f" }}>
                  <div style={{ position: "absolute", inset: 0, background: "repeating-linear-gradient(135deg, rgba(255,255,255,0.045) 0 16px, rgba(255,255,255,0.015) 16px 32px)" }} />
                  <div style={{ position: "absolute", inset: 0, background: `radial-gradient(circle at 50% 45%, rgba(${glowRGB},0.13), transparent 60%)` }} />
                  <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>{playIcon(66, 10)}</div>
                  <span className="ln-mono" style={{ position: "absolute", top: 12, insetInlineEnd: 12, fontSize: 11, color: "#cfcfd6", background: "rgba(0,0,0,0.45)", padding: "3px 9px", borderRadius: 999, backdropFilter: "blur(4px)" }}>{t.hero.preview}</span>
                </div>
                <div style={{ position: "relative", marginTop: 12, padding: 12, borderRadius: 13, background: "rgba(0,0,0,0.28)", border: "1px solid rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 9 }}>
                  <div style={{ position: "absolute", top: 8, bottom: 8, width: 2, background: "var(--accent)", boxShadow: "0 0 14px var(--accent)", borderRadius: 2, animation: "ln-playhead 7s ease-in-out infinite", zIndex: 4 }} />
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="ln-mono" style={{ fontSize: 10, color: "#6b6b73", width: 32, textAlign: "left", flex: "none" }}>VID</span>
                    <div style={{ flex: 1, display: "flex", gap: 5, height: 26 }}>
                      <span style={{ width: "16%", borderRadius: 5, background: "rgba(255,255,255,0.08)" }} />
                      <span style={{ width: "24%", borderRadius: 5, background: `linear-gradient(90deg, rgba(${glowRGB},0.55), rgba(${glowRGB},0.28))` }} />
                      <span style={{ width: "13%", borderRadius: 5, background: "rgba(255,255,255,0.08)" }} />
                      <span style={{ width: "28%", borderRadius: 5, background: "rgba(255,255,255,0.08)" }} />
                      <span style={{ width: "11%", borderRadius: 5, background: "rgba(255,255,255,0.08)" }} />
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="ln-mono" style={{ fontSize: 10, color: "#6b6b73", width: 32, textAlign: "left", flex: "none" }}>AUD</span>
                    <div style={{ flex: 1, height: 20, borderRadius: 5, background: `repeating-linear-gradient(90deg, rgba(${glowRGB},0.42) 0 2px, transparent 2px 6px)` }} />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span className="ln-mono" style={{ fontSize: 10, color: "#6b6b73", width: 32, textAlign: "left", flex: "none" }}>SUB</span>
                    <div style={{ flex: 1, display: "flex", gap: 5, height: 16 }}>
                      <span style={{ width: "20%", borderRadius: 4, background: "rgba(255,255,255,0.06)" }} />
                      <span style={{ width: "14%", borderRadius: 4, background: `rgba(${glowRGB},0.3)` }} />
                      <span style={{ width: "24%", borderRadius: 4, background: "rgba(255,255,255,0.06)" }} />
                      <span style={{ width: "18%", borderRadius: 4, background: "rgba(255,255,255,0.06)" }} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* المنصّات */}
        <section className="ln-reveal" style={{ padding: "6px clamp(20px,5vw,56px) clamp(40px,6vh,76px)", textAlign: "center" }}>
          <p style={{ margin: "0 0 18px", fontSize: 13, color: "#6b6b73" }}>{t.hero.platformsNote}</p>
          <div className="ln-mono" style={{ display: "flex", flexWrap: "wrap", gap: "10px 22px", justifyContent: "center", alignItems: "center", fontSize: 14, color: "#9a9aa2" }}>
            <span>TikTok</span><span style={{ opacity: 0.3 }}>·</span>
            <span>YouTube</span><span style={{ opacity: 0.3 }}>·</span>
            <span>Instagram</span><span style={{ opacity: 0.3 }}>·</span>
            <span>Snapchat</span><span style={{ opacity: 0.3 }}>·</span>
            <span>X</span>
          </div>
        </section>

        {/* كيف يعمل */}
        <section id="how" style={{ padding: "clamp(70px,9vh,120px) clamp(20px,5vw,56px)", position: "relative" }}>
          <div style={{ maxWidth: 1200, margin: "0 auto" }}>
            <div className="ln-reveal" style={{ textAlign: "center", maxWidth: 660, margin: "0 auto 56px" }}>
              <span className="ln-kicker">{t.how.kicker}</span>
              <h2 className="ln-h2">{t.how.h2}</h2>
              <p className="ln-secsub">{t.how.sub}</p>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(264px,1fr))", gap: 20 }}>
              {t.how.steps.map((s, i) => (
                <div key={s.num} className="ln-reveal" style={{ transitionDelay: `${i * 120}ms` }}>
                  <div className="ln-tilt ln-card">
                    <span className="ln-mono" style={{ position: "absolute", top: -12, insetInlineStart: 16, fontSize: 88, fontWeight: 500, color: "rgba(255,255,255,0.035)", lineHeight: 1 }}>{s.num}</span>
                    <div style={{ position: "relative" }}>
                      <div className="ln-mono" style={{ fontSize: 14, color: "var(--accent-2)", marginBottom: 16 }}>{s.num}</div>
                      <h3 style={{ margin: "0 0 10px", fontSize: "1.42rem", fontWeight: 600 }}>{s.title}</h3>
                      <p style={{ margin: 0, color: "#9a9aa2", lineHeight: 1.75, fontSize: "1.02rem" }}>{s.desc}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* الأعمال (ماركي) */}
        <section id="work" style={{ padding: "clamp(60px,8vh,110px) 0", position: "relative" }}>
          <div className="ln-reveal" style={{ textAlign: "center", maxWidth: 660, margin: "0 auto 52px", padding: "0 clamp(20px,5vw,56px)" }}>
            <span className="ln-kicker">{t.work.kicker}</span>
            <h2 className="ln-h2">{t.work.h2}</h2>
            <p className="ln-secsub">{t.work.sub}</p>
          </div>
          <div style={{ position: "relative", overflow: "hidden", WebkitMaskImage: "linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)", maskImage: "linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)" }}>
            {[{ items: marqueeA, anim: "ln-marquee 60s linear infinite", pad: "22px 9px" }, { items: marqueeBFull, anim: "ln-marqueeR 72s linear infinite", pad: "0 9px 22px" }].map((row, ri) => (
              <div key={ri} className="ln-marquee-row" style={{ padding: row.pad, animation: row.anim }}>
                {row.items.map((item, i) => (
                  <div key={i} className="ln-vcard">
                    <div style={{ position: "absolute", inset: 0, background: "repeating-linear-gradient(135deg, rgba(255,255,255,0.05) 0 14px, rgba(255,255,255,0.018) 14px 28px)" }} />
                    <div style={{ position: "absolute", inset: 0, background: "radial-gradient(120% 58% at 50% 100%, rgba(0,0,0,0.58), transparent 70%)" }} />
                    <div style={{ position: "absolute", top: 11, right: 11, left: 11, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <span style={{ width: 9, height: 9, borderRadius: "50%", background: `hsl(${item.hue} 75% 62%)`, boxShadow: `0 0 10px hsl(${item.hue} 75% 62%)` }} />
                      <span className="ln-mono" style={{ fontSize: 11, color: "#cfcfd6", background: "rgba(0,0,0,0.42)", padding: "2px 7px", borderRadius: 999, backdropFilter: "blur(4px)" }}>{item.dur}</span>
                    </div>
                    <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center" }}>{playIcon(46, 7)}</div>
                    <div style={{ position: "absolute", bottom: 0, right: 0, left: 0, padding: 12, fontSize: 13, fontWeight: 500, background: "linear-gradient(0deg, rgba(0,0,0,0.62), transparent)" }}>{item.label}</div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>

        {/* المميزات */}
        <section id="features" style={{ padding: "clamp(70px,9vh,120px) clamp(20px,5vw,56px)", position: "relative" }}>
          <div style={{ maxWidth: 1200, margin: "0 auto" }}>
            <div className="ln-reveal" style={{ textAlign: "center", maxWidth: 680, margin: "0 auto 56px" }}>
              <span className="ln-kicker">{t.features.kicker}</span>
              <h2 className="ln-h2">{t.features.h2}</h2>
              <p className="ln-secsub">{t.features.sub}</p>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(290px,1fr))", gap: 18 }}>
              {t.features.cards.map((c, i) => (
                <div key={i} className="ln-reveal" style={{ transitionDelay: `${(i % 3) * 80}ms` }}>
                  <div className="ln-tilt ln-feature">
                    <div style={{ display: "grid", placeItems: "center", width: 48, height: 48, borderRadius: 13, background: `rgba(${glowRGB},0.1)`, border: `1px solid rgba(${glowRGB},0.22)`, marginBottom: 20 }}>
                      {i === 0 && <div style={{ display: "flex", gap: 3 }}><span style={{ width: 5, height: 18, borderRadius: 2, background: "var(--accent)" }} /><span style={{ width: 5, height: 18, borderRadius: 2, background: "var(--accent-2)" }} /></div>}
                      {i === 1 && <div style={{ display: "flex", flexDirection: "column", gap: 3, width: 20, alignItems: "flex-start" }}><span style={{ height: 3, width: "100%", borderRadius: 2, background: "var(--accent)" }} /><span style={{ height: 3, width: "70%", borderRadius: 2, background: "var(--accent-2)" }} /><span style={{ height: 3, width: "88%", borderRadius: 2, background: "var(--accent)", opacity: 0.6 }} /></div>}
                      {i === 2 && <div style={{ display: "flex", alignItems: "center", gap: 3, height: 20 }}>{[8, 18, 12, 16].map((h, j) => <span key={j} style={{ width: 3, height: h, borderRadius: 2, background: j % 2 ? "var(--accent-2)" : "var(--accent)" }} />)}</div>}
                      {i === 3 && <div style={{ width: 20, height: 20, borderRadius: "50%", background: "linear-gradient(90deg, var(--accent) 50%, var(--accent-2) 50%)" }} />}
                      {i === 4 && <div style={{ width: 20, height: 20, border: "2px solid var(--accent)", borderRadius: 5, display: "grid", placeItems: "center" }}><span style={{ width: 9, height: 9, borderRadius: 2, background: "var(--accent-2)" }} /></div>}
                      {i === 5 && <span style={{ width: 0, height: 0, borderTop: "9px solid transparent", borderBottom: "9px solid transparent", borderLeft: "14px solid var(--accent)" }} />}
                    </div>
                    <h3 style={{ margin: "0 0 9px", fontSize: "1.22rem", fontWeight: 600 }}>{c.title}</h3>
                    <p style={{ margin: 0, color: "#9a9aa2", lineHeight: 1.7, fontSize: "1rem" }}>{c.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* الباقات */}
        <section id="pricing" style={{ padding: "clamp(70px,9vh,120px) clamp(20px,5vw,56px)", position: "relative" }}>
          <div style={{ maxWidth: 1200, margin: "0 auto" }}>
            <div className="ln-reveal" style={{ textAlign: "center", maxWidth: 660, margin: "0 auto 52px" }}>
              <span className="ln-kicker">{t.pricing.kicker}</span>
              <h2 className="ln-h2">{t.pricing.h2}</h2>
              <p className="ln-secsub">{t.pricing.sub}</p>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(290px,1fr))", gap: 20, maxWidth: 820, margin: "0 auto" }}>
              {[t.pricing.basic, t.pricing.pro].map((plan, pi) => (
                <div key={pi} className="ln-reveal" style={{ transitionDelay: `${pi * 120}ms` }}>
                  <div className="ln-tilt" style={{ position: "relative", padding: "34px 30px", border: pi === 1 ? `1px solid rgba(${glowRGB},0.45)` : border, borderRadius: 20, background: "linear-gradient(180deg, rgba(20,20,23,0.6), rgba(14,14,16,0.6))", display: "flex", flexDirection: "column" }}>
                    {plan.badge && (
                      <span style={{ position: "absolute", top: -13, insetInlineEnd: 24, padding: "5px 14px", borderRadius: 999, fontSize: 12, fontWeight: 700, background: "linear-gradient(135deg, var(--accent), var(--accent-2))", color: "#0a0a0b", boxShadow: `0 16px 40px -12px rgba(${glowRGB},0.6)` }}>{plan.badge}</span>
                    )}
                    <div className="ln-mono" style={{ fontSize: 13, letterSpacing: ".08em", color: "#9a9aa2", marginBottom: 14 }}>{plan.name}</div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
                      <span style={{ fontSize: "2.9rem", fontWeight: 700, lineHeight: 1 }}>{plan.price}</span>
                      <span style={{ color: "#9a9aa2", fontSize: "1rem" }}>{t.pricing.per}</span>
                    </div>
                    <p style={{ margin: "0 0 22px", color: "#9a9aa2", fontSize: "0.98rem" }}>{plan.forWho}</p>
                    <ul style={{ listStyle: "none", margin: "0 0 26px", padding: 0, flex: 1 }}>
                      {plan.feats.map((f, fi) => (
                        <li key={fi} style={{ display: "flex", gap: 10, alignItems: "flex-start", margin: "0 0 12px", color: "#9a9aa2", fontSize: "0.99rem", lineHeight: 1.6 }}>
                          <span style={{ color: "var(--accent)", fontWeight: 700, flex: "none" }}>✓</span>
                          <span>{f.strong && <strong style={{ color: "#f3f2ef" }}>{f.strong}</strong>}{f.rest}</span>
                        </li>
                      ))}
                    </ul>
                    <a href="/projects" className={pi === 1 ? "ln-btn-grad" : "ln-btn-ghost"} style={{ padding: "14px 26px", fontSize: "1rem", border: pi === 1 ? undefined : "1px solid rgba(255,255,255,0.16)" }}>{t.pricing.cta}</a>
                  </div>
                </div>
              ))}
            </div>
            <div className="ln-reveal" style={{ maxWidth: 820, margin: "24px auto 0", padding: "26px 28px", border, borderRadius: 20, background: "linear-gradient(180deg, rgba(20,20,23,0.6), rgba(14,14,16,0.6))" }}>
              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 14, flexWrap: "wrap", marginBottom: 18 }}>
                <h3 style={{ margin: 0, fontSize: "1.18rem", fontWeight: 600 }}>{t.pricing.credits.title}</h3>
                <span className="ln-mono" style={{ fontSize: 12, color: "#9a9aa2" }}>{t.pricing.credits.note}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(230px,1fr))", gap: 10 }}>
                {t.pricing.credits.rows.map(([name, cost], i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "11px 14px", border, borderRadius: 11, background: "rgba(255,255,255,0.02)" }}>
                    <span style={{ color: "#9a9aa2", fontSize: "0.94rem" }}>{name}</span>
                    <span className="ln-mono" style={{ fontSize: "0.95rem", color: "var(--accent)", whiteSpace: "nowrap" }}>{cost}</span>
                  </div>
                ))}
              </div>
              <p style={{ margin: "18px 0 0", fontSize: "0.9rem", color: "#6b6b73", lineHeight: 1.7 }}>{t.pricing.credits.footnote}</p>
            </div>
          </div>
        </section>

        {/* CTA الختامي */}
        <section id="cta" style={{ padding: "clamp(70px,10vh,130px) clamp(20px,5vw,56px)" }}>
          <div className="ln-reveal" style={{ position: "relative", maxWidth: 1000, margin: "0 auto", textAlign: "center", padding: "clamp(48px,7vw,92px) clamp(28px,5vw,72px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 28, overflow: "hidden", background: "linear-gradient(180deg, rgba(23,23,26,0.85), rgba(14,14,16,0.85))" }}>
            <div aria-hidden="true" style={{ position: "absolute", inset: 0, background: `radial-gradient(62% 80% at 50% 0%, rgba(${glowRGB},0.24), transparent 70%)`, animation: "ln-glowDrift 16s ease-in-out infinite" }} />
            <div style={{ position: "relative" }}>
              <h2 style={{ margin: 0, fontSize: "clamp(2rem,4.6vw,3.5rem)", fontWeight: 700, lineHeight: 1.18, maxWidth: "18ch", marginInline: "auto" }}>{t.cta.h2}</h2>
              <p style={{ margin: "18px auto 0", maxWidth: "46ch", color: "#9a9aa2", fontSize: "1.15rem", lineHeight: 1.7 }}>{t.cta.sub}</p>
              <div style={{ display: "flex", gap: 14, justifyContent: "center", flexWrap: "wrap", marginTop: 34 }}>
                <a href="/projects" className="ln-btn-grad ln-magnet" style={{ padding: "15px 30px", fontSize: "1.05rem" }}>{t.cta.primary}</a>
                <a href="#top" className="ln-btn-ghost" style={{ padding: "15px 30px", fontSize: "1.05rem" }}>{t.cta.secondary}</a>
              </div>
              <p className="ln-mono" style={{ marginTop: 18, fontSize: 12, color: "#6b6b73" }}>{t.cta.note}</p>
            </div>
          </div>
        </section>

        {/* الفوتر */}
        <footer style={{ borderTop: border, padding: "clamp(48px,6vw,72px) clamp(20px,5vw,56px) 38px" }}>
          <div style={{ maxWidth: 1200, margin: "0 auto", display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 40 }}>
            <div style={{ minWidth: 210 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                <span style={{ display: "grid", placeItems: "center", width: 32, height: 32, borderRadius: 9, background: "linear-gradient(135deg, var(--accent), var(--accent-2))" }}>
                  <span style={{ width: 0, height: 0, borderTop: "5px solid transparent", borderBottom: "5px solid transparent", borderLeft: "8px solid #0a0a0b", marginRight: -2 }} />
                </span>
                <span style={{ fontSize: 19, fontWeight: 700 }}>{t.nav.brand}</span>
              </div>
              <p style={{ margin: 0, color: "#6b6b73", lineHeight: 1.7, fontSize: "0.95rem", maxWidth: "30ch" }}>{t.footer.desc}</p>
            </div>
            <div>
              <p className="ln-mono" style={{ fontSize: 12, color: "#6b6b73", margin: "0 0 16px", letterSpacing: ".05em" }}>{t.footer.product}</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 11, fontSize: "0.97rem", color: "#9a9aa2" }}>
                {t.footer.productLinks.map((l) => <a key={l.href} href={l.href} className="ln-flink">{l.label}</a>)}
              </div>
            </div>
            <div>
              <p className="ln-mono" style={{ fontSize: 12, color: "#6b6b73", margin: "0 0 16px", letterSpacing: ".05em" }}>{t.footer.company}</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 11, fontSize: "0.97rem", color: "#9a9aa2" }}>
                {t.footer.companyLinks.map((l) => <a key={l} href="#" className="ln-flink">{l}</a>)}
              </div>
            </div>
            <div>
              <p className="ln-mono" style={{ fontSize: 12, color: "#6b6b73", margin: "0 0 16px", letterSpacing: ".05em" }}>{t.footer.legal}</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 11, fontSize: "0.97rem", color: "#9a9aa2" }}>
                {t.footer.legalLinks.map((l) => <a key={l} href="#" className="ln-flink">{l}</a>)}
              </div>
            </div>
          </div>
          <div style={{ maxWidth: 1200, margin: "40px auto 0", paddingTop: 24, borderTop: "1px solid rgba(255,255,255,0.06)", display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 13, color: "#6b6b73" }}>{t.footer.copyright}</span>
            <div className="ln-mono" style={{ display: "flex", gap: 18, fontSize: 13, color: "#9a9aa2" }}>
              {["X", "Instagram", "TikTok", "YouTube"].map((s) => <a key={s} href="#" className="ln-flink">{s}</a>)}
            </div>
          </div>
        </footer>

      </div>
    </div>
  );
}
