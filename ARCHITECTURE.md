# 🏛️ معمار الموقع — Video Editor SaaS (المرجع الكامل)

> **اقرأ هذا الملف كاملاً قبل أي تعديل.** غرضه: أي شات جديد يفهم **هيكلة الموقع، ميزاته، وكيف تشتغل** — بدون قراءة كل الكود. إذا فهمت هذا الملف، تعرف وين تعدّل وكيف بدون ما تكسر شي.
>
> آخر تحديث: جلسة 2026-06-20.

---

## 0) ⚠️ قواعد ذهبية — التزم فيها حرفياً

1. **هذا منتج SaaS سيُطلق لناس كثير وقيمته عالية.** كل تفصيلة تهم. ممنوع تترك خللاً صغيراً.
2. **لا تعمل أي شي بدون ما تفهمه.** اقرأ الكود الفعلي، تتبّع البيانات، تأكّد من السبب الجذري قبل أي إصلاح.
3. **تأكّد من المستخدم** قبل القرارات الكبيرة أو الغامضة أو ما يصعب التراجع عنه. لكن **اشتغل باستقلالية** في التفاصيل الواضحة (لا تكثر أسئلة).
4. **راجع ورا شغلك.** تحقّق **فعلياً** (curl / إعادة معالجة / استخراج فريمات / lint) — لا تكتفِ بالنظر للكود. «اشتغل» تعني «اشتغل ومُتحقَّق».
5. **القاعدة الذهبية: المعاينة == الرندر.** أي شي يظهر في معاينة المحرّر لازم يطلع **حرفياً نفسه** في الفيديو المُصدَّر. لكل طبقة **مصدر منطق واحد مشترك** بين الجهتين — ممنوع نسختين (انظر §6).
6. **اللغة: رُد بالعربي.**
7. **بيئة التشغيل:** `unset ANTHROPIC_API_KEY` قبل `npm run dev` (Claude Code يصدّرها فاضية فتكسر استدعاءات Claude). جاهز في `.claude/launch.json`. السيرفر على **بورت 3005**. **لا توقف سيرفر المستخدم لو شغّال.**

---

## 1) ما هو المشروع؟

محرّر فيديو ذكي (SaaS) لصنّاع المحتوى العرب. المستخدم يرفع فيديو **متحدّث** (talking head)، والنظام تلقائياً:
- يفرّغ الصوت (ElevenLabs Scribe v2)
- يكتشف السكتات والتكرارات ويقصّها بذكاء
- يولّد عناوين (هدلاين) + موشن جرافيكس + لقطات بي رول + كابشن + هوك + ساوند إفكت + أيقونات متحركة
- يعرض **معاينة حية** بكل الطبقات
- يصدّر فيديو نهائي **مطابق ١٠٠٪** للمعاينة

**Stack:** Next.js 16 (App Router) · React 19 · `@anthropic-ai/sdk` (Claude) · ElevenLabs · Pexels · ffmpeg-static + fluent-ffmpeg · HyperFrames CLI (الرندر) · GSAP · Zustand+zundo (تخزين المحرّر + undo).

---

## 2) خريطة الصفحات (Routes)

| الصفحة | المسار | الوظيفة |
|--------|--------|---------|
| الهبوط (Landing) | `/` ([page.js](src/app/page.js)) | صفحة تسويقية |
| المشاريع (Studio) | `/projects` ([page.js](src/app/projects/page.js)) | قوالب البداية + كل مشاريعك |
| الرفع | `/upload` (يقبل `?mode=ai\|split-broll\|broll-only`) | رفع الفيديو وبدء المعالجة |
| المعالجة | `/processing/[id]` | شاشة تقدّم المعالجة |
| **اللبسنق** | `/lipsync/upload` · `/lipsync/[id]` | صوت+فيديو → lip-sync → مشروع عادي |
| **المحرّر** | `/editor/[id]` ([page.js](src/app/editor/[id]/page.js)، ~2000 سطر) | قلب الموقع — معاينة + تايم لاين + شات + تعديل |
| لوحة | `/dashboard` | (ثانوية) |
| البودكاست | `/podcast/upload` · `/podcast/[id]` · `/podcast/[id]/clip/[clipId]` | ميزة بودكاست→شورتات |

---

## 3) مسار المعالجة (Pipeline)

