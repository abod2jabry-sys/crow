# ملف تسليم الجلسة — video-editor (SaaS مونتاج تلقائي)

> الغرض: تبدأ شات جديد ويفهم **سياق المشروع، وش عدّلنا، وين وصلنا، وكيف يكمل بدون ما يكسر شي**.
> آخر تحديث: جلسة 2026-06-20.

---

## 0) قواعد ذهبية لازم الشات الجديد يلتزم فيها

1. **المعاينة == الرندر** (Golden rule): أي شي يظهر في معاينة المحرّر لازم يطلع **حرفياً نفسه** في الفيديو المُصدَّر. أي طبقة (موشن/بيرول/كابشن/هوك) لها **مصدر منطق واحد مشترك** بين المعاينة والرندر — ممنوع نسختين.
2. **الموشن من القوالب فقط** (إلزامي): ممنوع توليد موشن حر (inline / من خيال الـAI). المسار الأساسي قوالب جاهزة. (راجع §3-أ).
3. **اشتغل بشكل مستقل**: اتخذ القرارات بنفسك، لا تكثر أسئلة AskUserQuestion.
4. **بيئة التشغيل**: لازم `unset ANTHROPIC_API_KEY` قبل `npm run dev` (Claude Code يصدّرها فاضية فتكسر استدعاءات Claude). موجود جاهز في `.claude/launch.json`. السيرفر على **بورت 3005**.
5. **خلّيك دقيق**: المستخدم يبي SaaS بلا مشاكل صغيرة. تحقّق فعلياً (curl / رندر / استخراج فريمات)، لا تكتفي بالنظر للكود.
6. **اللغة**: رُد بالعربي.

---

## 1) السبب الجذري الأهم: الفيديو أحادي الكتلة (Single-block)

فيديو بلا سكتات صوتية واضحة → ElevenLabs/التفريغ يطلع **segment/caption واحد طويل** (مثلاً 128 كلمة). هذا **يكسر كل المنطق المبني على تعدد المقاطع**: التوزيع، أهلية الموشن، البيرول، الكابشن، والهوك.

**الحل المعتمد:** نبني **pseudo-segments** (مقاطع وهمية) من **توقيتات كلمات الكابشن الفعلية** في `captions.json`، ونوزّع عليها الموشن/البيرول بتوقيت صريح (`customStartTime`/`originalStartTime`).

- الملف: `src/app/api/process/ai-helpers.js`
  - `proposeMotion`: يكتشف الكتلة الواحدة (`_totalDur`, `_pseudoSegs`, `usingPseudo`, `workSegments`)، يقرأ كلمات الكابشن `_capWords`.
  - `splitSegmentIntoSentences(seg, totalDur, words)`: يقسّم الجملة لمقاطع جُمَل بالاعتماد على توقيتات الكلمات (يجمع حسب `؟?!؛` أو ≥4 كلمات/30 حرف، وإلا تقسيم تناسبي بالأحرف).

> 📌 ذاكرة مرتبطة: `project_video_editor_single_block_root.md`

---

## 2) مشاكل batch (render≠preview) — كلها **منجزة ومتحقَّقة**

| # | المشكلة | الحل | الملفات |
|---|---------|------|---------|
| **ب١** | السبلت في المعاينة: الفيديو الأصلي ما ينزل/يتقسّم (يشتغل بالرندر بس) | تصحيح اختيار عنصر الفيديو + `tl.set("#cut",{y:H*0.25})` بالرندر | `LiveBrollOverlay.jsx` (selector → `stage.querySelector("video")`)، `render-hyperframes/route.js` | **يحتاج تأكيد بصري من المتصفح** |
| **ب٢** | كليب موشن يظهر بالتايم لاين بلا موشن فعلي | حارس: `motionCodes = motionCodes.filter(mc => mc.type!=="motion" || mc.htmlPath)` | `process/route.js` | ✅ |
| **ب٣** | توقيت الموشن/البيرول/السبلت غلط (ما يتبع قاعدة التوزيع) | `enforceMotionDistribution(workSegments)` + rebalance + تحويل لـ customStartTime | `ai-helpers.js` | ✅ |
| **ب٤** | تكرار لقطات Pexels (نفس الجملة/مشاريع مختلفة → نفس الكليبات) | `per_page=15&page=` عشوائي 1-2؛ `relevanceBias=max(0,6-idx)`؛ اختيار عشوائي من أفضل 4؛ dedup بالاسم | `ai-helpers.js` (`fetchPexelsBroll`) | ✅ |
| **ب٥** | نهاية الهوك اللفظي غير دقيقة (يخلص قبل ما تكمل الجملة) | `hookWordCount(words)`: `؟?!`→ نهاية قاطعة؛ `i>=4 && .؛`→ نهاية؛ وإلا cap=`HOOK_MAX_WORDS=14` | `src/lib/caption-layer.js` | ✅ |
| **ب٦** | الهوك المتراكم (نمط ٤) غير حتمي + يطلع برّا الفريم | قص عند حدود الجملة + `fontScale` حتمي (char-based, `MAX_LINE_CHARS=18`, min 0.6) | `src/lib/accum-hook.js` (`buildHookLines`) + `LiveAccumHookOverlay.jsx` + `render-hyperframes` | ✅ كود — **يحتاج تأكيد بصري** |
| **ب٧** | مدة سبلت الهوك قصيرة | `splitDur = max(2.5, min(5, hookEnd||4))` | `HookSidebar.jsx` (`setupHookSplit`) | ✅ |

