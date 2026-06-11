# خطة نقل ميزات سكل مونتاج هايبر → الموقع (video-editor)

> ملف تنفيذ تفصيلي. كل بند فيه: الهدف · الوضع الحالي بالموقع (ملف + موقع) · مصدر القيم من السكل · التغيير المطلوب + كود · ملفات تتأثر · اختبار القبول.
>
> **مرجع السكل:** `/Users/aboaljabr/Documents/سكل مونتاج هايبر/مونتاج/`
> **مرجع الموقع:** `/Users/aboaljabr/Documents/مونتاج موقع ٢/video-editor/`
>
> **القاعدة الذهبية للموقع (لا تكسرها):** المعاينة == الرندر. أي تعديل بصري/زمني لازم ينعكس في **الجانبين**:
> - المعاينة: `src/app/editor/[id]/components/Live*Overlay.jsx` + `VideoPlayer.jsx`
> - الرندر: `src/app/api/project/render-hyperframes/route.js` (مولّد master.html)
> - التوقيت المشترك: `src/lib/overlay-timing.js`

---

## البنود المطلوبة (7)

1. أصوات انتقالات الموشن (motion-in / motion-out) بنفس معايير السكل
2. القوالب الجاهزة الـ8 تصير المصدر **الوحيد** للموشن (بنفس المعايير + الخلفيات + حركة الفيديو الأصلي Kinetic Handoff + صوت الانتقالة)
3. نسبة البي رول → **15%**
4. Critical Moment Overlay كقالب من ضمن القوالب
5. Word-level cut anchoring (دقة القص على مستوى الكلمة)
6. Iconify validation + قائمة أيقونات مختبَرة + مصدر Wikipedia/Wikimedia للوقوات والشخصيات
7. ستايل كابشن جديد **Dialogue** (جملتين-جملتين بدل الهدلاين) بنفس تفاصيله وحركته

---

## المرحلة 0 — نسخ الأصول (Assets) — يجب أولاً

كل البنود تعتمد على أصول موجودة في السكل ومفقودة بالموقع.

### 0.1 أصوات الموشن
```bash
SKILL="/Users/aboaljabr/Documents/سكل مونتاج هايبر/مونتاج"
SITE="/Users/aboaljabr/Documents/مونتاج موقع ٢/video-editor"
cp "$SKILL/assets/sounds/motion-in.wav"  "$SITE/public/sounds/"
cp "$SKILL/assets/sounds/motion-out.wav" "$SITE/public/sounds/"
cp "$SKILL/assets/sounds/hit2.mp3"       "$SITE/public/sounds/"   # لـ Critical Moment
```
الموجود بالموقع حالياً: `burst, hit, riser, shutter1, shutter2, whoosh`. الناقص: `motion-in, motion-out, hit2`.

### 0.2 خلفيات وأصول القوالب
```bash
mkdir -p "$SITE/public/motion/templates/assets"
cp "$SKILL/motion-templates/compositions/"*.html "$SITE/public/motion/templates/"
cp "$SKILL/motion-templates/assets/grid-bg.jpg"        "$SITE/public/motion/templates/assets/"
cp "$SKILL/motion-templates/assets/shadow-overlay.png" "$SITE/public/motion/templates/assets/"
cp "$SKILL/motion-templates/assets/shadow.png"         "$SITE/public/motion/templates/assets/"
# الخلفيات bg-01..bg-07 (الموقع عنده backgrounds/IMG_2946-2952 — وحّدها أو انسخ من السكل)
cp "$SKILL/assets/backgrounds/bg-0"*.jpg "$SITE/public/backgrounds/"
```
**قائمة الأصوات بمعاييرها المعتمدة (مرجع):**

| الملف | الاستخدام | المدة | volume |
|------|----------|-------|--------|
| `motion-in.wav` | قبل ظهور مشهد الموشن | 5.25s (كاملة) | 0.35 |
| `motion-out.wav` | قبل اختفاء مشهد الموشن | 6.17s (كاملة) | 0.35 |
| `hit2.mp3` | كل كلمة Critical Moment | ~0.3s | 0.45 |
| `burst.wav` | انفتاح circle-pop | ~1.16s مقطوعة | 0.35 |

---

## البند 1 — أصوات انتقالات الموشن (motion-in / motion-out)

### الهدف
كل موشن يحصل على صوتين: `motion-in` يبني التشويق قبل ظهور المشهد، و`motion-out` يهيّئ الخروج. هذا يستبدل/يكمّل الـ `whoosh` الحالي عند الموشن.

### الوضع الحالي بالموقع
`src/app/api/project/auto-sfx/route.js`:
- يضيف فقط: `riser` (t=0)، `whoosh` (−0.25s قبل كل موشن/broll)، `hit` (عند 30% من الموشن)، `shutter1` (نهاية الفيديو).
- يحسب الموشنات من `computeOverlayPlan()` → `plan.motions[i].startSec / endSec`.
- بنية الـ track:
  ```js
  { id, filename, library: true, label, startTime, duration, volume, auto: true }
  ```

