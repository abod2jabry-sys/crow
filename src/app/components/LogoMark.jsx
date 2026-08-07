"use client";
// الشعار المتحرك — **مصدر واحد** يخدم نافبار الهبوط ونافبار بقية الصفحات،
// فلا يختلف الشكل ولا السلوك بين الاثنين.
//
// بلا إطار ولا خلفية (طلب المستخدم: «الفيديو مباشر»): المصدر شفاف أصلاً،
// فأي إطار يرسم مربّعاً حول شكل غير مربّع.
//
// ── لماذا مصدران؟ الشفافية في الويب ليست codec واحداً:
//   • WebM/VP9 يحمل قناة ألفا حقيقية → Chrome / Firefox / Edge.
//   • Safari/iOS لا يركّبان ألفا الـWebM، فالبديل H.264 مبنيّ **أبيض على أسود**،
//     و`mix-blend-mode: screen` يمحو الأسود على الخلفية الداكنة. المزج غير ضارّ
//     في حالة الألفا (بكسل شفاف = لا مساهمة) فنطبّقه دائماً بلا تفريع.
//
// شبكة أمان التشغيل: `autoPlay` وحده لا يكفي عملياً —
//   • بعض المتصفحات تؤجّل التشغيل إن كان التبويب في الخلفية وقت التحميل،
//   • والـSPA قد يعيد تركيب العنصر بعد أن فات حدث autoplay،
//   • وiOS يوقف الفيديو عند العودة من الخلفية.
// فننادي play() صراحةً عند الجاهزية وعند عودة التبويب — بلا صوت فلا إزعاج.
import { useEffect, useRef } from "react";

export default function LogoMark({ size = 48 }) {
  const ref = useRef(null);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    // سقف للمحاولات: لو رفض المتصفح التشغيل نهائياً لا ندخل حلقة لا تنتهي.
    let tries = 0;
    const kick = () => { if (v.paused && tries++ < 40) v.play().catch(() => {}); };
    kick();
    v.addEventListener("loadeddata", kick);
    v.addEventListener("canplay", kick);
    // توقّف غير مقصود (تعليق التبويب في الخلفية، أو مقاطعة اختيار المصدر
    // لنداء play الأول = AbortError) — الشعار ليس فيه زر إيقاف، فأي pause خطأ.
    v.addEventListener("pause", kick);
    document.addEventListener("visibilitychange", kick);
    // محاولة أخيرة بعد تكّة — يغطّي حالة إعادة التركيب بعد الترطيب.
    const t = setTimeout(kick, 300);
    return () => {
      clearTimeout(t);
      v.removeEventListener("loadeddata", kick);
      v.removeEventListener("canplay", kick);
      v.removeEventListener("pause", kick);
      document.removeEventListener("visibilitychange", kick);
    };
  }, []);

  return (
    <video
      ref={ref}
      className="logo-mark"
      // الارتفاع هو المقاس، والعرض تلقائي من نسبة المصدر (600×406) فلا تشويه.
      style={{ height: size }}
      poster="/eye-poster.png"
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      aria-hidden="true"
    >
      <source src="/eye.webm" type="video/webm" />
      <source src="/eye.mp4" type="video/mp4" />
    </video>
  );
}
