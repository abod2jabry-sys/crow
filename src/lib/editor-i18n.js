"use client";
// قاموس واجهة المحرّر (عربي/إنجليزي) — نفس مقاربة src/lib/landing-i18n.js،
// **ونفس مفتاح التفضيل** (lang_pref) فلا يختار المستخدم اللغة مرّتين: يبدّلها
// في الهبوط فتسري على المحرّر والعكس.
//
// النطاق الحالي (بداية مقصودة، نوسّعها تدريجياً):
//   • شريط التبويبات
//   • القوائم المنسدلة (select / أقسام قابلة للطي)
//   • قائمة كليك-اليمين على التايم لاين
//
// القاعدة: أي نص جديد يُضاف هنا **باللغتين معاً** — نص إنجليزي بلا مقابل عربي
// (أو العكس) يعني واجهة نصفها بلغة ونصفها بأخرى.

import { useEffect, useState } from "react";

export const LANG_KEY = "lang_pref";

export const EDITOR_I18N = {
  ar: {
    dir: "rtl",
    tabs: {
      transcript: "التفريغ والقص",
      media: "اللقطات والصور",
      motion: "موشن جرافيكس",
      hook: "افتتاحية الفيديو",
      settings: "الإعدادات والتأثيرات",
      export: "تصدير الفيديو",
    },
    sections: {
      overlay: "خلفية فوق الفيديو",
      captionStyle: "ستايل الكابشن",
      font: "الخط",
      colorGrading: "تدريج الألوان",
      transition: "الانتقالة",
      searchClips: "بحث عن لقطات",
      regenerate: "إعادة توليد الأفكار",
    },
    options: {
      allSources: "كل المصادر",
      stock: "ستوك (Pexels)",
      web: "المتصفح (Wikipedia)",
      all: "الكل",
      video: "فيديو",
      images: "صور",
      custom: "مخصص",
    },
    menu: {
      discussAI: "ناقش في AI",
      excludeClip: "استبعاد المقطع",
      keepClip: "إبقاء المقطع",
      splitHere: "قص عند المؤشر",
      editMotion: "عدّل الموشن",
      toSplit: "تحويل لسبلت",
      toBroll: "تحويل لبي رول",
      delete: "حذف العنصر",
      cancel: "إلغاء",
    },
    // ستايلات الكابشن — كلمتان كحد أقصى، بلا وصف (الوصف حُذف بطلب المستخدم:
    // المعاينة المرئية تحت كل اسم تشرح نفسها).
    captions: {
      netflix: "نتفلكس",
      creator: "كونتنت",
      wordbyword: "كلمة كلمة",
      dynamic: "توزيع متغيّر",
      highlight: "تيك توك",
      dialogue: "حوار سطرين",
    },
    // أزرار عرض التايم لاين + وسيلة إيضاح أنواع الكليبات
    timeline: {
      cut: "مقصوص",
      original: "أصلي",
      merged: "موحّد",
      compare: "مقارنة",
      broll: "بي رول",
      split: "سبلت",
      motion: "موشن",
    },
  },
  en: {
    dir: "ltr",
    tabs: {
      transcript: "Transcript & cuts",
      media: "Clips & images",
      motion: "Motion graphics",
      hook: "Video opener",
      settings: "Settings & effects",
      export: "Export video",
    },
    sections: {
      overlay: "Overlay",
      captionStyle: "Caption Style",
      font: "Font",
      colorGrading: "Color Grading",
      transition: "Transition",
      searchClips: "Search Clips",
      regenerate: "Regenerate Visuals",
    },
    options: {
      allSources: "All Sources",
      stock: "Stock (Pexels)",
      web: "Web (Wikipedia)",
      all: "All",
      video: "Video",
      images: "Images",
      custom: "Custom",
    },
    menu: {
      discussAI: "Discuss in AI",
      excludeClip: "Exclude Clip",
      keepClip: "Keep Clip",
      splitHere: "Split Here",
      editMotion: "Edit Motion",
      toSplit: "Convert to Split",
      toBroll: "Convert to B-roll",
      delete: "Delete",
      cancel: "Cancel",
    },
    captions: {
      netflix: "Netflix",
      creator: "Content",
      wordbyword: "Word Pop",
      dynamic: "Dynamic",
      highlight: "TikTok",
      dialogue: "Dialogue",
    },
    timeline: {
      cut: "Cut",
      original: "Original",
      merged: "Merged",
      compare: "Compare",
      broll: "B-roll",
      split: "Split",
      motion: "Motion",
    },
  },
};

/**
 * لغة الواجهة الحالية + مبدّلها.
 * يرجع "ar" افتراضياً على السيرفر وقبل الماونت (لا localStorage هناك) —
 * فلا يختلف HTML الخادم عن العميل ويظهر خطأ ترطيب.
 */
export function useEditorLang() {
  const [lang, setLang] = useState("ar");

  useEffect(() => {
    // القراءة مؤجَّلة تكّة: setState متزامن داخل الـeffect يسبّب رندرين
    // متتاليين (وتحذّر منه قاعدة react-hooks). التأجيل يجعلها تحديثاً عادياً.
    const id = setTimeout(() => {
      let pref = null;
      try { pref = localStorage.getItem(LANG_KEY); } catch {}
      if (pref !== "ar" && pref !== "en") {
        pref = (navigator.language || "ar").toLowerCase().startsWith("ar") ? "ar" : "en";
      }
      setLang(pref);
    }, 0);
    // تبديل اللغة من أي مكوّن آخر ينعكس هنا فوراً (مصدر واحد للحقيقة).
    const onChange = (e) => { if (e.detail?.lang) setLang(e.detail.lang); };
    window.addEventListener("lang:changed", onChange);
    return () => { clearTimeout(id); window.removeEventListener("lang:changed", onChange); };
  }, []);

  const toggle = () => {
    const next = lang === "ar" ? "en" : "ar";
    try { localStorage.setItem(LANG_KEY, next); } catch {}
    setLang(next);
    try { window.dispatchEvent(new CustomEvent("lang:changed", { detail: { lang: next } })); } catch {}
  };

  return { lang, setLang, toggle, t: EDITOR_I18N[lang] || EDITOR_I18N.ar };
}