### مصدر القيم (السكل — `motion_builder.py` أسطر ~811-836، + تحديث 2026-05-20)
- **motion-in**: `startTime = motionStart - 1.0` · `duration = 5.25` (كاملة) · `volume = 0.35`
- **motion-out**: `startTime = motionEnd - 1.0` · `duration = 6.17` (كاملة) · `volume = 0.35`
- ⚠️ القاعدة الأحدث في السكل تقول **المدة الكاملة** (5.25/6.17) وليست المقطوعة — لأن القص أنتج "صوت مبتور". نلتزم بالكامل.
- ملاحظة: في الموقع `motionStart = plan.motions[i].startSec`. لكن في السكل الصوت محسوب من `cut_local` و`cleared_local` داخل الموشن (الموشن يمتد قبل الجملة وبعدها). في الموقع الموشن overlay مدته = `endSec - startSec` فقط. **القرار:** `motion-in.startTime = startSec - 1.0`، `motion-out.startTime = endSec - 1.0`. (لو طبّقنا Kinetic Handoff بالبند 2، نضبط `-1.0` نسبةً لبداية نافذة الـ handoff = `startSec - 0.7`.)

### التغيير المطلوب
في `auto-sfx/route.js` داخل اللوب على `plan.motions`:
1. **أبقِ** أو **استبدل** الـ whoosh للموشن بـ motion-in (السكل استبدله؛ أبقى whoosh للسبلت/البي رول فقط).
2. أضف track للـ motion-in والـ motion-out:
```js
// لكل موشن m في plan.motions:
const mStart = m.startSec;
const mEnd   = m.endSec;

tracks.push({
  id: `sfx-motionin-${mStart.toFixed(2)}`,
  filename: "motion-in.wav",
  library: true,
  label: "auto:motion-in",
  startTime: Math.max(0, mStart - 1.0),
  duration: 5.25,
  volume: 0.35,
  auto: true,
});
tracks.push({
  id: `sfx-motionout-${mEnd.toFixed(2)}`,
  filename: "motion-out.wav",
  library: true,
  label: "auto:motion-out",
  startTime: Math.max(0, mEnd - 1.0),
  duration: 6.17,
  volume: 0.35,
  auto: true,
});
```
3. حدّث منطق الـ whoosh: استثنِ الموشن (طبّق whoosh فقط على `plan.brolls` ونوع split).

### ملفات تتأثر
- `src/app/api/project/auto-sfx/route.js` (المنطق)
- `public/sounds/motion-in.wav` + `motion-out.wav` (المرحلة 0.1)
- لا تغيير في الرندر — `render-hyperframes` يقرأ `audio_tracks.json` كما هو (`library: true` → من `/sounds/`).

### اختبار القبول
- افتح مشروع فيه موشن → أعِد تشغيل auto-sfx (step 6) → افحص `audio_tracks.json` فيه `auto:motion-in` و`auto:motion-out` بالقيم الصحيحة.
- معاينة: يُسمع الصوت يبني قبل الموشن بثانية. الرندر النهائي مطابق.
- `volume=0.35` ما يطغى على صوت المتكلم.

---

## البند 2 — القوالب الجاهزة الـ8 = المصدر الوحيد للموشن (الأكبر)

### الهدف
استبدال "توليد HTML للموشن بالـ AI" (`generate-motion-html`) بنظام **قوالب deterministic**: 8 قوالب جاهزة + اختيار القالب + تعبئة البارامترات + Kinetic Handoff على الفيديو الأصلي + أصوات الانتقال. لا AI HTML بعد الآن (يبقى AI فقط لاختيار القالب وتعبئة النص/الصورة).

### القوالب الـ8 (من `motion-templates/compositions/`)
| القالب | الاستخدام | params مطلوبة | اختيارية | مدة محتوى | cut_local | cleared_local |
|--------|----------|--------------|----------|-----------|-----------|---------------|
| `icon-callout` | فكرة محورية + أيقونة | icon, words | highlight_idx, color, bg | 7.5s | 3.0 | 5.0 |
| `image-headline-zoom` | صورة + جملة قصيرة | image, words | highlight_idx, bg | 7.0s | 3.0 | 5.5 |
| `frame-emphasis` | عروض/أسعار/ضمانات | words | highlight_idx, bg | 6.0s | 0.5 | 5.0 |
| `circle-reveal-split` | دراسات/إحصائيات | headline, source | url_domain, eyebrow, pill, bg, before/after_pct | 7.0s | 3.0 | 5.0 |
| `circle-numbers-reveal` | 4 محاور بأرقام | numbers | bg | 7.5s | 2.5 | 6.5 |
| `circle-pop` | كشف منتج/ميزة | image, headline_words | highlight_idx, bg | 4.5s | 1.5 | 3.0 |
| `arrow-trail` | منتج + 1-3 ميزات | image, words | bg | 8.5s | 3.0 | 7.0 |
| `quote-paper` | اقتباس/حديث/آية | words (أو quote) | source, cite, highlight_idx, bg | 7.5s | 2.5 | 5.1 |

