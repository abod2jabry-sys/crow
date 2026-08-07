// credit-costs.js — جدول أسعار العمليات بالكردت. **مصدر واحد** يقرأه الطرفان:
// السيرفر (للخصم الفعلي) والعميل (لعرض السعر على الأزرار).
//
// كان الجدول داخل credits-client.js وحده ("use client")، فما كان السيرفر يقدر
// يستورده — ولذلك صار الخصم كله بالعميل، وهذا يعني أن استدعاء الـAPI مباشرة
// (curl) ينفّذ العملية بلا خصم. الجدول هنا بلا "use client" فيستورده الاثنان.
//
// المرجع التجاري: تسعير-التكاليف.md §٤٫٥ (١ كردت = ~$0.01) وقسم #pricing
// بالصفحة الرئيسية — عدّل الثلاثة معاً.

export const CREDIT_COSTS = {
  chat: 5,           // أمر شات AI
  brollPexels: 3,    // لقطة بيرول جاهزة (بحث + فحص بصري)
  userBroll: 2,      // لقطة من مكتبة المستخدم (تحليل + توزيع)
  headline: 2,       // هدلاينات جديدة
  motionAI: 3,       // موشن AI مخصص / إعادة توليد
  icons: 1,          // اقتراح أيقونات AI
  recut: 8,          // إعادة قص ذكي
  audioEnhance: 10,  // تحسين الصوت (GPU)
  podcastAnalyze: 15,
  podcastShort: 25,
  lipsyncPerMin: 35, // لكل دقيقة صوت
  brollAI: 120,      // توليد لقطة بيرول بالـAI
};

// مفتاح العملية → اسم الـaction المسجَّل في credit_ledger.
// الأسماء مطابقة لما كان العميل يرسله سابقاً حتى تبقى تقارير /admin
// (ACTION_COST_USD في credits.js) متصلة بالسجل التاريخي بلا انقطاع.
export const CREDIT_ACTIONS = {
  chat: "chat",
  brollPexels: "broll-replace",
  userBroll: "userBroll",
  headline: "headline",
  motionAI: "motion-regen",
  icons: "icons-propose",
  recut: "recut",
  audioEnhance: "audio-enhance",
  podcastAnalyze: "podcast",
  podcastShort: "podcastShort",
  lipsyncPerMin: "lipsync",
  brollAI: "broll-ai",
};
