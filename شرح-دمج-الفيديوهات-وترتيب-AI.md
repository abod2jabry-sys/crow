# شرح ميزة: رفع عدة فيديوهات = فيديو واحد + ترتيب الـAI

> **للشات الجديد:** اقرأ هذا الملف كاملاً قبل أي تعديل. كل ما تحتاجه لفهم الميزة وحالتها هنا.
> الردود بالعربي. اشتغل باستقلالية واتخذ القرارات بنفسك. **لا تقتل سيرفر المستخدم** (يحجز المنفذ ويعيد التشغيل تلقائياً عبر supervisor).

---

## 1) نبذة سريعة (TL;DR)

لما يرفع المستخدم **فيديوهين أو أكثر** في صفحة الرفع، المفروض تنصهر في **فيديو واحد متّصل**
يدخل الـ pipeline كأنه تسجيل واحد (مو معالجة فيديو أول كامل ثم الثاني). والـ**AI يقرّر ترتيبها
السردي الصحيح من النص** (مو ترتيب الرفع). لو رفع **فيديو واحد فقط** → الأسلوب القديم بلا أي دمج.

**الحالة: ✅ مكتملة ومُختبَرة E2E.** (الدمج + الترتيب + crop-fill + الصوت + حذف المؤقتات.)

---

## 2) المشروع

- المسار: `/Users/aboaljabr/Documents/مونتاج موقع ٢/video-editor`
- الستاك: Next.js 16 (App Router) + React 19، السيرفر على المنفذ **3005**.
- ffmpeg: `node_modules/ffmpeg-static/ffmpeg` — ffprobe: `node_modules/@ffprobe-installer/darwin-arm64/ffprobe`.
- تفريغ الصوت: Groq (`GROQ_API_KEY` في `.env.local`) عبر `src/lib/podcast.js` → `transcribeAudio`.
- الـAI: `src/lib/claude.js` → `claudeChat` (يستخدم `ANTHROPIC_API_KEY` مباشرة).

---

## 3) كيف تشتغل الميزة (التدفّق)

### أ) صفحة الرفع — `src/app/upload/page.js`
الدالة `handleUpload` تنسّق العملية:
1. `uploadOne(files[0])` → يرفع الفيديو الأول كمشروع أساسي ويرجع `mainId`.
2. لكل فيديو إضافي `files[1..N]`: `uploadOne(...)` → يرفعه **كمشروع مؤقّت مستقل** ويجمع `extraIds`.
3. لو فيه إضافات: `concatExtras(mainId, extraIds)` → POST **JSON** `{projectId, extraProjectIds}`.
4. `uploadShots(mainId)` (لقطات الـ B-roll لو موجودة) → ثم تحويل لـ `/processing/${mainId}`.

> **فيديو واحد:** ما فيه `extraIds`، فما ينستدعى الدمج إطلاقاً = الأسلوب القديم تماماً.

### ب) نقطة الدمج — `src/app/api/project/concat-extra-videos/route.js`
يستقبل **JSON** `{ projectId, extraProjectIds }`:
1. `inputPath` = `projects/<projectId>/input.mp4` (الأساسي).
2. كل ID إضافي → `projects/<tid>/input.mp4` (الفيديوهات المؤقتة).
3. `all = [inputPath, ...extraPaths]`.
4. **`aiOrder(all)`** — يرتّب الأجزاء بالـAI (التفصيل تحت)، ثم `all = order.map(...)`.
5. دمج بفلتر **crop-fill** (يملأ الإطار ويقصّ الزائد — **بلا حواف سودا**):
   `scale=W:H:force_original_aspect_ratio=increase,crop=W:H,setsar=1,fps=FPS`
   (الهدف = أبعاد الفيديو الأساسي W/H/fps).
6. الصوت: لكل مقطع `aresample=44100`؛ والمقاطع بلا صوت تأخذ `anullsrc` + **`apad=whole_dur=<dur>`**.
   ⚠️ **`apad` بدون `whole_dur` يعلّق ffmpeg للأبد** — لا تشيل `whole_dur`.
7. `concat=n=N:v=1:a=1` → يستبدل `input.mp4` بالمدموج، **يحذف المشاريع المؤقتة** (`rm -rf`)،
   ويحدّث `meta.concatenatedParts`.

### ج) ترتيب الـAI — `aiOrder()` (نفس الملف، أعلى `POST`)
- لكل جزء: `transcribeSnippet()` = يقتطع أول **50s** صوت → Groq → أول 600 حرف من النص.
- يبني prompt يعطي Claude بدايات النصوص ويطلب **ترتيب الفهارس السردي الصحيح** كـ JSON array مثل `[1,0]`.
- **fallback آمن** يرجع لترتيب الرفع (identity) في كل هذي الحالات (لا يكسر الدمج أبداً):
  - أقل من جزأين.
  - تفريغ ناقص (أي جزء رجع نص فاضي).
  - رد الـAI ما فيه array صالح، أو ترتيب غير صالح (تكرار/طول مختلف/فهرس خارج المدى).

---

## 4) العقد (Contract) — مهم جداً