### الوضع الحالي بالموقع
- `src/app/api/project/generate-motion-html/route.js`: Claude يكتب HTML حر → يُحفظ في `projects/<id>/hyperframes/motion_N.html` → `motion.htmlPath`.
- المعاينة `HyperframesMotionOverlay.jsx`: يحمّل `motion_N.html` في `<iframe>` ويقوده عبر `iframe.contentWindow.__HF_MOTION_API.applySeek(local)` (+ fallback `postMessage({type:'seek', time})`).
- الرندر `render-hyperframes/route.js`: نفس الـ iframe (سطر ~163)، ويقوده عبر `HF_MOTION_DRIVERS` + `tl.eventCallback("onUpdate", driveMotionIframes)`.
- **الفيديو الأصلي `#cut`** (سطر ~511): `z-index:0`، **بدون** أي زوم/سلايد عند الموشن. الموجود فقط: split-shift `y: H*0.25` (سطر ~476).
- ✅ **موجود جاهز:** `src/lib/motion-selector.js` فيه `selectMotionForText()` يربط النص بأنماط السكل (icon-callout، circle-reveal، frame-emphasis، quote، numbers، critical...). نبني عليه.

### عقد التوافق (مهم)
قوالب السكل تستخدم `gsap.timeline({paused:true})` + تسجيل `window.__timelines[comp_id]`. الموقع يقود الـ iframe عبر `window.__HF_MOTION_API.applySeek(local)`. → **لازم shim** داخل كل قالب يربط الاثنين.

### خطوات التنفيذ

**2.1 — JS port لـ `motion_builder.py` → `src/lib/motion-builder.js`**
ينفّذ نفس الـ 9-10 خطوات على نص القالب HTML ويرجّع HTML نهائي + بيانات التوقيت:
1. حقن `data-composition-id` فريد.
2. stub فيديوهات الانتقال: `.orig-video`/`.return-video` → `<div class="stubbed-video">`، وإخفاء `.orig-wrap, .return-wrap { opacity:0 !important; pointer-events:none; }`.
3. خلفية root → `transparent` (يبان الفيديو الأصلي تحته).
4. تعديل مسارات الأصول: `assets/X` → `/motion/templates/assets/X` (أو نسخ لمجلد المشروع).
5. استبدال placeholders حسب القالب (انظر substitute لكل قالب في `motion_builder.py`: `_substitute_icon_callout`, `_substitute_frame_emphasis`, ...).
6. **shim التوافق** — أضف في نهاية القالب:
   ```html
   <script>
     // اربط نظام __timelines (السكل) بعقد الموقع __HF_MOTION_API
     (function(){
       function bind(){
         var tl = window.__timelines && (window.__timelines["main"] || window.__timelines[Object.keys(window.__timelines)[0]]);
         if(!tl){ return setTimeout(bind, 30); }
         tl.pause(0);
         window.__HF_MOTION_API = {
           tl: tl,
           duration: tl.duration(),
           applySeek: function(local){ tl.time(Math.max(0, Math.min(local, tl.duration()))); }
         };
         try { parent.postMessage({type:'hf-ready'}, '*'); } catch(e){}
       }
       bind();
       window.addEventListener('message', function(e){
         if(e.data && e.data.type==='seek' && window.__HF_MOTION_API){ window.__HF_MOTION_API.applySeek(e.data.time); }
       });
     })();
   </script>
   ```
7. الإخفاء/الإظهار التلقائي (bg/grid/brush/corners + caption hide) — البيلدر يضيف `tl.set/tl.to` عند `cut_local`/`cleared_local`.
8. حساب وإرجاع: `{ data_start, data_duration, cut_local, cleared_local, scene_reveal, scene_cleared, handoff_in_start, handoff_out_start, track_index }`.

**2.2 — اختيار القالب + تعبئة البارامترات**
- استخدم `motion-selector.js` الموجود لاختيار القالب من نص المقطع.
- التقاط البارامترات (الكلمة البطل، الأيقونة، الصورة، الأرقام) عبر:
  - heuristic (الأرقام/النسب/علامات الاقتباس موجودة في selector).
  - الأيقونة: من بند 6 (Iconify search + validation).
  - الصورة: من `search-images` (Wikipedia/Pexels) الموجود.
- استبدل `generate-motion-html/route.js` بـ `build-motion-template/route.js`:
  - input: `{ projectId, motionIndex }`
  - يقرأ نص المقطع + props → يختار القالب → `motion-builder.js` ينتج HTML → يحفظ `motion_N.html` + يكتب في `motion_codes.json`: `template`, `htmlPath`, `dataStart`, `dataDuration`, `cutLocal`, `clearedLocal`, `handoffInStart`, `handoffOutStart`.

**2.3 — Kinetic Handoff على الفيديو الأصلي (المعاينة + الرندر)**
القيم المعتمدة (من `motion_builder.py` HANDOFF):
```
ENTRY:  T0-0.7  zoom 1.0→1.2 (dur 0.4, power2.in)
        T0-0.3  slide x 0→-80 (dur 0.3, power2.in)
        T0      CUT (مشهد الموشن يظهر)
EXIT (عند scene_cleared = startSec + clearedLocal): 
        set x=80, scale=1.2 (فوري)
        slide x 80→0 (dur 0.4, power2.out)
        +0.3   zoom 1.2→1.0 (dur 0.3, power2.out)
```
- **الرندر** (`render-hyperframes/route.js`): على عنصر `#cut`، أضف tweens حول كل موشن (مثل split-shift الموجود لكن بقيم الـ handoff). T0 = `motionStartSec`.
  ```js
  // لكل موشن:
  const T0 = m.startSec, SC = m.startSec + (m.clearedLocal ?? (m.endSec - m.startSec));
  tl.to('#cut', { scale:1.2, duration:0.4, ease:'power2.in' }, T0-0.7);
  tl.to('#cut', { x:-80,     duration:0.3, ease:'power2.in' }, T0-0.3);
  tl.set('#cut', { x:80, scale:1.2 }, SC);
  tl.to('#cut', { x:0,   duration:0.4, ease:'power2.out' }, SC);
  tl.to('#cut', { scale:1.0, duration:0.3, ease:'power2.out' }, SC+0.3);
  ```
  ⚠️ `#cut` لازم `transform-origin:center` و`top:0;left:0` (مو inset) عشان x/scale يشتغلون.