يُشغَّل عبر `POST /api/process { projectId, step }`. الملف: [`src/app/api/process/route.js`](src/app/api/process/route.js) (~2600 سطر). الخطوات تتسلسل وكل واحدة تحدّث `meta.currentStep`:

| step | الوظيفة | المخرجات |
|------|---------|----------|
| **0** | تحليل الفيديو (ffprobe) + استخراج الصوت + كشف السكتات — **بالتوازي** | `video_info.json`, `audio.wav`, `silences.json` |
| **1** | تفريغ **ElevenLabs Scribe v2** + تصحيح نصّي بالـ AI (Step 3.5) | `speech_blocks.json` (كلمات + توقيتات) |
| **2** | **كشف التكرارات (القص)** + تماسك + إعادة بناء المقاطع | `segments_decision.json`, `pre_dedup.json`, `final_segments.json` |
| **3** | بناء المقاطع النهائية (word-validated cutting + بادينج) | `final_segments.json` (مع outputStart/outputEnd) |
| **4** | بناء الكابشن بتوقيت الكلمات | `captions.json` |
| **5** | **هدلاين + اقتراح موشن + توليد كود الموشن/البرول + auto-sfx** | `headlines.json`, `motion_proposals.json`, `motion_codes.json`, `audio_tracks.json`, ملفات `broll_*.mp4`, `hyperframes/motion_N.html` |
| **6/7** | **الرندر النهائي** (HyperFrames) | `hyperframes/index.html`, `final_output.mp4` |

> **إعادة قص مشروع موجود بأمان:** `POST /api/process {step:2}` يعيد القص فقط من `speech_blocks.json` بلا إعادة تفريغ ولا موشن (مفيد للاختبار). لكنه يغيّر `segments_decision`/`final_segments` فقط — الموشن/البرول/الكابشن تبقى على القص القديم حتى تعيد step 4-5.

> ⚠️ **transcription:** الأساسي ElevenLabs Scribe v2. يوجد Speechmatics (ثنائي ar+en) كاحتياطي. الكلمات تحمل `start_time/end_time/content` فقط (لا سعة صوت ولا ثقة).

---

## 4) 🔪 نظام القص (Cut/Dedup) — القلب

الفيديو متحدّث → المتكلم **يعيد كل جملة عدة مرّات** (retakes). المطلوب: إبقاء تيك واحد نظيف لكل فكرة وحذف الباقي. الدالّة الرئيسية: `detectRepetitions(projectDir, speechBlocks)` في `process/route.js`.

### المراحل (بالترتيب):
1. **`applyWithinBlockRestartTrim`** — قص الإعادة **داخل البلوك الواحد** (المتكلم بدأ الجملة وأعادها بلا سكتة). يعتمد `detectWithinBlockRestart` (حتمي). يضع `internal_repeat_at`. يشتغل في خطوة التفريغ **وأيضاً** ببداية detectRepetitions (idempotent) ليسري عند أي إعادة قص.
2. **`programmaticDedup` (حتمي، بلا AI)** — ٦ باسّات:
   - Pass 1: تكرار حرفي تام.
   - Pass 2: احتواء/تشابه ضبابي (Jaccard، تطبيع عربي يجرّد البادئات ال/ف/و/ب/ل + يوحّد ة/ه ى/ي).
   - Pass 2.3: كاشف المحاولة المكسورة (uniqueness منخفض).
   - Pass 2.5: نص أجنبي/زبالة ASR (أنماط + نسبة لاتيني).
   - Pass 3 + 3.5: شظايا صغيرة + تأتأة + أنماط محادثة جانبية معروفة.
   - Pass 4: تداخل عالٍ (يبقي الأحدث؛ **إلا لو الأحدث مكسور وi كامل → يبقي الأكمل**، `endsBrokenTake`).
   - Pass 5: تكرار المجموعات (جمل مقسّمة على بلوكات).
   - **Pass 6: عنقود تيكات (anchor-based)** — شبكة أمان مستقلة عن AI: تكتشف ≥٣ بلوكات متجاورة زمنياً (gap≤10s) تشترك في **مرساة متكررة**، وتبقي الأكمل. متدرّجة بالحجم (≥٥ حذف قوي؛ ٣-٤ شظايا فقط) لتجنّب حذف القوائم/الأمثلة.