---

## 3) المشاكل الثلاث الأهم (طلب المستخدم الأخير)

### أ) الموشن كان يخترع موشنات بدل قوالب المستخدم — ✅ منجز
المسار صار **يجرّب القالب أولاً** ثم AI كملاذ أخير، في `src/app/api/process/route.js` (مرحلة 5):
```js
let r = await fetch(`${fwdBaseM}/api/project/build-motion-template`, { /* {projectId, motionIndex: mi} */ });
if (!r.ok) {
  r = await fetch(`${fwdBaseM}/api/project/generate-motion-html`, { /* AI fallback */ });
}
if (r.ok) mGen++;
```
- `build-motion-template`: **حتمي بلا Claude** (`selectMotionForText` + `mapToTemplate` + `buildMotionTemplate`). يشتغل **بلا رصيد**.
- إصلاح التنوّع `assignTemplatesWithVariety`: التنوّع يُطبَّق على **كل** القوالب (لو القالب == السابق → يبدّل لبديل IMAGE_FREE). صار 3 موشنات بقوالب مختلفة بدل 3 متطابقة.

> ⚠️ ملاحظة مهمة: لو طلع "حدث خطأ في مرحلة الموشن" — **افحص هل هي رصيد Claude** (HTTP 400 "credit balance too low") مو خطأ كود. `build-motion-template` يشتغل 200 بلا رصيد؛ الـAI fallback هو اللي يطيح. الحل: المستخدم يضيف رصيد في console.anthropic.com.

### ب) تعديل الموشن كان يغيّر الموشن كامل بدل الجملة — ✅ منجز (شغل الجلسة الأخيرة)
**أُنشئت لوحة تعديل الموشن (نص + أيقونة + صورة):**
- **المكان في الواجهة:** نقر **يمين** على كليب الموشن في التايم لاين → خيار **"✏️ عدّل الموشن"** → تفتح لوحة فيها:
  - **النص** المكتوب (دائماً).
  - **الأيقونة** (لقالب icon-callout فقط): شبكة 8 أيقونات line-md مُختبَرة + منتقي لون + زر "افتراضي".
  - **الصورة** (لقوالب الصور image-headline-zoom/arrow-trail/circle-pop، أو كصورة أيقونة مخصّصة لـ icon-callout): مربّع بحث يستهلك `/api/project/search-images` (Pexels/ويكيبيديا/كومنز) + ثمبنيلز للاختيار + معاينة الحالي/المختار.
  - **حفظ** → تحديث فوري.
- الملف: `src/app/editor/[id]/components/Timeline.jsx`
  - حالات: `editMotion` (idx/text/template/isIconCallout/hasImageSlot/icon/color/imageUrl/curImage) + `savingMotionText` + `imgSearch`.
  - زر في قائمة يمين الموشن (داخل بلوك `contextMenu.type==='motion'`).