- **المعاينة** (`VideoPlayer.jsx` / overlay على الـ `<video>`): طبّق نفس التحويل عبر CSS transform مدفوع من `currentTime` (نفس منطق الـ overlays الحالية). أنشئ `LiveKineticHandoffOverlay` أو ادمجها في الـ VideoPlayer transform.

**2.4 — حذف مسار الـ AI HTML**
- أوقف auto-trigger في `HyperframesMotionOverlay.jsx` الذي ينادي `/generate-motion-html`، ووجّهه لـ `/build-motion-template`.
- احتفظ بـ `generate-motion-html` كـ fallback خلف flag فقط لو حبيت (اختياري — المستخدم طلب "بس يستعمل القوالب").

### ملفات تتأثر
- جديد: `src/lib/motion-builder.js`, `src/app/api/project/build-motion-template/route.js`
- جديد: `public/motion/templates/*.html` + `assets/` (المرحلة 0.2)
- تعديل: `src/app/editor/[id]/components/HyperframesMotionOverlay.jsx` (مصدر الـ iframe + لا AI trigger)
- تعديل: `src/app/api/project/render-hyperframes/route.js` (handoff على `#cut`)
- تعديل: `src/app/editor/[id]/components/VideoPlayer.jsx` (handoff بالمعاينة)
- موجود يُعاد استخدامه: `src/lib/motion-selector.js`

### اختبار القبول
- موشن واحد لكل قالب من الـ8 يطلع صحيح في المعاينة **والرندر** (نفس الشكل).
- shim: `window.__HF_MOTION_API.applySeek` موجودة داخل كل iframe (افحص بالـ console).
- الفيديو الأصلي يعمل zoom→slide قبل ظهور الموشن، وslide→zoom بعده (مو قفزة).
- لا أي استدعاء لـ Claude لتوليد HTML.

---

## البند 3 — نسبة البي رول → 15%

### الهدف
رفع حصة البي رول من 10% إلى **15%** (السكل المرجعي 20%، المستخدم اختار 15%).

### الوضع الحالي
`src/lib/overlay-timing.js` — التوزيع النسبي يُحسب في الـ pipeline الذي يبني `motion_codes.json` (مش كله ثابت في هذا الملف). الثوابت المعروفة: `MIN_OVERLAY_SEC=1.5`, `BROLL_RENDER_CAP_SEC=3`, `BROLL_BLEED_SEC=0.5`. الـ CLAUDE.md يوثّق `TARGET_RATIOS.broll = 0.10`.

### التغيير المطلوب
1. ابحث عن `TARGET_RATIOS` (grep في `src/lib/` و`src/app/api/process/`):
   ```bash
   grep -rn "TARGET_RATIOS\|broll.*0\.1\|0\.10" src/
   ```
2. غيّر `broll: 0.10 → 0.15`.
3. أعِد التوازن إن لزم بحيث المجموع منطقي. توزيع السكل المرجعي خارج الهوك: موشن 0.35 + سبلت 0.15 + بي رول 0.20 + متكلم 0.30. اقتراح للموقع مع اختيار المستخدم:
   - `motion: 0.33` (كما هو) · `split: 0.20` (كما هو) · **`broll: 0.15`** · الباقي متكلم.

### ملفات تتأثر
- `src/lib/overlay-timing.js` و/أو الملف الذي يعرّف `TARGET_RATIOS` فعلياً (يُحدّد بالـ grep).
- لا تغيير في المعاينة/الرندر (يقرآن النتيجة).

### اختبار القبول
- فيديو 30s بعد الهوك ~24s → بي رول مستهدف ~3.6s (بدل ~2.4s).
- عدّ ثواني البي رول الفعلية في `motion_codes.json` ≈ 15% من (المدة − الهوك).

---

## البند 4 — Critical Moment Overlay (كقالب موشن)

### الهدف
قالب تاسع: لحظة حرجة (شاشة سوداء 0.85 + كلمة-كلمة كبيرة + hit لكل كلمة)، يُختار كأي موشن لكن منطقه أبسط (لا Kinetic Handoff، لا أصوات in/out — بدلها hit2 لكل كلمة).

