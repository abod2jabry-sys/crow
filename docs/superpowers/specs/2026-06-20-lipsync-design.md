# ميزة اللبسنق (Lip-sync) — تصميم

> مرحلة قبل المونتاج الأساسي (شبيهة بالبودكاست): المستخدم يسجّل/يرفع صوتاً + يرفع فيديو فيه وجه، فالنظام يركّب الصوت على الوجه عبر **fal-ai/latentsync** ويعرض النتيجة، ثم «افتح في المحرّر» ينشئ مشروعاً عادياً يدخل نفس الـ pipeline.
>
> التاريخ: 2026-06-20 · الحالة: معتمد، بانتظار خطة التنفيذ.

---

## 1) الهدف والمستخدم

للناس اللي **ما يبون يصوّرون تيك متكلّم كامل**: يسجّلون صوتهم (السكربت) ويرفعون مقطع فيديو قصير فيه وجههم، فالنظام يولّد فيديو متحدّث متزامن الشفايف مع الصوت. النتيجة تدخل المحرّر الأساسي لإكمال المونتاج (قص/كابشن/موشن/بي رول…).

**نطاق الإصدار الأول:** **فيديو فقط** (latentsync = فيديو→فيديو). دعم الصورة الثابتة (image-to-talking-head) **مؤجَّل** لمرحلة لاحقة لأنه يحتاج موديلاً مختلفاً.

**خارج النطاق (YAGNI الآن):** توليد صوت من نص (TTS) · دعم الصورة الثابتة · رفع عدة مقاطع/دمجها · تقطيع الفيديوهات الطويلة (chunks).

---

## 2) تجربة المستخدم (UX)

نمط مطابق للبودكاست: `upload → progress polling → preview → افتح في المحرّر`.

1. **بطاقة في `/projects`**: «🎤 لبسنق — صوّتك على فيديوك» تفتح `/lipsync/upload`. (بطاقة نقطة-بداية مستقلة مثل بطاقة البودكاست، ليست `mode`.)
2. **`/lipsync/upload`**:
   - **الصوت**: تسجيل مباشر بالمايك (MediaRecorder) **أو** رفع ملف صوتي.
   - **الفيديو**: رفع فيديو فيه وجه واضح يتحرّك. نصيحة في الواجهة: «وجه واضح، إضاءة جيدة، شخص واحد».
   - **تقدير التكلفة** يظهر فور معرفة مدّة الصوت.
   - زر «أنشئ اللبسنق» → `POST /api/lipsync/ingest` → ينقل فوراً لـ `/lipsync/<id>`.
3. **`/lipsync/[id]`**: شريط تقدّم (polling كل ~2.5s) ثم **معاينة النتيجة** (مشغّل فيديو) + زرّان:
   - «⬇️ تحميل» (نتيجة mp4).
   - «🎬 افتح في المحرّر» → `POST /api/lipsync/clip` → ينشئ مشروعاً عادياً ويوجّه لـ `/processing/<projectId>`.

---

## 3) المعمار التقني

### 3.1 الصفحات (جديدة)
- `src/app/lipsync/upload/page.js`
- `src/app/lipsync/[id]/page.js`

### 3.2 الـ API endpoints (جديدة، تحت `src/app/api/lipsync/`)

| Endpoint | الوظيفة |
|---|---|
| `POST /api/lipsync/ingest` | يحفظ الصوت+الفيديو في `lipsync/<id>/`، يجهّز الميديا، يرفعها لـ fal، يستدعي latentsync، ينزّل النتيجة. يعمل **بالخلفية بلا await** ويحدّث `progress.json`. يرجع `{ id }` فوراً. |
| `GET /api/lipsync/progress?id=` | قراءة `progress.json` → `{ progress, status, label, error? }`. (`status`: `processing` \| `ready` \| `failed`) |
| `GET /api/lipsync/data?id=` | جلب `meta.json` (مدّة الصوت، الحالة، اسم الملف) للعرض. |
| `GET /api/lipsync/file?id=` | بثّ `result.mp4` للمعاينة/التحميل (Range-aware). |
| `POST /api/lipsync/clip` | إنشاء مشروع عادي: نسخ `result.mp4` → `projects/<projectId>/input.mp4` + `meta.json` (مع `source.kind="lipsync"`) ثم توجيه لـ `/processing/<projectId>`. |

### 3.3 المكتبة (جديدة): `src/lib/lipsync.js`
نمط مطابق لـ `src/lib/podcast.js`. الدوال:
- `prepareMedia(dir, { audioPath, videoPath })` → تطبيع الصيغ + **مطابقة المدّة** → يرجع `{ preparedVideoPath, preparedAudioPath, audioDuration }`.
- `runLatentSync({ videoPath, audioPath, onProgress })` → رفع لـ fal + `fal.subscribe` + تنزيل النتيجة → يرجع مسار `result.mp4`.
- `probeDuration(path)` (ffprobe) — أو إعادة استخدام الموجودة في `podcast.js` إن مناسب.

### 3.4 تكامل fal
- حزمة npm: **`@fal-ai/client`**.
- مفتاح البيئة: **`FAL_KEY`** (مضاف فعلاً في `.env.local`). الكلاينت يقرأه تلقائياً، أو نمرّره صراحة `fal.config({ credentials: process.env.FAL_KEY })`.
- التسلسل داخل `runLatentSync`:
  1. `const videoUrl = await fal.storage.upload(<prepared_video file>)`
  2. `const audioUrl = await fal.storage.upload(<prepared_audio file>)`
  3. `const r = await fal.subscribe("fal-ai/latentsync", { input: { video_url: videoUrl, audio_url: audioUrl }, onQueueUpdate: ... })`
  4. تنزيل `r.data.video.url` (أو `r.video.url` حسب شكل الرد) → `lipsync/<id>/result.mp4`.