3. **باسّات الـ AI (Claude):** Pass 1 (dedup بالتيكات) → Pass 2 (تنظيف + استرجاع محذوف مهم) → `holisticCutReview` (مراجعة شاملة نهائية، استرجاع متحفّظ + حذف نادر بثقة عالية). **مهم:** هذي الباسّات تعتمد على Claude؛ `claudeChat` فيه **retry+backoff** فلا تنهار بصمت عند خطأ عابر.
4. **`removeDistantBlocks`** — حذف الأصوات البعيدة/الخافتة عن المايك (كلمة قصيرة ذروتها أخفض بـ≥8dB من ذروة الفيديو، تُقاس بـ ffmpeg volumedetect).
5. **`bakeWithinBlockTrims`** — يطبّق `internal_repeat_at`/`trim_end_at` على النص النهائي، **ويحفظ النفي القيادي** (فلا/لا/ما...) قبل نقطة القص حتى لا ينعكس المعنى.

### قواعد القص المهمة:
- **«آخر تيك»** هو الافتراضي (المتكلم يتقن آخر مرّة) — لكن لا يُبقى تيك **مكسور** بدل كامل.
- **التكرار الملتصق بأذيال مكسورة** (نفس المرساة تتكرر، الأذيال تنتهي بـ ـ/-/–/...) = retake لا قائمة → يُقصّ للأخير.
- **حماية:** الافتتاحية، الجملة ذات الفكرة الفريدة، الكلمات الإنجليزية الشرعية (skill/Claude/AI)، التكرار البلاغي (لا لا لا).
- **متبقّي (REMAINING):** في الفيديوهات متطرّفة الإعادات قد يبقى ذيل بلا فاعل — اختيار «أفضل تيك كامل عبر البلوكات» غير حتمي ويحتاج رِفع لاحق.

> 📌 ذاكرة: `project_video_editor_cut_robustness`, `project_video_editor_within_block_restart`, `feedback_cut_glued_repeats`, `feedback_video_editor_last_take`, `project_video_editor_single_block_root`.

### ⚠️ جذر «الكتلة الواحدة» (Single-block)
فيديو بلا سكتات واضحة → التفريغ يطلع **segment/caption واحد طويل** → يكسر التوزيع والموشن والبيرول والكابشن والهوك. الحل: بناء **pseudo-segments** (جُمَل وهمية) من توقيتات كلمات الكابشن، والتوزيع عليها بتوقيت صريح. **مهم:** تجميع **كل** كلمات الكابشن (`captions.flatMap(c=>c.words)`) — لا أول كابشن فقط — وإلا التقسيم يصير بنسبة الأحرف فتنحرف اللقطات عن لحظتها.

---

## 5) 🎬 نظام الأوفرلي (الطبقات)

كل overlay له **مصدر توقيت واحد** = [`src/lib/overlay-timing.js`](src/lib/overlay-timing.js) → `computeOverlayPlan({motionCodes, segments, fps})` يرجع `{motions:[{startSec,endSec,...}], brolls:[...], dropped}` بوقت الإخراج. تستخدمه المعاينة (`VideoPlayer`) **والرندر** (`render-hyperframes`) → التوقيت متطابق.