### مصدر القيم (السكل — `docs/03-captions.md` ~474-551 + جدول SKILL.md)
- **الموقع**: منتصف الفيديو فقط 30%–70% من المدة.
- **عدد الكلمات**: 3–7.
- **المدة**: 1.5–3s (من word timestamps الفعلية).
- **overlay**: `background:#000`, `opacity 0→0.85` (fade-in 0.25s power2.out)، خروج fade-out 0.20s power2.in.
- **الكلمة**: واحدة مرئية فقط (السابقة تختفي فوراً بـ `overwrite:'auto'`)، `font-size:180px`, `font-weight:900`, أبيض، `top:800px`, RTL.
- **حركة الكلمة**: translateY 25→0 + blur 3px→0 + opacity 0→1، `duration = max(0.04, min(0.18, gap*0.85))`, easing `cubic-bezier(0.215,0.61,0.355,1)`.
- **الصوت**: `hit2.mp3` لكل كلمة، `volume 0.45`، track فريد لكل كلمة.

### الوضع الحالي
الموقع عنده `motion-selector.js` فيه `CRITICAL_WORDS` (انتبه/احذر/خطر/تحذير...) — أساس الاختيار جاهز. لا overlay مخصّص حالياً.

### التغيير المطلوب
1. أنشئ مكوّن معاينة `src/app/editor/[id]/components/LiveCriticalMomentOverlay.jsx` يقرأ من `motion.type === 'critical'`:
   - يستخرج كلمات المقطع من `captions`/`speech_blocks` (word timestamps).
   - يطبّق القيم أعلاه مدفوعاً بـ `currentTime`.
2. أضف توليده في `render-hyperframes/route.js` كـ HTML clip (overlay div + spans + `<audio>` hit2 لكل كلمة) بـ `data-track-index` فريد (ابدأ من 220+i كما السكل).
3. أضفه في `computeOverlayPlan` كنوع overlay له قاعدة الموقع 30–70% (ارفض إن خارج النطاق)، وادمجه في منطق منع التداخل.
4. أضف خيار "critical" في اختيار القالب (selector → عند `CRITICAL_WORDS`).
5. انسخ `hit2.mp3` (المرحلة 0.1).

### ملفات تتأثر
- جديد: `LiveCriticalMomentOverlay.jsx`
- تعديل: `render-hyperframes/route.js` (HTML + audio)، `overlay-timing.js` (نوع + قاعدة 30-70%)، `VideoPlayer.jsx` (ضمّ المكوّن)، `motion-selector.js` (إخراج type=critical).

### اختبار القبول
- مقطع فيه "احذر/خطر" في منتصف الفيديو → شاشة سوداء 0.85 + كلمات 180px تتعاقب واحدة-واحدة + hit2 مع كل كلمة.
- لا يظهر في أول 30% أو آخر 30%.
- المعاينة == الرندر.

---

## البند 5 — Word-level cut anchoring

### الهدف
بناء حدود السقمنت من **word timestamps** الفعلية (أول كلمة `.start`، آخر كلمة `.end`)، لا من segment.start/end المقرّبة. + قاعدة L5 (الكلمة الممدودة = سكتة مقنّعة).

### الوضع الحالي
`src/app/api/project/update-timeline/route.js` (~112-143): **أصلاً يستخدم word-level** للكابشن:
```js
if (w.start_time >= seg.start - 0.1 && w.end_time <= seg.end + 0.1) {
  segWords.push({ globalStart: outputTime + max(0, w.start_time - seg.start), ... });
}
```
لكن **حدود seg نفسها** (`seg.start`/`seg.end`) تأتي من `decisions` (`buildFinalSegments`)، وهي segment-level من ElevenLabs (`process/route.js` ~605-672). `speech_blocks.json` فيه `words[{start_time,end_time,content}]` ✅ متاح.
- silence threshold حالي: `-32dB / 0.4s` (process ~227). merge blocks لو gap<1.0 ومدة≤8.0.

### مصدر القيم (السكل — `docs/02-cuts.md` + SKILL §دقة القص)
1. seg_start = أول `word.start` داخل السقمنت، seg_end = آخر `word.end` (مو حدود whisper segment).
2. padding على مستوى الكلمة: **head −0.05s، tail +0.10s** (mlx fallback head −0.08s).
3. فجوة داخلية > 0.5s داخل seg → قسّمه لـ2.
4. **L5**: آخر كلمة في السقمنت مدتها > 1.5s → `seg.end = word.start + min(1.0, word.duration)` (سكتة ممتدة ضمن timestamp الكلمة).
5. احذف hallucination المتكرر على الصمت (نص متكرر آخر الفيديو).

### التغيير المطلوب
في `update-timeline/route.js` → `buildFinalSegments` (أو دالة جديدة `anchorSegmentsToWords`):
```js
function anchorSegmentsToWords(seg, speechBlocks) {
  // اجمع كل الكلمات داخل [seg.start, seg.end]
  const words = [];
  for (const b of speechBlocks) for (const w of (b.words||[]))
    if (w.start_time >= seg.start - 0.05 && w.end_time <= seg.end + 0.05) words.push(w);
  if (!words.length) return seg;
  let start = words[0].start_time - 0.05;            // head padding
  let end   = words[words.length-1].end_time + 0.10; // tail padding
  // L5: آخر كلمة ممدودة = سكتة مقنّعة
  const last = words[words.length-1];
  const lastDur = last.end_time - last.start_time;
  if (lastDur > 1.5) end = last.start_time + Math.min(1.0, lastDur) + 0.10;
  return { ...seg, start: Math.max(0, start), end };
}
// + كشف فجوة داخلية > 0.5s بين كلمتين متتاليتين → split السقمنت
```
- طبّقها على كل seg بحالة keep قبل حساب outputStart.
- احتفظ بفحص hallucination (لو text متكرر >N مرات على نهاية صامتة → remove).

