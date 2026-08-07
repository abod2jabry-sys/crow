/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // سقف جسم الطلب المارّ عبر middleware/proxy.
    //
    // ⚠️ ثلاثة مطبّات اجتمعت هنا وكلّفت تشخيصاً طويلاً:
    //   ١) المفتاح يجب أن يكون **داخل experimental** — خارجها يُتجاهَل بصمت.
    //   ٢) الاسم في Next 16 هو `proxyClientMaxBodySize`؛
    //      `middlewareClientMaxBodySize` مهجور.
    //   ٣) وضع الاسمين معاً **يرمي خطأ** ويمنع الإقلاع.
    // العَرَض عند الخطأ: يبقى السقف 10MB الافتراضي، فيُقتطع الجسم ويفشل
    // formData() بـ«TypeError: Failed to parse body as FormData» — رسالة لا
    // تذكر الحجم إطلاقاً. اللوق وحده يكشفها:
    //   "Request body exceeded 10MB for /api/lipsync/ingest"
    //
    // لماذا 512mb: رفع الفيديو الرئيسي مجزّأ (8MB للقطعة) فالافتراضي كان
    // يكفيه، لكن **اللبسنق يرفع الصوت + الفيديو في طلب واحد** — فيديو 23MB
    // كان يفشل. هذا سقف عبور لا تخزين؛ الملفات الضخمة تبقى على المسار المجزّأ.
    proxyClientMaxBodySize: '512mb',
    serverActions: {
      bodySizeLimit: '10gb',
    },
  },
};

export default nextConfig;
