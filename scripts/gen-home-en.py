# -*- coding: utf-8 -*-
# توليد public/home-en.html من public/home.html — قاموس §6 من خطة تطوير الصفحة الرئيسية.
# الصفوف المعلّمة (محدّث) تقابل النصوص العربية المحسّنة في §4.
# ⚠️ ممنوع في الإنجليزية: " و \ و </script> حرفياً (تكسر JSON المهرّب).
import sys

SRC = "public/home.html"
DST = "public/home-en.html"

TR = {
    # ناف بار + عام
    "مونتاج": "Montage",
    "كيف يعمل": "How it works",
    "الأعمال": "Showcase",
    "المميزات": "Features",
    "تواصل معنا": "Contact us",
    "تواصل": "Contact",
    "ابدأ الآن": "Get started",
    # الهيرو (محدّث §4)
    "مونتاج بالذكاء الاصطناعي — بدون ما تفتح برنامج مونتاج": "AI video editing — without opening an editing app",
    "ارفع لقطاتك الخام، واستلم ريل": "Upload your raw footage, get back a reel",
    "جاهز للنشر على كل المنصّات": "Ready to post on every platform",
    "جاهز للنشر": "ready to post",
    "مليت من ساعات المونتاج؟ ارفع لقطاتك ويطلع لك فيديو ممنتَج بالكامل — قص، كابشن، موسيقى، وتأطير للريلز والشورتس. أنت تبدع، وإحنا نمنتج.":
        "Tired of hours of editing? Upload your footage and get back a fully edited video — cuts, captions, music, and framing for Reels and Shorts. You create, we do the editing.",
    "جرّب أول فيديو مجاناً": "Try your first video free",
    "شاهد الأعمال": "See the work",
    "معاينة • 4K": "Preview • 4K",
    # كيف يعمل (محدّث §4)
    "ثلاث خطوات، وأنت قاعد — وفيديوك جاهز": "Three steps while you sit back — and your video is ready",
    "من اللقطات الخام إلى محتوى احترافي — بدون برامج معقّدة ولا خبرة مونتاج.":
        "From raw footage to professional content — no complex software, no editing skills.",
    "ارفع لقطاتك": "Upload your footage",
    "ارفع الفيديوهات الخام من أي جهاز، بأي مدة وبأي ترتيب — ونحن نتولّى الفرز.":
        "Upload raw videos from any device, any length, any order — we handle the sorting.",
    "الذكاء الاصطناعي يمنتج": "The AI does the editing",
    "قصّ تلقائي للقطات، ترجمة وكابشن، موسيقى ومؤثرات، وتدرّج لوني سينمائي.":
        "Automatic cuts, subtitles and captions, music and effects, and cinematic color grading.",
    "استلم وانشر": "Get it and publish",
    "حمّل الفيديو جاهزاً بصيغة كل منصّة — ريلز عمودي، شورتس، أو أفقي لليوتيوب.":
        "Download your video ready for every platform — vertical Reels, Shorts, or landscape for YouTube.",
    # الأعمال
    "فيديوهات صُنعت بالكامل تلقائياً": "Videos made fully automatically",
    "عيّنة من أنواع المحتوى يلي بننتجها يومياً لصنّاع محتوى مثلك.":
        "A sample of the content we produce daily for creators like you.",
    # المميزات
    "كل أدوات المونتاج، في مكان واحد": "Every editing tool, in one place",
    "ذكاء اصطناعي مدرّب على محتوى المنصّات — يفهم الإيقاع، والترند، والجمهور.":
        "AI trained on platform content — it gets pacing, trends, and audience.",
    "مونتاج تلقائي ذكي": "Smart automatic editing",
    "يختار أفضل اللقطات ويرتّبها في قصّة متماسكة بإيقاع يشدّ المشاهد.":
        "Picks the best shots and arranges them into a tight story with a pace that hooks viewers.",
    "ترجمة وكابشن تلقائي": "Automatic subtitles and captions",
    "كابشن متحرّك ودقيق بالعربي والإنجليزي، يزيد التفاعل ووقت المشاهدة.":
        "Accurate animated captions in Arabic and English that boost engagement and watch time.",
    "موسيقى ومؤثرات": "Music and effects",
    "مكتبة أصوات خالية من الحقوق، تُختار وتُزامن تلقائياً مع إيقاع الفيديو.":
        "A royalty-free sound library, auto-selected and synced to the video rhythm.",
    "تدرّج لوني سينمائي": "Cinematic color grading",
    "لمسة ألوان احترافية تعطي محتواك طابعاً سينمائياً يميّزك عن الباقي.":
        "A pro color touch that gives your content a cinematic feel that sets you apart.",
    "إعادة تأطير تلقائي": "Automatic reframing",
    "نسخة عمودية للريلز وأفقية لليوتيوب من ملف واحد — بضغطة زر.":
        "A vertical Reels cut and a landscape YouTube cut from one file — in a click.",
    "تسليم سريع": "Fast delivery",
    "فيديوهاتك جاهزة خلال دقائق لا أيام — وانشرها مباشرة على كل المنصّات.":
        "Your videos ready in minutes, not days — and publish straight to every platform.",
    # الباقات
    "الباقات": "Plans",
    "اشتراك واضح، بلا مفاجآت": "Clear pricing, no surprises",
    "كل فيديو بمعالجته الكاملة مشمول في باقتك — والكردت للإضافات الذكية. الكردت غير المستخدم في فيديو يبقى في رصيدك.":
        "Every video with full processing is included in your plan — credits are for smart extras. Unused credits stay in your balance.",
    "الأساسية": "Basic",
    "/ شهرياً": "/ month",
    "لصانع المحتوى المستقل": "For the independent creator",
    "١٠ فيديوهات": "10 videos",
    "شهرياً (حتى ١٠ دقائق للفيديو)": "per month (up to 10 minutes each)",
    "٣٠٠ كردت": "300 credits",
    "للإضافات الذكية": "for smart extras",
    "قص ذكي وكابشن وموشن وبيرول تلقائي — مشمول بالكامل":
        "Smart cuts, captions, motion, and b-roll — fully included",
    "تصدير بجودة كاملة بلا علامة مائية": "Full-quality export, no watermark",
    "الأفضل قيمة": "Best value",
    "الاحترافية": "Pro",
    "لصنّاع المحتوى المتفرغين والفرق": "For full-time creators and teams",
    "١٥ فيديو": "15 videos",
    "٥٠٠ كردت": "500 credits",
    "كل مزايا الباقة الأساسية": "Everything in Basic",
    "أولوية في طابور المعالجة": "Priority in the processing queue",
    # الكردت
    "وش تسوي بالكردت؟": "What can you do with credits?",
    "تُخصم فقط عند الاستخدام": "Charged only when you use them",
    "أيقونات متحركة AI": "AI animated icons",
    "١ كردت": "1 credit",
    "لقطة من مكتبتك الخاصة": "A shot from your own library",
    "٢ كردت": "2 credits",
    "هدلاينات جديدة": "New headlines",
    "لقطة بيرول جاهزة": "A ready b-roll shot",
    "٣ كردت": "3 credits",
    "موشن AI مخصص": "Custom AI motion",
    "أمر شات AI": "An AI chat command",
    "٥ كردت": "5 credits",
    "إعادة قص ذكي": "Smart re-cut",
    "٨ كردت": "8 credits",
    "تحسين الصوت": "Audio enhancement",
    "١٠ كردت": "10 credits",
    "تحليل حلقة بودكاست": "Podcast episode analysis",
    "١٥ كردت": "15 credits",
    "شورت بودكاست": "A podcast short",
    "٢٥ كردت": "25 credits",
    "لبسنق (لكل دقيقة)": "Lip-sync (per minute)",
    "٣٥ كردت": "35 credits",
    "توليد لقطة بيرول بالAI": "AI-generated b-roll shot",
    "١٢٠ كردت": "120 credits",
    "قوالب الموشن الجاهزة، المؤثرات الصوتية، تعديل النصوص، وسحب اللقطات على التايم لاين — مجانية دائماً وبلا كردت.":
        "Ready motion templates, sound effects, text editing, and dragging clips on the timeline — always free, no credits.",
    # CTA الختامي (محدّث §4)
    "وقتك أغلى من المونتاج. خلّي فيديوك القادم احترافي بضغطة.":
        "Your time is worth more than editing. Make your next video professional in one click.",
    "جرّب مجاناً وشوف الفرق من أول فيديو.": "Try it free and see the difference from your first video.",
    "احجز عرضاً توضيحياً": "Book a demo",
    "بدون بطاقة ائتمان · إلغاء في أي وقت": "No credit card · cancel anytime",
    # تسميات كروت الأعمال (داخل JS literals — غير مذكورة بجدول §6، أُضيفت بالتنفيذ)
    "ريلز • أزياء": "Reels • Fashion",
    "شورتس • طبخ": "Shorts • Cooking",
    "تيك توك • سفر": "TikTok • Travel",
    "إعلان • منتج": "Ad • Product",
    "يوتيوب • مراجعة": "YouTube • Review",
    "ريلز • لياقة": "Reels • Fitness",
    # الفوتر
    "مونتاج بالذكاء الاصطناعي لصنّاع المحتوى. اصنع أكثر، بوقت أقل.":
        "AI video editing for content creators. Make more, in less time.",
    "المنتج": "Product",
    "الأسعار": "Pricing",
    "الشركة": "Company",
    "من نحن": "About",
    "الوظائف": "Careers",
    "المدوّنة": "Blog",
    "قانوني": "Legal",
    "الخصوصية": "Privacy",
    "الشروط": "Terms",
    "© 2026 مونتاج. جميع الحقوق محفوظة.": "© 2026 Montage. All rights reserved.",
}

# فحص أمان القاموس
for ar, en in TR.items():
    if '"' in en or "\\" in en or "</script>" in en:
        print(f"❌ ترجمة تحوي محارف خطرة: {en[:60]}")
        sys.exit(1)

html = open(SRC, encoding="utf-8").read()

missing = [ar for ar in TR if ar not in html]
if missing:
    print("⚠️ مفاتيح غير موجودة بالمصدر (تحقّق منها):")
    for m in missing:
        print("   -", m[:70])

# الأطول أولاً حتى لا يُستبدل نص جزئي
for ar in sorted(TR, key=len, reverse=True):
    html = html.replace(ar, TR[ar])

# قلب الاتجاه واللغة — الصيغتان المهرّبة وغير المهرّبة
html = html.replace('dir=\\"rtl\\"', 'dir=\\"ltr\\"').replace('lang=\\"ar\\"', 'lang=\\"en\\"')
html = html.replace('dir="rtl"', 'dir="ltr"').replace('lang="ar"', 'lang="en"')

open(DST, "w", encoding="utf-8").write(html)
print(f"✅ تم توليد {DST}")