### ملفات تتأثر
- `src/app/api/project/update-timeline/route.js` (الأساسي)
- ربما `src/app/api/process/route.js` (نقطة بناء decisions الأولية) للتوحيد.

### اختبار القبول
- `cut.mp4` duration = Σ(seg.duration) ± 0.05s.
- لا سكتة بصرية ≥0.3s عند الكتات.
- مقطع ينتهي بكلمة طويلة (مثل "انتهى" 2.8s) → السكتة المقنّعة تُقصّ (seg.end مبكر).
- لا فجوة داخلية >0.5s داخل أي سقمنت معتمد.

---

## البند 6 — Iconify validation + أيقونات مختبَرة + Wikipedia للوقوات

### الهدف
(أ) التحقق من وجود الأيقونة (200/404) قبل الاستخدام + قائمة `line-md` مختبَرة وقائمة ممنوعة. (ب) جلب صور الشعارات/الشخصيات من Wikipedia/Wikimedia (موجود جزئياً) وربطه باختيار أيقونة/صورة الموشن.

### الوضع الحالي
- `icons/route.js`: schema للأيقونة (`iconName: "line-md:phone"`)، يستخدم `https://api.iconify.design/{iconName}.svg`، **بدون أي validation 200/404**.
- `icons/propose/route.js`: قائمة `POPULAR_LINE_MD` + Claude يختار.
- `search-images/route.js`: **موجود تكامل Wikipedia + Wikimedia Commons** (opensearch → pageimages، ثم commons fallback) + Pexels للمفاهيم. ✅

### مصدر القيم (السكل — `MOTION-API.md` + `MOTION-TEMPLATES.md`)
- أمر التحقق:
  ```bash
  curl -s -o /dev/null -w "%{http_code}" "https://api.iconify.design/line-md:ICON_NAME.svg"
  # 200 موجود · 404 غير موجود
  ```
- أيقونات `line-md` مختبَرة (200): `security-twotone`, `lightbulb-twotone`, `check-all`, `alert-twotone`, `cancel-twotone`, `minus-circle-twotone`, `close-circle-twotone`, `image-twotone`, `play-twotone`, `downloading-loop`, `uploading-loop`, `speedometer-loop`, `loading-loop`, `compass-loop`, `arrow-small-down`, `clipboard-check`.
- ممنوعة (404): `remove-circle-twotone`, `close-twotone`, `remove-circle`, `chart-line`, `remove-twotone`.
- مصدر الشعارات للأسماء (Claude/Anthropic/YouTube...): Wikimedia Commons thumb API:
  ```
  https://commons.wikimedia.org/w/api.php?action=query&titles=File:NAME&prop=imageinfo&iiprop=url&iiurlwidth=960&format=json
  ```