- نقطة الدمج تقرأ **`request.json()`** فقط. **لا تختبرها بـ multipart/`-F`** —
  بيطلع خطأ `No number after minus sign in JSON` (هذا كان سبب «الكسر» الوهمي سابقاً، مو خلل حقيقي).
- الجسم الصحيح:
  ```json
  { "projectId": "<main>", "extraProjectIds": ["<temp1>", "<temp2>"] }
  ```
- كل `extraProjectId` = مشروع مؤقّت فيه `input.mp4` فقط؛ يُحذف بعد الدمج.

---

## 5) الاختبار (أوامر مؤكَّدة)

**دمج بسيط (يتأكد من الأبعاد/الصوت/الحذف):**
```bash
cd "/Users/aboaljabr/Documents/مونتاج موقع ٢/video-editor"
F="node_modules/ffmpeg-static/ffmpeg"
mkdir -p projects/_m projects/_e
"$F" -y -f lavfi -i testsrc=size=1080x1920:rate=30 -f lavfi -i sine=frequency=440:duration=3 -t 3 -pix_fmt yuv420p -c:a aac projects/_m/input.mp4
"$F" -y -f lavfi -i testsrc2=size=1920x1080:rate=25 -f lavfi -i sine=frequency=330:duration=2 -t 2 -pix_fmt yuv420p -c:a aac projects/_e/input.mp4
printf '{"id":"_m"}' > projects/_m/meta.json
curl -s -X POST http://localhost:3005/api/project/concat-extra-videos \
  -H "Content-Type: application/json" \
  -d '{"projectId":"_m","extraProjectIds":["_e"]}'
# المتوقّع: {"success":true,"parts":2}  والناتج ~5s و 1080x1920 و _e محذوف
```
**النتائج المؤكَّدة:** المدّة 5.04s، الأبعاد 1080×1920 (بلا سواد)، صوت سليم، المشروع المؤقت محذوف.

**اختبار ترتيب الـAI (رفع مقلوب):** رُفعت الخاتمة كأساسي والمقدمة كإضافي، فالمدموج **بدأ بالمقدمة**
→ الـAI رتّبهما صح. (تفريغ أول 4s من المدموج طابق نص المقدمة.)

---

## 6) مزايا مرتبطة أُنجزت في نفس الدفعة

- **سحب-إفلات لقطة من الجهاز على التايم لاين:** موجود في `Timeline.jsx` (صف «طبقات» + زر «رفع +») —
  يرفع الملف عند موضع الإفلات عبر `/api/project/upload-broll`. ✅
- **خانة الرفع** (`upload/page.js`): قسم B-roll أكبر/أوضح + سحب-إفلات + صور مصغّرة + أسماء،
  وزر البدء **تحت** بعد اللقطات. ✅
- **توزيع B-roll** (`src/app/api/project/analyze-place-user-brolls/route.js`): مسافة تكيّفية
  `= المدة/(عدد+1)`، منع منطقة الهوك (<4s)، ترتيب يسار→يمين، مو شرط يستعمل الكل.
  المطابقة عبر `claudeChat` + حارس «لا حذف عند فشل المطابقة». حدود الرفع 60s/200MB. ✅
- **تعديل نص كل موشن منفصل** (`src/app/api/project/edit-motion-text/route.js`): per `motionIndex`
  لكل القوالب (incl. `gold-price`)، عبر context menu «عدّل النصوص». مُختبَر. ✅

---

## 7) المتبقّي — بند واحد فقط: #12 تعليق التشغيل بالمعاينة (اللاج)

- **السبب المرجّح:** `postMessage` لكل iframes (موشن/بيرول/كابشن) كل ~33ms + إعادة رندر React.
- **خطة الحل:** batch/skip للـ`postMessage` عند delta صغير + memoize للأوفرلي + تقليل التردّد.
- **يحتاج بروفايلنق** في المتصفّح (preview tools / DevTools) لتأكيد عنق الزجاجة قبل التعديل.

---

## 8) قواعد وقيود لا تكسرها

- **المعاينة == الرندر** (القاعدة الذهبية): أي منطق توقيت/تخطيط مشترك بين المعاينة والرندر —
  مصدر واحد (`overlay-timing.js`, `broll-layer.js`, `caption-layer.js`). لا نسختين.
- **لا تعيد توليد الكابشن** (step 4) على مشروع راضٍ عنه المستخدم.
- **لا تقتل عملية السيرفر** على 3005 (المستخدم عنده supervisor يعيد التشغيل).
- موقع SaaS لـ100+ متزامن: رسائل المستخدم ودّية بلا تفاصيل تقنية، والتفاصيل في الكونسول فقط.
- لا تلتزم بـ commit إلا لو طلب المستخدم صراحةً.

---

## 9) كيف يكمل الشات الجديد

ابدأ بـ: «اقرأ `شرح-دمج-الفيديوهات-وترتيب-AI.md`» ثم اطلب الشغلة المحددة (مثلاً: حلّ اللاج #12،
أو تحسين دقّة ترتيب الـAI، أو تعديل سلوك الدمج). الملفات الأساسية للميزة:
- `src/app/api/project/concat-extra-videos/route.js` (الدمج + `aiOrder`)
- `src/app/upload/page.js` (`handleUpload` / `uploadOne` / `concatExtras`)