- الباك-إند: `src/app/api/project/edit-motion-text/route.js` — **جراحي وحتمي بلا Claude** (يبني عبر `buildMotionTemplate` ويعيد كتابة `motion_<i>.html`).
  - **النص** حسب الحقل: `words` (icon-callout/quote-paper/image-headline-zoom/arrow-trail)، `headline_words` (circle-pop)، `headline` نص واحد (**circle-reveal-split** — أُصلح هذي الجلسة: كان يضبط `words` ويتجاهله القالب = **نجاح صامت بلا تغيير**).
  - **الأصول:** `icon`+`iconColor` → icon-callout (`cfg.icon`/`cfg.color`، و`iconColor="default"`/`""` يمسح اللون)؛ `imageUrl` → `cfg.image` لقوالب الصور أو `cfg.icon_image` لـ icon-callout.
  - **لماذا الروابط البعيدة آمنة للرندر:** الرندر يحمّل HTML الموشن عبر HTTP (`/api/video?type=file`) والأيقونات أصلاً من `api.iconify.design` → المعاينة == الرندر.
  - السقوط لمسار `/api/project/edit-motion` (AI) يحصل **فقط** لو الموشن حر بلا قالب (`isTemplate=false`).
- **متحقَّق فعلياً عبر الـAPI:** تغيير نص circle-reveal-split (headline)؛ تغيير أيقونة+لون icon-callout (HTML أُعيد بناؤه بالرابط الصحيح)؛ صورة مخصّصة (icon_image)؛ رفض الأيقونة على quote-paper؛ مسح اللون بـ "default"؛ `search-images` يرجّع نتائج (عربي وإنجليزي). كل التعديلات أُرجِعت لحالة المشروع الأصلية.

> 📌 ذاكرة: `project_video_editor_motion_text_edit.md`

### ج) الهوك كان 3 كلمات فقط؛ لازم ينتهي مع نهاية الجملة — ✅ منجز
نفس إصلاح **ب٥**: `hookWordCount` في `caption-layer.js` يمدّ الهوك حتى نهاية الجملة (`؟?!` أو `.؛` بعد ≥4 كلمات) بدل عدد ثابت. مستخدَم في المعاينة (`LiveCaptionsOverlay.jsx`) والرندر (`render-hyperframes/route.js`، hookStyle3).

---

## 4) إصلاحات إضافية تمّت
- **🆕 هوك ٥ "الشخص المعزول فوق B-roll"** (جلسة 2026-06-20) — صار ٥ هوكات. خلال الهوك الشخص مقصوص (MediaPipe selfie_segmenter) وفوقه لقطة B-roll مناسبة للكلام + نص كلمة-بكلمة فوقه، وينتهي مع الجملة الأولى. **ffmpeg-static ما يرمّز VP9/VP8 alpha فعلياً** (يكتب ALPHA_MODE metadata بس بلا alpha plane)، فالحل **دمج مسبق mp4 واحد** (`hook5.mp4`) للمعاينة والرندر. الملفات: `scripts/hook_cutout.py` (+ `scripts/selfie_segmenter.tflite`)، `api/project/generate-hook-cutout/route.js`، `components/LiveHook5Overlay.jsx`، فرع `hookStyle===5` في `render-hyperframes` + `meta.hook5`. الواجهة: `HookSidebar` خيار ٥ (`buildHook5`). متحقَّق برندر فعلي. 📌 ذاكرة: `project_video_editor_hook5`.
- **مفاتيح React مكررة** ("motion||0|"): `keyOf` في `src/lib/overlay-timing.js` صار يضمّن `customStartTime/originalStartTime` (الموشنات أحادية الكتلة كلها segmentIndex=0).
- **رفع البيرول**: `MAX_UPLOAD_SEC=5` في `upload-broll/route.js`.
- **تأكيد كاذب بالشات** ("ضفت" وهو ما أضاف): أُوقف؛ الشات يستخدم `action.time` الفعلي (`add_broll_pexels`/`add_image`).
- **whisper hallucination**: شغّل دايم بـ `condition-on-previous-text False`.

---

## 5) المتبقّي (Pending)

1. **ب١ (سبلت المعاينة)** و **ب٦ (الهوك المتراكم)**: الكود منجز، **يحتاجان تأكيد بصري** من متصفح المستخدم (نمط الكابشن 4 للهوك المتراكم).
2. **(م-ج) تأكيد بصري للوحة تعديل الموشن**: الباك-إند + الواجهة منجزان ومتحقَّقان عبر الـAPI، لكن ظهور شبكة الأيقونات/منتقي الصور في المتصفح يحتاج تجربة حيّة (النقر يمين → عدّل الموشن).
3. (اختياري) رفع صورة من جهاز المستخدم داخل اللوحة (حالياً البحث Pexels/ويكيبيديا فقط). نمط الرفع جاهز في `upload-logo/route.js`.
4. (اختياري) رسالة لطيفة "الرصيد منخفض" بدل خطأ عام عند سقوط الـAI.