### التغيير المطلوب
1. في `icons/route.js` (وعند اختيار أيقونة الموشن في البند 2): دالة validation server-side:
   ```js
   async function iconExists(name){
     const r = await fetch(`https://api.iconify.design/${name}.svg`, { method:'HEAD' });
     return r.status === 200;
   }
   // عند 404 → استبدل بأقرب من القائمة المختبَرة (fallback map موضوعي).
   ```
2. أضف ثابت `TESTED_LINE_MD` + `BANNED_ICONS` في `src/lib/icons-catalog.js` (جديد) واستخدمه في `icons/propose` لتقييد اختيار Claude.
3. في البند 2 عند قالب `icon-callout`: مرّر الأيقونة المختارة عبر validation. لو فشلت → fallback من القائمة المختبَرة حسب الموضوع.
4. الشعارات/الشخصيات المسماة: استخدم `search-images` الموجود (Wikipedia→Commons) لجلب الصورة، ودعم `icon_image` (صورة محلية بدل Iconify) في قالب `icon-callout` — كما L4 في السكل (استبدال `src="https://api.iconify.design/..."` بمسار صورة).

### ملفات تتأثر
- `src/app/api/project/icons/route.js` (validation)
- `src/app/api/project/icons/propose/route.js` (تقييد بالقائمة)
- جديد: `src/lib/icons-catalog.js` (القوائم)
- موجود: `src/app/api/project/search-images/route.js` (Wikipedia/Commons — للوقوات)
- البند 2: دعم `icon_image` في `icon-callout`.

### اختبار القبول
- أيقونة غير موجودة (مثل `remove-twotone`) → النظام يستبدلها تلقائياً بأخرى صحيحة (مو موشن بدون أيقونة).
- اسم شركة معروف → يجلب لوجو من Wikimedia ويظهر في `icon-callout` بدل أيقونة عامة.

---

## البند 7 — ستايل كابشن Dialogue (جملتين-جملتين)

### الهدف
ستايل كابشن جديد اسمه **`dialogue`** يعرض الكابشن على شكل **أزواج (pairs)**: سطرين فوق بعض يظهرون **مع بعض** بنفس التوقيت، ثم فراغ **0.4s** قبل الزوج الجاي. نفس الشكل البصري للـ Dialogue Headline في السكل لكن **مطبّق على كل كابشنات الفيديو** (مو الهوك فقط). يُختار من قائمة ستايلات الكابشن بجانب Netflix / Content Creator / كلمة-كلمة.

### مصدر القيم (السكل — `scripts/build_composition.py`)
**CSS (`.dh-line`)** — منقولة حرفياً (أسطر 195-197):
```css
.dh-line {
  position: absolute;
  left: 0; width: 1080px;
  text-align: center;
  font-size: 88px;          /* مش 108 — يدخل نصوص أطول */
  font-weight: 900;
  line-height: 1.0;
  text-shadow: 0 7px 0 rgba(0,0,0,0.92);
  direction: rtl;
  z-index: 30;
}
.dh-slot-0 { bottom: 540px; }   /* السطر الأول (الأعلى) */
.dh-slot-1 { bottom: 420px; }   /* السطر الثاني — فاصل 120px */
```
> ملاحظة مقاسات: قيم السكل على مسرح 1080×1920. في الموقع المعاينة تستخدم `cqh/cqw` — حوّل: `bottom 540px → 540/1920*100 = 28.125cqh`، `420px → 21.875cqh`، `font-size 88px → 88/1920*100 = 4.583cqh`. (الرندر `render-hyperframes` يستخدم px مباشرة كما السكل.)

**منطق الأزواج (`build_dialogue_pairs`, gap=0.4)** — أسطر 87-130:
1. رتّب الأسطر حسب `s` (وقت البداية).
2. اجمع كل سطرين متتاليين بـ slot مختلف في **زوج واحد** (slot 0 + slot 1). لو السطر التالي نفس slot → الزوج سطر واحد.
3. `pair_start = min(starts)`. كلا السطرين في الزوج يأخذان **نفس** `data-start` و`data-duration` → يظهرون ويختفون **معاً**.
4. `pair_end = max(pair_start + 0.3, next_pair_start − 0.4)`. آخر زوج: `pair_end = max(line.e) + 0.3`.
5. **≤3 كلمات لكل سطر** — لو أطول، قسّمه لـ chunks من 3، slot بالتناوب `(slot+ci)%2`.

**التناوب الافتراضي للكابشن** (أسطر 268-291):
- `slot = li % 2` (0,1,0,1...) · `enter = 'right' if slot==0 else 'bottom'` · `color = '#fff'` افتراضياً.
- IDs تبدأ من 1000 لتجنّب التصادم مع dialogue headline (لو موجود).

**حركة الدخول (GSAP)** — منقولة حرفياً (أسطر 380-390):
```js
// لكل عنصر .dh-line حسب data-enter:
let from;
if (enter === "right")       from = { x: -260, opacity: 0 };
else if (enter === "left")   from = { x:  260, opacity: 0 };
else if (enter === "bottom") from = { y:  110, opacity: 0 };
else if (enter === "top")    from = { y: -110, opacity: 0 };
else                         from = { opacity: 0 };
tl.fromTo(el, from, { x:0, y:0, opacity:1, duration:1.0, ease:"expo.out" }, pairStart);
```
> أي: السطر الأول (slot 0) ينزلق من **اليمين** (x −260)، الثاني (slot 1) يطلع من **تحت** (y +110)، كلاهما `duration 1.0` بـ `expo.out`، ويبدآن في نفس اللحظة `pairStart`.

**Auto-Tatwil (`auto_tatwil`, count=5)** — أسطر 69-86 (يُطبّق فقط لو لون السطر ذهبي `#FFD23F`/`#FFE500`):
- خذ أطول كلمة في السطر، أدخل `ـ`×5 **بعد أول حرف يقبل الاتصال يساراً** (أي حرف **ليس** من المجموعة `ا أ إ آ د ذ ر ز و ؤ ة`).
- لو الكلمة أصلاً فيها `ـ` → اتركها (override يدوي).
```js
const NO_LEFT_JOIN = new Set("اأإآدذرزوؤة");
function autoTatwil(word, count = 5){
  if(!word || word.includes("ـ")) return word;
  for(let i=0; i<word.length-1; i++){
    if(!NO_LEFT_JOIN.has(word[i])) return word.slice(0,i+1) + "ـ".repeat(count) + word.slice(i+1);
  }
  return word;
}
```

**الصوت (اختياري — من نسخة الهدلاين)**: `dh-hit` = `hit.wav` عند `pair_start` لكل سطر، `duration 0.3`, `volume 0.4`, track فريد. (في وضع الكابشن العادي السكل ما يضيف hit؛ نخلي إضافته **خياراً** — موصى به للإيقاع.)

### الوضع الحالي بالموقع
- ستايلات الكابشن الحالية في `render-hyperframes/route.js` (~302-400): **Hook words** (per-word drop-in)، **Creator** (sub-lines stagger 0.3s)، **Netflix** (pill شفاف)، **Word-by-word**.
- المعاينة: `src/app/editor/[id]/components/LiveCaptionsOverlay.jsx` يقرأ `project.captions` ويطبّق نفس الستايلات (نفس `splitIntoSubLines`).
- اختيار الستايل: مخزّن في إعدادات المشروع (ابحث `captionStyle` في `SettingsSidebar.jsx`/`editor-store.js`/`project`).