| الطبقة | المعاينة (component) | كيف تشتغل |
|--------|---------------------|-----------|
| **موشن** | `HyperframesMotionOverlay.jsx` (iframe) | HTML مولّد لكل موشن في `hyperframes/motion_N.html`. مصدران: **قوالب حتمية** (`build-motion-template`, بلا رصيد) أو **AI HTML** (`generate-motion-html`, fallback). تعديل النص: `edit-motion-text` (جراحي بلا رصيد). |
| **بي رول / سبلت** | `LiveBrollOverlay.jsx` (z=5) | لقطة Pexels ملء الشاشة (broll) أو نصفية مع المتكلم (split). تُجلب بـ `fetchPexelsBroll` + تحقّق بصري (Vision) للصلة. طبقة HTML موحّدة معاينة==رندر. |
| **كابشن** | `LiveCaptionsOverlay.jsx` | مصدر واحد [`src/lib/caption-layer.js`](src/lib/caption-layer.js) بوحدات cqh. ستايلات: creator (4-word stagger), dialogue (جملتين). `splitIntoSubLines` لازم يطابق الجهتين حرفياً. |
| **هدلاين** | `LiveHeadlineOverlay.jsx` | عنوان (٣ خيارات) بستايل dark/light/yellow. التحكم من تبويب «الهوك». |
| **هوك** | `LiveHookOverlay.jsx` / `LiveAccumHookOverlay.jsx` | ٥ لوكات (هدلاين+كابشن / سبلت / شاشة سوداء / متراكم / شخص معزول). منطق متراكم في [`src/lib/accum-hook.js`](src/lib/accum-hook.js). |
| **أيقونات متحركة** | `LiveIconsOverlay.jsx` (z=4) | Iconify SVG. **مصدرها تبويب «الإعدادات» فقط**. `icons/propose` يختار أيقونات بالـ AI، مركزية x=50 y=85 size=165، **تتجنّب أوقات الموشن/البرول** (تظهر على الأصلي فقط) وموزّعة. حركة دخول من تحت لفوق (RISE 7%/0.6s power3.out) متطابقة معاينة==رندر. |
| **ساوند إفكت** | `LiveAudioOverlay.jsx` | `auto-sfx` يوزّع حسب قواعد المستخدم: **shutter1** فتح الهوك (٤٠٪) · **riser** نهاية الهوك آخر كلمة (٤٠٪) · **motion-in/out** ثانية قبل ظهور/اختفاء الموشن (٥٠٪) · **hit2** ظهور الموشن الكامل (٤٠٪) · **whoosh** ترنزشن البيرول/السبلت. و**hit1** مع كل كلمة هوك/موشن-كلمة-بكلمة (٥٠٪) عبر `computeHookHits`. السجل المركزي [`src/lib/sfx-library.js`](src/lib/sfx-library.js) — استخدم `sfxUrl()` دايماً. |

### قواعد التوزيع (`overlay-timing.js`)
- أول مقطعين = هوك محظور (لا overlay). نِسَب تقريبية motion/broll/split + حد أعلى لكل overlay + منع تداخل (الموشن يفوز عند التصادم).

---

## 6) 🖥️ مسار الرندر (Export)

الملف: [`render-hyperframes/route.js`](src/app/api/project/render-hyperframes/route.js). محرك الرندر الوحيد = **HyperFrames CLI** (`npx hyperframes render`). **Remotion محذوف بالكامل — لا تستورده.**

```
زر «تصدير» → ينتظر handleSaveAndRebuild (ضمان معاينة==رندر) → POST /api/process {step:7}
  ↓
[A] ffmpeg concat لكل مقطع مبقى → cut.mp4 (libx264 CRF14, AAC 48kHz)
[B] بناء hyperframes/index.html (master): <video#cut> + iframes للموشن + broll/caption/hook/icons/sfx + GSAP master timeline + iframe seek bridge
[C] npx hyperframes render → final_output.mp4 (Puppeteer + ffmpeg, screenshot mode بسبب الـ iframes)
```

**Iframe Seek Bridge:** الموشن داخل iframe له GSAP timeline خاص لا يتحرك تلقائياً. الحل: `window.__HF_MOTION_API.applySeek(local)` يُستدعى **متزامناً** من الـ master tl onUpdate.

### z-index (الرندر): الأساس=الفيديو · أيقونات 12 · برول 20 · كابشن 24 · هوك 25-26 · لوقو 28 · موشن 30. (المعاينة: أيقونات 4 · برول 5 · موشن 6).

---

## 7) الأنماط (Modes) + البودكاست

- **`ai`** (الافتراضي): كل الميزات تلقائياً (هوك+موشن+بيرول+سبلت).
- **`split-broll`**: كل الفيديو سبلت سكرين.
- **`broll-only`**: كل الفيديو بي رول ملء الشاشة.
- يُختار من `/projects` → يُمرَّر `?mode=`، يتفرّع عبر `proposeUniformOverlays` (بدل التوزيع الذكي). بلا هوك للنمطين الأخيرين.
- **البودكاست→شورتات:** الصق رابط حلقة طويلة → يقترح أقوى مقاطع ويحوّلها طولية تلاحق المتكلم. ملفات `api/podcast/*` + `src/lib/podcast.js`.
- **لبسنق (Lip-sync):** للي ما يبي يصوّر نفسه متكلّماً — يسجّل/يرفع صوتاً + يرفع فيديو فيه وجه، فيركّب الصوت على الوجه عبر **fal-ai/latentsync** ويعرض النتيجة، ثم «افتح في المحرّر» ينشئ مشروعاً عاديًا (مرحلة قبل المونتاج مثل البودكاست). ملفات `app/lipsync/*` + `api/lipsync/*` + `src/lib/lipsync.js`. التخزين `projects/lipsync/<id>/`. مطابقة المدّة: طول النتيجة = طول الصوت (loop للفيديو القصير). يحتاج `FAL_KEY`.