---

## 6) كيف تتحقق بأمان (مهم للشات الجديد)

- **شغّل السيرفر**: `.claude/launch.json` فيه config `video-editor` (يعمل `unset ANTHROPIC_API_KEY` + `-p 3005`). **لا توقف سيرفر المستخدم لو شغّال** على 3005.
- **اختبار `edit-motion-text` بلا واجهة** (حتمي، بلا رصيد):
  ```bash
  curl -s -X POST http://localhost:3005/api/project/edit-motion-text \
    -H "Content-Type: application/json" \
    -d '{"projectId":"<ID>","motionIndex":<i>,"newText":"نص جديد"}'
  ```
  ثم تحقّق `projects/<ID>/motion_codes.json` (templateProps) و`projects/<ID>/hyperframes/motion_<i>.html`.
- **مشروع اختبار جاهز**: `623159af` (فيه 3 موشنات قوالب: 0=circle-reveal-split، 1=icon-callout، 2=quote-paper). **رجّع أي تعديل اختبار بعده.**
- **تحقّق بصري للرندر**: استخرج فريمات بـ ffmpeg-static وتأكد عينياً (موشن يظهر، كابشن صح، توزيع منتشر، 0 تكرار، هوك كامل الجملة).

---

## 7) خريطة الملفات المفتاحية

| الطبقة | المصدر الموحّد (معاينة == رندر) |
|--------|-------------------------------|
| توقيت كل الأوفرلي | `src/lib/overlay-timing.js` (`computeOverlayPlan`, `keyOf`) |
| الكابشن | `src/lib/caption-layer.js` (cqh، `hookWordCount`, `splitIntoSubLines`) |
| الهوك المتراكم | `src/lib/accum-hook.js` (`buildHookLines`, `fontScale`) |
| البيرول | طبقة HTML واحدة (نمط الموشن) |
| بناء الموشن من قالب | `src/lib/motion-builder.js` (`TEMPLATE_REGISTRY`, `buildMotionTemplate`, `isKnownTemplate`) |

| الوظيفة | الملف |
|---------|-------|
| المعالجة (5 مراحل، الموشن مرحلة 5) | `src/app/api/process/route.js` |
| اقتراح الموشن/البيرول + single-block | `src/app/api/process/ai-helpers.js` |
| بناء موشن قالب (حتمي) | `src/app/api/project/build-motion-template/route.js` |
| توليد موشن AI (fallback) | `src/app/api/project/generate-motion-html/route.js` |
| **تعديل نص الموشن (جراحي)** | `src/app/api/project/edit-motion-text/route.js` |
| تعديل موشن AI (نص+صورة، fallback) | `src/app/api/project/edit-motion/route.js` |
| الرندر النهائي | `src/app/api/project/render-hyperframes/route.js` |
| واجهة المحرّر + الشات | `src/app/editor/[id]/page.js` |
| التايم لاين + **لوحة تعديل النص** | `src/app/editor/[id]/components/Timeline.jsx` |

### قوالب الموشن وحقول نصّها (مرجع سريع لتعديل النص)
```
icon-callout         → words
image-headline-zoom  → image + words
arrow-trail          → image + words
quote-paper          → words
circle-pop           → image + headline_words
circle-reveal-split  → headline (نص واحد، ليس مصفوفة)
```
> أي قالب جديد بحقل نص مختلف: حدّث منطق `wordsKey`/`isHeadlineStr` في `edit-motion-text/route.js` وإلا يصير **نجاح صامت بلا تغيير**.

---

## 8) ملاحظات ذاكرة دائمة ذات صلة (مخزّنة في memory)
- `feedback_motion_templates_mandatory` — الموشن قوالب فقط.
- `project_video_editor_single_block_root` — جذر الكتلة الواحدة.
- `project_video_editor_motion_text_edit` — لوحة تعديل النص + جراحي لكل القوالب.
- `feedback_motion_smooth_handoff` — كل موشن ينتهي بانتقالة سلسة.
- `feedback_video_editor_caption_parity` — لا تعيد توليد الكابشن على مشروع راضٍ عنه.
- `project_video_editor_env_quirk` — `unset ANTHROPIC_API_KEY`.