### التغيير المطلوب
1. **أضف خيار `dialogue`** لقائمة ستايلات الكابشن (UI): في `SettingsSidebar.jsx` (أو حيث تُعرض Netflix/Creator/word-by-word).
2. **المعاينة** — `LiveCaptionsOverlay.jsx`: عند `captionStyle === 'dialogue'`:
   - حوّل `project.captions` → أسطر dialogue (slot بالتناوب، enter right/bottom، لون أبيض).
   - طبّق ≤3 كلمات/سطر + `build_dialogue_pairs` (انقلها JS).
   - ارسم كل زوج: سطرين بـ slot 0/1، يظهرون معاً عند `pairStart` بحركة `fromTo` أعلاه (مدفوعة بـ `currentTime`).
   - طبّق auto-tatwil على الكلمات الذهبية.
3. **الرندر** — `render-hyperframes/route.js`: أضف فرع `dialogue` في مولّد الكابشن يطبع `<div class="dh-line dh-slot-N" data-enter=... style="color:...">` لكل سطر داخل `#caption-container` (z-index 25) + tween الدخول في الـ master tl. **نفس القيم** = نفس الشكل preview/render.
4. **CSS**: أضف `.dh-line` + `.dh-slot-0/1` في `globals.css` (للمعاينة) وفي مولّد `<style>` بالـ master.html (للرندر).
5. **منطق `()` = ذهبي** (إن أردت ربطه): الكلمة بين قوسين في الكابشن → `color:#FFD23F` على سطرها → يتفعّل auto-tatwil تلقائياً.
6. **توافق مع الهدلاين**: لو المستخدم اختار "بدون هدلاين" + كابشن `dialogue`، هذا هو الوضع المقصود (الكابشن يلعب دور الهدلاين على طول الفيديو). تأكد ما يتعارض مع هدلاين ثابت لو مفعّل (الستايل dialogue يفترض لا هدلاين، مثل M في السكل).

### ملفات تتأثر
- `src/app/editor/[id]/components/LiveCaptionsOverlay.jsx` (المعاينة + منطق pairs/tatwil)
- `src/app/api/project/render-hyperframes/route.js` (فرع dialogue + CSS + tween)
- `src/app/globals.css` (`.dh-line`, `.dh-slot-0/1`)
- `src/app/editor/[id]/components/SettingsSidebar.jsx` (خيار الستايل)
- (اختياري) helper مشترك `src/lib/dialogue-pairs.js` يضمّ `buildDialoguePairs` + `autoTatwil` ليستعمله الجانبان (يحفظ قاعدة المعاينة==الرندر).

### اختبار القبول
- اختر ستايل `dialogue` → الكابشن يطلع **سطرين فوق بعض** (bottom 540/420px)، 88px، يظهرون معاً، فراغ 0.4s بين الأزواج.
- السطر الأعلى ينزلق من اليمين، الأسفل يطلع من تحت، duration 1.0 expo.out.
- كلمة بين `()` → ذهبية + ممدودة بالتطويل (ـــ).
- ≤3 كلمات لكل سطر (الأطول يتقسّم تلقائياً).
- المعاينة == الرندر (نفس `buildDialoguePairs`).

---

## ترتيب التنفيذ الموصى به

1. **المرحلة 0** (نسخ الأصول) — يفتح كل شي.
2. **البند 5** (word-level cut) — مستقل، يحسّن الأساس.
3. **البند 3** (نسبة 15%) — سطر واحد، سريع.
4. **البند 1** (أصوات الموشن) — مستقل وسهل.
5. **البند 6** (أيقونات + Wikipedia) — يمهّد للبند 2.
6. **البند 7** (ستايل Dialogue) — مستقل عن الموشن، يعتمد على المرحلة 0.1 فقط (hit) — ينفّذ في أي وقت.
7. **البند 2** (القوالب الـ8 + Kinetic Handoff) — الأكبر، يعتمد على 0/1/6.
8. **البند 4** (Critical Moment) — قالب إضافي بعد بنية البند 2.

## مخاطر / نقاط انتباه
- **عقد الـ iframe**: قوالب السكل تُسجّل `window.__timelines`، الموقع يتوقع `__HF_MOTION_API.applySeek` — الـ shim (2.1.6) ضروري وإلا الموشن يتجمّد.
- **transform-origin على `#cut`**: بدون `center` + `top/left` صريحة، الزوم/السلايد ما يشتغلون.
- **المعاينة==الرندر**: أي قيمة تضيفها في الرندر، ضِفها بالمعاينة (نفس القيم).
- **رصيد Anthropic**: البند 2 يقلّل الاعتماد على AI HTML (ميزة) لكن اختيار القالب/النص لا يزال قد يستخدم Claude.
- **`TARGET_RATIOS`**: تأكد من موقعه الفعلي بالـ grep قبل التعديل (قد يكون في pipeline مو في overlay-timing.js).

## أوامر فحص أولية قبل البدء
```bash
cd "/Users/aboaljabr/Documents/مونتاج موقع ٢/video-editor"
grep -rn "TARGET_RATIOS" src/                 # موقع نسب التوزيع الفعلي
grep -rn "generate-motion-html" src/          # نقاط استدعاء توليد الموشن AI
grep -rn "__HF_MOTION_API\|applySeek" src/    # عقد قيادة الـ iframe
grep -rn "splitShift\|H \* 0.25\|0.25" src/app/api/project/render-hyperframes/route.js
```