- **مرونة الرد**: نتعامل مع احتمال اختلاف بنية الرد (`r.data.video.url` مقابل `r.video.url`) بقراءة دفاعية.

---

## 4) معالجة الميديا (تفصيل حرج)

### 4.1 مطابقة المدّة (`prepareMedia`)
طول النتيجة = **طول الصوت** دائماً (ليطلع كل الكلام).
- **الفيديو أقصر من الصوت** → تكرار الفيديو (ffmpeg `-stream_loop`) ثم قصّه على طول الصوت بالضبط.
- **الفيديو أطول من الصوت** → قصّه على طول الصوت.
- v1: تكرار بسيط (loop). تحسين «boomerang» (تقديم/عكس لتنعيم الوصلة) مؤجَّل.

### 4.2 تطبيع الصيغ
- صوت المتصفّح (webm/opus) → **mp3** عبر ffmpeg (latentsync يقبل mp3/wav/m4a/aac/ogg).
- الفيديو → **mp4** (h264) إن لم يكن كذلك (latentsync يقبل mp4/mov/webm/m4v).

### 4.3 مجلد العمل `lipsync/<id>/`
```
meta.json          { id, status, audioDuration, createdAt, error? }
progress.json      { progress, status, label, error? }
audio.mp3          الصوت المطبَّع
source_video.mp4   الفيديو الخام بعد التطبيع
prepared_video.mp4 الفيديو بعد مطابقة المدّة (يُرسل لـ fal)
result.mp4         ناتج latentsync
```
> ملاحظة تنفيذ: يُحدَّد جذر التخزين بنفس آلية مجلد البودكاست الحالي (يُتحقَّق منه أثناء التنفيذ ويُطابَق).

---

## 5) التكلفة والحدود
- تسعير latentsync: **حتى ٤٠ث = \$0.20**، وبعدها **\$0.005/ثانية** (دقيقتان ≈ \$0.60).
- يُعرض تقدير التكلفة في `/lipsync/upload` بعد معرفة مدّة الصوت.
- **سقف ليّن**: تحذير لو الصوت أطول من ~٥ دقائق (بلا منع، وبلا تقطيع chunks في v1).
- معالجة الأخطاء: أي فشل (رفع fal، استدعاء، تنزيل) → `progress.json.status="failed"` + رسالة عربية واضحة في `/lipsync/<id>`.

---

## 6) التكامل مع المحرّر
- `POST /api/lipsync/clip` ينشئ مشروعاً عاديًا تماماً مثل البودكاست:
  - `projects/<projectId>/input.mp4` = `result.mp4`.
  - `meta.json` يحمل `source: { kind: "lipsync", lipsyncId, audioDuration }` و`mode: "ai"` (افتراضي).
- يدخل نفس الـ pipeline (`/api/process` خطوة 0 فما فوق) بلا أي تفريع خاص.

---

## 7) الملفات (جديدة/معدّلة)
**جديدة:**
- `src/app/lipsync/upload/page.js`
- `src/app/lipsync/[id]/page.js`
- `src/app/api/lipsync/ingest/route.js`
- `src/app/api/lipsync/progress/route.js`
- `src/app/api/lipsync/data/route.js`
- `src/app/api/lipsync/file/route.js`
- `src/app/api/lipsync/clip/route.js`
- `src/lib/lipsync.js`

**معدّلة:**
- `src/app/projects/page.js` (بطاقة نقطة-بداية جديدة).
- `package.json` (`@fal-ai/client`).
- `.env.local` (`FAL_KEY` — ✅ مضاف).
- `ARCHITECTURE.md` (توثيق الميزة + `FAL_KEY` في §11، وصف موجز في §7 مع البودكاست).

---

## 8) معايير القبول (Acceptance)
1. من `/projects` → بطاقة اللبسنق تفتح `/lipsync/upload`.
2. تسجيل صوت بالمايك **أو** رفع ملف صوتي يعمل، ويُعرض تقدير التكلفة.
3. رفع فيديو + «أنشئ اللبسنق» → ينتقل لـ `/lipsync/<id>` ويظهر تقدّم حقيقي.
4. عند الجاهزية: تُعرض نتيجة لبسنق **شفايفها متزامنة** مع الصوت، وطولها = طول الصوت.
5. «افتح في المحرّر» ينشئ مشروعاً يفتح في `/editor/<id>` ويشتغل بكل ميزات المونتاج.
6. الفشل (مفتاح خاطئ/خطأ شبكة) يظهر رسالة عربية واضحة، لا تعليق صامت.

---

## 9) مخاطر/ملاحظات
- **بنية رد fal** قد تختلف عن المتوقع → قراءة دفاعية + لوق واضح.
- **جودة latentsync** تعتمد على وضوح الوجه في فيديو المصدر → نصيحة في الواجهة + (اختياري لاحقاً) فحص وجه باستخدام `detect-faces` الموجود.
- **مطابقة المدّة بالتكرار** قد تُحدث وصلة مرئية عند نقطة اللوب → مقبول في v1، تحسين boomerang لاحقاً.
- **التكلفة** مدفوعة لكل طلب → عرض التقدير قبل التأكيد ضروري.
