// Curated catalog of LottieFiles free animations.
// Each entry is fetched at render time from LottieFiles' public CDN.
// Keywords (AR+EN) are used by both the free-text search in the picker and by the
// AI suggester (`/api/project/generate-lottie-icons`) to map caption words → icons.
//
// Replacing a catalog entry is as simple as swapping the `url` — no code changes needed.
// If you want to ship the animations with the site instead of hitting the CDN, download
// each JSON to `/public/lottie/<slug>.json` and change the URL to `/lottie/<slug>.json`.

export const LOTTIE_CATALOG = [
  // === Emotions & reactions ===
  { slug: "fire",         label_ar: "نار",          label_en: "Fire",         keywords: ["نار", "ناري", "حار", "مشتعل", "fire", "flame", "hot", "burn"],
    url: "https://assets3.lottiefiles.com/packages/lf20_2LdLki.json" },
  { slug: "heart",        label_ar: "قلب",          label_en: "Heart",        keywords: ["قلب", "حب", "عشق", "heart", "love", "like"],
    url: "https://assets9.lottiefiles.com/packages/lf20_ttvteyfs.json" },
  { slug: "star",         label_ar: "نجمة",         label_en: "Star",         keywords: ["نجم", "نجمة", "مميز", "star", "favorite", "rating"],
    url: "https://assets1.lottiefiles.com/packages/lf20_5tkzkblw.json" },
  { slug: "thumbs-up",    label_ar: "إعجاب",        label_en: "Thumbs Up",    keywords: ["إعجاب", "تمام", "ممتاز", "thumbs", "like", "approve"],
    url: "https://assets7.lottiefiles.com/packages/lf20_fikxlolr.json" },
  { slug: "clap",         label_ar: "تصفيق",        label_en: "Clap",         keywords: ["تصفيق", "مبروك", "شكراً", "clap", "applause", "congrats"],
    url: "https://assets3.lottiefiles.com/packages/lf20_2sxdsuxa.json" },

  // === Success / check / confirmation ===
  { slug: "check",        label_ar: "صح",           label_en: "Check",        keywords: ["صح", "موافق", "تم", "check", "success", "done", "confirm"],
    url: "https://assets6.lottiefiles.com/packages/lf20_kkflmtur.json" },
  { slug: "x-fail",       label_ar: "خطأ",          label_en: "Wrong",        keywords: ["خطأ", "رفض", "فشل", "خاطئ", "wrong", "error", "fail", "reject"],
    url: "https://assets9.lottiefiles.com/packages/lf20_qh5z2fdq.json" },

  // === Communication / ideas ===
  { slug: "lightbulb",    label_ar: "فكرة",         label_en: "Idea",         keywords: ["فكرة", "ابتكار", "اكتشاف", "idea", "light", "bulb", "innovation"],
    url: "https://assets2.lottiefiles.com/packages/lf20_z8xjhaeu.json" },
  { slug: "chat",         label_ar: "محادثة",       label_en: "Chat",         keywords: ["محادثة", "دردشة", "كلام", "رسالة", "chat", "talk", "message"],
    url: "https://assets4.lottiefiles.com/packages/lf20_zw6lfs.json" },
  { slug: "bell",         label_ar: "تنبيه",        label_en: "Notification", keywords: ["تنبيه", "إشعار", "جرس", "bell", "notification", "alert"],
    url: "https://assets5.lottiefiles.com/packages/lf20_xht1awqu.json" },

  // === Money / business ===
  { slug: "dollar",       label_ar: "دولار",        label_en: "Dollar",       keywords: ["دولار", "مال", "فلوس", "ربح", "dollar", "money", "cash", "profit"],
    url: "https://assets7.lottiefiles.com/packages/lf20_vhgbqj9p.json" },
  { slug: "chart-up",     label_ar: "ارتفاع",       label_en: "Growth",       keywords: ["نمو", "ارتفاع", "زيادة", "تقدم", "growth", "chart", "increase", "rise"],
    url: "https://assets3.lottiefiles.com/packages/lf20_qp1q7mct.json" },
  { slug: "chart-down",   label_ar: "انخفاض",       label_en: "Decline",      keywords: ["انخفاض", "هبوط", "خسارة", "decline", "fall", "loss"],
    url: "https://assets10.lottiefiles.com/packages/lf20_f0vfwvwx.json" },
  { slug: "target",       label_ar: "هدف",          label_en: "Target",       keywords: ["هدف", "تركيز", "وصول", "target", "goal", "aim", "focus"],
    url: "https://assets9.lottiefiles.com/packages/lf20_dxjm1xzo.json" },

  // === Time ===
  { slug: "clock",        label_ar: "وقت",          label_en: "Clock",        keywords: ["وقت", "ساعة", "زمن", "time", "clock", "hour"],
    url: "https://assets8.lottiefiles.com/packages/lf20_pbedb3jr.json" },
  { slug: "calendar",     label_ar: "تقويم",        label_en: "Calendar",     keywords: ["تقويم", "موعد", "تاريخ", "calendar", "date", "schedule"],
    url: "https://assets3.lottiefiles.com/packages/lf20_gkgqj2yq.json" },

  // === Learning / brain / focus ===
  { slug: "brain",        label_ar: "عقل",          label_en: "Brain",        keywords: ["عقل", "ذكاء", "تفكير", "brain", "mind", "smart"],
    url: "https://assets9.lottiefiles.com/packages/lf20_qlmkspzh.json" },
  { slug: "book",         label_ar: "كتاب",         label_en: "Book",         keywords: ["كتاب", "قراءة", "تعلم", "book", "read", "study"],
    url: "https://assets8.lottiefiles.com/packages/lf20_yypj2tps.json" },
  { slug: "rocket",       label_ar: "صاروخ",        label_en: "Rocket",       keywords: ["صاروخ", "انطلاق", "سرعة", "إطلاق", "rocket", "launch", "boost", "fast"],
    url: "https://assets5.lottiefiles.com/packages/lf20_p8bfn5tr.json" },

  // === Food / health ===
  { slug: "coffee",       label_ar: "قهوة",         label_en: "Coffee",       keywords: ["قهوة", "شاي", "صباح", "coffee", "tea", "morning"],
    url: "https://assets10.lottiefiles.com/packages/lf20_u4yrau.json" },
  { slug: "fitness",      label_ar: "رياضة",        label_en: "Fitness",      keywords: ["رياضة", "تمرين", "صحة", "fitness", "workout", "exercise", "health"],
    url: "https://assets1.lottiefiles.com/packages/lf20_ystsffqy.json" },

  // === Tools / tech ===
  { slug: "gear",         label_ar: "إعدادات",      label_en: "Settings",     keywords: ["إعدادات", "تحكم", "ترس", "settings", "gear", "config"],
    url: "https://assets5.lottiefiles.com/packages/lf20_mbrocypx.json" },
  { slug: "phone",        label_ar: "هاتف",         label_en: "Phone",        keywords: ["هاتف", "جوال", "موبايل", "اتصال", "phone", "mobile", "call"],
    url: "https://assets5.lottiefiles.com/packages/lf20_u25cckyh.json" },
  { slug: "laptop",       label_ar: "حاسوب",        label_en: "Laptop",       keywords: ["حاسوب", "كمبيوتر", "لاب توب", "laptop", "computer", "work"],
    url: "https://assets5.lottiefiles.com/packages/lf20_iv4dsx3q.json" },

  // === Misc ===
  { slug: "question",     label_ar: "سؤال",         label_en: "Question",     keywords: ["سؤال", "استفسار", "لماذا", "question", "why", "ask"],
    url: "https://assets3.lottiefiles.com/packages/lf20_s8qgcfbz.json" },
  { slug: "warning",      label_ar: "تحذير",        label_en: "Warning",      keywords: ["تحذير", "خطر", "انتبه", "warning", "danger", "alert"],
    url: "https://assets7.lottiefiles.com/packages/lf20_twijbubv.json" },
  { slug: "crown",        label_ar: "تاج",          label_en: "Crown",        keywords: ["تاج", "ملك", "أفضل", "crown", "king", "best", "premium"],
    url: "https://assets5.lottiefiles.com/packages/lf20_kcorshqd.json" },
  { slug: "gift",         label_ar: "هدية",         label_en: "Gift",         keywords: ["هدية", "مفاجأة", "عرض", "gift", "present", "surprise"],
    url: "https://assets2.lottiefiles.com/packages/lf20_ktzdq2ow.json" },
];

export function findLottieBySlug(slug) {
  return LOTTIE_CATALOG.find(it => it.slug === slug);
}

// Quick keyword search (case-insensitive, partial match on AR/EN keywords).
export function searchLottie(query) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return LOTTIE_CATALOG;
  return LOTTIE_CATALOG.filter(it =>
    it.slug.includes(q) ||
    it.label_ar.toLowerCase().includes(q) ||
    it.label_en.toLowerCase().includes(q) ||
    it.keywords.some(k => k.toLowerCase().includes(q))
  );
}