---

## 8) 🤖 الشات الذكي (AI Chat)

[`AIChatPanel.jsx`](src/app/editor/[id]/components/AIChatPanel.jsx) + `api/project/ai-agent` (tool-use) + `ai-command` + `chat` (ذاكرة `chat.json`). عند فتح المشروع أول مرّة يطلق تحليلاً تلقائياً («حلّل الفيديو وارجع أوامر»). يدعم: حذف الفراغات، استبدال البرول، ضبط الخط، رفع ملف يستبدل الكليب المحدّد، إلخ. الكليب المحدّد يبقى عبر الرسائل، وتُحفظ التعديلات قبل تنفيذ الأمر.

---

## 9) ملفات المشروع (`projects/<id>/`)

```
meta.json              مسار الإدخال + currentStep + videoContext + mode
input.mp4 / audio.wav  الخام + الصوت المستخرج
video_info.json        fps/width/height/duration
silences.json          السكتات (-32dB / 0.4s)
speech_blocks.json     كلمات + timestamps (internal_repeat_at/trim_end_at)
pre_dedup.json         قرارات البرمجي قبل AI
segments_decision.json keep/remove + الأسباب  ← القص النهائي
ai_pass1/2.json · holistic_review.json   مخرجات باسّات AI (لو فاضية {} = فشل API)
final_segments.json    خريطة المقاطع (start/end/outputStart/outputEnd)
captions.json          كابشن بتوقيت الكلمات (مصفوفة blocks، كل واحد .words)
headlines.json         ٣ عناوين
motion_proposals.json  اقتراحات AI قبل التوزيع
motion_codes.json      {type:motion|broll|split, htmlPath, props, originalStartTime, ...}
audio_tracks.json      sfx + صوت المستخدم
icons.json             الأيقونات المتحركة
broll_*.mp4            لقطات Pexels المحمّلة
cut.mp4 / final_output.mp4   المدموج / النهائي
hyperframes/index.html · motion_N.html   master + الموشنات
chat.json · progress.json · waveform.json
```

---

## 10) خريطة الكود المفتاحية

| الوظيفة | الملف |
|---------|-------|
| المعالجة (كل الخطوات) | `src/app/api/process/route.js` |
| اقتراح الموشن/البيرول + single-block | `src/app/api/process/ai-helpers.js` |
| توقيت كل الأوفرلي (معاينة==رندر) | `src/lib/overlay-timing.js` (`computeOverlayPlan`) |
| الكابشن (موحّد) | `src/lib/caption-layer.js` |
| البيرول (موحّد) | `src/lib/broll-layer.js` |
| الهوك المتراكم | `src/lib/accum-hook.js` |
| بناء موشن قالب (حتمي) | `src/app/api/project/build-motion-template/route.js` + `src/lib/motion-builder.js` |
| توليد موشن AI (fallback) | `src/app/api/project/generate-motion-html/route.js` |
| تعديل نص الموشن (جراحي) | `src/app/api/project/edit-motion-text/route.js` |
| الرندر النهائي | `src/app/api/project/render-hyperframes/route.js` |
| عميل Claude (+retry) | `src/lib/claude.js` (`claudeChat`, `claudeVision`) |
| الخطوط · SFX · الأيقونات | `src/lib/fonts.js` · `src/lib/sfx-library.js` · `src/lib/icons-catalog.js` |
| واجهة المحرّر | `src/app/editor/[id]/page.js` + `components/*` |
| التايم لاين + تعديل النص | `components/Timeline.jsx` |
| الفيديو + كل الأوفرلي | `components/VideoPlayer.jsx` |

---

## 11) متغيرات البيئة (`.env.local`)

```
ANTHROPIC_API_KEY   كل استدعاء Claude (موشن/عناوين/شات/قص/Vision) — أساسي
CLAUDE_MODEL        افتراضي claude-sonnet-4-6 (يقبل بادئة anthropic/ ويجرّدها)
ELEVENLABS_API_KEY  التفريغ (Scribe v2)
PEXELS_API_KEY      بحث البي رول
FAL_KEY             لبسنق (fal-ai/latentsync) — رفع الميديا واستدعاء الموديل
SPEECHMATICS_API_KEY  تفريغ احتياطي (ar+en)
OPENROUTER_API_KEY  legacy — يُستخدم كـ flag يفعّل باسّات AI القص (إن فاضي تُتخطّى الباسّات)
GROQ_API_KEY        (مساعد)
RESEMBLE_BIN/DEVICE  تحسين صوت يدوي (venv ~/resemble-env، device cpu/mps على الماك)
NEXT_PUBLIC_API_URL  يُحلّ من request.url لو فاضي
```

---

## 12) أخطاء شائعة (Gotchas) — انتبه لها

1. **`{}` في `ai_pass1/2.json`** = فشل استدعاء Claude (رصيد/عابر)، مو خطأ كود. تحقّق الرصيد في console.anthropic.com. (الـ retry يخفّف العابر.)
2. **التعليقات داخل القوالب (template literals)** في render-hyperframes: ممنوع backtick داخل التعليق — يكسر القالب. وفي JSX ممنوع `{/*comment*/}` بين `return (` و`<div>`.
3. **single-block:** لو شي «انكسر» في فيديو بلا سكتات، الجذر غالباً الكتلة الواحدة (§4).
4. **caption[0].words** مقصود فقط للهوك — لتقسيم الجمل استخدم **كل** الكلمات.
5. **لا تعيد توليد الكابشن (step 4)** على مشروع راضٍ عنه — `splitIntoSubLines` بالرندر لازم يطابق المعاينة (`feedback_video_editor_caption_parity`).
6. **endpoint جديد:** استخدم `request.url` للـ host (مو `localhost:3005` ثابت)، واستخدم `claudeChat` من `src/lib/claude.js` (مو fetch مباشر).
7. **z-index:** أي طبقة جديدة، تأكّد ترتيبها معاينة==رندر (§6).

---

## 13) كيف تعدّل بأمان (Checklist)

1. **افهم أولاً:** اقرأ الملف المعني كاملاً + تتبّع البيانات (من وين تجي، لوين تروح).
2. **تشخيص قبل إصلاح:** للأخطاء، اعرف السبب الجذري بالدليل (curl/بيانات مشروع فعلي) قبل أي تغيير.
3. **معاينة==رندر:** أي تغيير بصري/زمني → عدّل المصدر المشترك (overlay-timing / caption-layer / broll-layer) أو الجهتين معاً.
4. **تحقّق فعلي:** `npx eslint <ملف>` + إعادة معالجة/استخراج فريم + قارن المعاينة بالرندر. لا تكتفِ بالنظر.
5. **لا تكسر الشغّال:** الموشن/الرندر/القص **يعملون**؛ أي تحسين خلف flag أو مع fallback، ولا تمسّ القلب بلا تحقّق.
6. **سجّل:** حدّث الذاكرة الدائمة بأي قرار/جذر غير بديهي.

---

## 14) الذاكرة الدائمة ذات الصلة (memory)

`project_video_editor_single_block_root` · `project_video_editor_cut_robustness` · `project_video_editor_broll_moment` · `project_video_editor_within_block_restart` · `project_video_editor_motion_text_edit` · `project_video_editor_broll_layer` · `video_editor_caption_layer` · `project_video_editor_accum_hook` · `project_video_editor_modes` · `project_video_editor_sfx_registry` · `project_video_editor_hook5` · `project_video_editor_motion_lead` · `feedback_motion_templates_mandatory` · `feedback_motion_smooth_handoff` · `feedback_video_editor_caption_parity` · `feedback_video_editor_last_take` · `feedback_take_padding_lasttake` · `feedback_cut_glued_repeats` · `feedback_whisper_hallucination` · `project_video_editor_env_quirk` · `project_resemble_enhance_env` · `feedback_autonomous` · `feedback_language`.

---

> **ابدأ من هنا، افهم، تأكّد، نفّذ، راجع.** الموقع قيمته عالية — استحقها.
