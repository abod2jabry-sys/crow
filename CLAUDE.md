# CLAUDE.md — توثيق نظام Video Editor (مايو ٢٠٢٦)

> هذا الملف للمحادثات الجديدة مع Claude. اقرأه كاملاً قبل ما تعدل أي شي. السياق هنا = **شو الموقع، شو محرك الرندر، شو الطبقات، وشو القواعد**.

---

## ١. ما هو هذا المشروع؟

محرر فيديو ذكي بـ Next.js 16 + React 19. المستخدم يرفع فيديو "متحدث" (talking head)، النظام:
- يفرّغ الصوت بـ ElevenLabs Scribe v2
- يكتشف السكتات ويحذفها
- يولّد عناوين (٣ خيارات) + موشن جرافيكس + بي رول
- يعرض المعاينة الحية مع overlays حقيقية
- يصدّر فيديو نهائي مطابق ١٠٠٪ للمعاينة

**Stack:** Next.js (App Router) · Anthropic Claude · ElevenLabs · Pexels · ffmpeg + ffprobe (npm) · HyperFrames CLI · GSAP

---

## ٢. ⚠️ Remotion محذوف بالكامل (Phase 3 خلصت)

**لا تستورد أي شي من `remotion` أو `@remotion/*`** — كل ذلك حُذف في مايو ٢٠٢٦. الملفات التالية **غير موجودة** ولا يجب إعادة إنشائها:
- `src/remotion/` (المجلد كاملاً)
- `src/app/preview/[id]/`
- `src/app/editor/[id]/components/RemotionPlayerWrapper.jsx`
- أي `VideoComposition.jsx`، `MotionLibrary.jsx`، `CaptionStyles.jsx`

محرك الرندر الوحيد الآن = **HyperFrames CLI** (`npx hyperframes@0.5.3 render`) عبر:
- `src/app/api/project/render-hyperframes/route.js` — يبني master.html ويشغّل CLI
- `src/app/api/process/route.js` step 7 يستدعي الأعلى (لا fallback ثاني)

---

## ٣. مسار التصدير (Export Pipeline)

```
زر "تصدير" في المحرر
   ↓ ينتظر handleSaveAndRebuild() لو فيه تعديلات (ضمان: المعاينة == الرندر)
   ↓
POST /api/process { step: 7 }
   ↓ forward
POST /api/project/render-hyperframes
   ↓
[A] ffmpeg concat: لكل segment kept → cut_part_N.mp4 → cut.mp4
       - -ss preRoll BEFORE -i (keyframe) + -ss fineSeek AFTER -i (sample-accurate)
       - -map 0:v:0 -map 0:a:0 (الـ .mov فيه ٤ مسارات صوت — نختار الأول)
       - libx264 CRF 14 preset slow (visually lossless)
       - AAC 48kHz stereo، fps موحد
   ↓
[B] توليد projects/<id>/hyperframes/index.html (master composition):
       - <video id="cut" data-start="0" data-duration="totalSec" src="cut.mp4">
       - لكل motion: <iframe id="motion-N-iframe" src="hyperframes/motion_N.html">
       - لكل b-roll/split: <video|img> مع fade-in/out via tl
       - كل caption sub-line + hook word: <span> مع gsap entrance
       - كل headline line: <span> بستايل dark/light/yellow
       - كل audio track: <audio> (sfx من /sounds/ أو user-uploaded)
       - GSAP master timeline مع جميع الـ tweens + iframe seek bridge
   ↓
[C] npx hyperframes@0.5.3 render --output final_output.mp4 --fps N
       - HF يستخدم Puppeteer + ffmpeg تحت الكواليس
       - يلتقط الإطارات بـ screenshot mode (لأن iframes موجودة)
       - يدمج الفيديو + صوت السي تي.mp4 + كل الـ audio tracks
   ↓
final_output.mp4
```

### الـ Iframe Seek Bridge (مشكلة دقيقة)

HyperFrames يستخدم `screenshot capture mode` للـ iframes (ما يحرّك الـ iframe الداخلي). الموشن داخل iframe له GSAP timeline خاص ما يتحرّك تلقائياً.

**الحل:** harness.js داخل كل motion HTML يكشف API على window:
```js
window.__HF_MOTION_API = { tl, applySeek, duration };
```

في master.html، الـ master tl يستدعي مباشرة:
```js
tl.eventCallback("onUpdate", () => {
  for (const m of HF_MOTION_DRIVERS) {
    const ifr = document.getElementById(m.id);
    ifr.contentWindow.__HF_MOTION_API.applySeek(local); // SYNCHRONOUS
  }
});
```

استدعاء مباشر متزامن → DOM يتحدّث قبل HF يلتقط الـ frame.

---

## ٤. مسار المعاينة (Live Preview)

المحرر يستخدم `<video>` ساذج + طبقات React overlay فوقه:

| Overlay | الملف | يقرأ من |
|---------|-------|---------|
| **Motion** | [`HyperframesMotionOverlay.jsx`](src/app/editor/[id]/components/HyperframesMotionOverlay.jsx) | `motion.htmlPath` → iframe |
| **Captions** (4-word stagger) | [`LiveCaptionsOverlay.jsx`](src/app/editor/[id]/components/LiveCaptionsOverlay.jsx) | `project.captions` |
| **Headline** (dark/light/yellow) | [`LiveHeadlineOverlay.jsx`](src/app/editor/[id]/components/LiveHeadlineOverlay.jsx) | `project.headlines[0]` |
| **B-roll/Split** | [`LiveBrollOverlay.jsx`](src/app/editor/[id]/components/LiveBrollOverlay.jsx) | `motion.type === 'broll' \| 'split'` |
| **SFX** | [`LiveAudioOverlay.jsx`](src/app/editor/[id]/components/LiveAudioOverlay.jsx) | `project.audioTracks` |

كل هذي تستخدم نفس `computeOverlayPlan` من `src/lib/overlay-timing.js` اللي يستخدمه master.html → **التوقيت متطابق ١٠٠٪**.

---

## ٥. توليد الموشن بالـ AI

**كل موشن HTML مولّد بـ Claude (Sonnet 4.5)**، لا قوالب جاهزة.

```
POST /api/project/generate-motion-html { projectId, motionIndex }
   ↓
يقرأ نص المقطع المنطوق + وصف الموشن + الكلمة البطل + bgSeed
   ↓
يبني prompt مفصّل (يفرض استخدام HF.boot + harness + قواعد GSAP seek)
   ↓
Claude يكتب <script>HF.boot({build({layers, c, params, tl, dur, autoFit}){ ... }})</script>
   ↓
يُحفظ في projects/<id>/hyperframes/motion_N.html
   ↓
يُكتب motion.htmlPath = "hyperframes/motion_N.html" في motion_codes.json
```

**التنسيق البصري بين الموشنات:**
- نفس `bgSeed` لكل الموشنات (مأخوذ من أول موشن)
- siblingHints: الـ AI يعرف عن الموشنات الأخرى ويستخدم نفس عائلة التصميم

**Auto-trigger:** `HyperframesMotionOverlay` يفجّر `/generate-motion-html` تلقائياً عند فتح المحرر إذا الموشن ما عنده `htmlPath`.

---

## ٦. القواعد الزمنية للـ Overlays

في [`src/lib/overlay-timing.js`](src/lib/overlay-timing.js) → `computeOverlayPlan`:

| القاعدة | القيمة |
|---------|--------|
| `HOOK_SEGMENT_COUNT` | 2 — أول مقطعين محظورين تماماً (لا overlay) |
| `TARGET_RATIOS.motion` | 0.33 من المدة بعد الهوك |
| `TARGET_RATIOS.broll` | 0.10 |
| `TARGET_RATIOS.split` | 0.20 |
| `MAX_OVERLAY_SEC` | 2 ثواني — حد أعلى لكل overlay |
| `MIN_MOTIONS` | 2 — حد أدنى موشن لكل فيديو (يُتولّد synthetic إذا الـ AI رجّع أقل) |

- **منع التداخل:** فحص زمني `acceptedRanges.some(...)` يضمن لا overlap بين أي اثنين (motion/broll/split)
- **موشن يفوز عند التصادم:** `subtractMotions(brollRange, motionRanges)` يقلّص البي رول لأكبر slot فاضي قرب الموشن
- **استثناء قرب القطع:** `Math.min(MAX_OVERLAY_SEC, segDur + bleed)` — لو السيقمنت أقصر من ٢s، الـ overlay يتقلّص

---

## ٧. Auto-SFX (يضيف ساوند إفكت تلقائياً)

[`/api/project/auto-sfx`](src/app/api/project/auto-sfx/route.js) يطلق تلقائياً بعد مرحلة الموشن (`step 6` في `/api/process`):

| المؤثر | الملف من `/public/sounds/` | متى | volume |
|--------|---------------------------|------|--------|
| Riser | `riser.wav` | t=0 (تحت الهوك) | 0.35 |
| Whoosh | `whoosh.wav` | -0.25s قبل كل موشن/بي رول | 0.30 |
| Hit | `hit.wav` | عند ٣٠٪ من كل موشن | 0.40 |
| Shutter | `shutter1.wav` | نهاية الفيديو | 0.30 |

التراكات تتعلّم بـ `library: true` flag → تأتي من `/sounds/` بدل `/api/video?type=audiotrack`.

---

## ٨. AI Chat Auto-Analyze

[`AIChatPanel.jsx`](src/app/editor/[id]/components/AIChatPanel.jsx) عند فتح المشروع لأول مرة (per `sessionStorage`):
- يطلق تلقائياً: *"حلّل الفيديو وارجع قائمة أوامر قابلة للتنفيذ"*
- يحفظ flag `ai-auto-analyzed:<projectId>` فلا يتكرر
- الذاكرة: ٢٠ رسالة سابقة + تعليم صريح "اقرأ الرسائل السابقة قبل الرد"

---

## ٩. ملفات المشروع المهمة

```
projects/<id>/
├── meta.json               — مسار الإدخال + currentStep
├── input.mov               — الفيديو الخام
├── audio.wav               — الصوت المستخرج
├── enhanced_audio.wav      — صوت محسّن (denoised)
├── video_info.json         — fps/width/height
├── silences.json           — السكتات المكتشفة (-32dB / 0.4s)
├── speech_blocks.json      — كلمات + timestamps من ElevenLabs
├── segments_decision.json  — keep/remove decisions
├── final_segments.json     — output time mapping
├── captions.json           — كابشن في output time
├── headlines.json          — ٣ عناوين مقترحة
├── motion_codes.json       — { type:motion|broll|split, htmlPath, props, ... }
├── audio_tracks.json       — sfx + user audio
├── transitions.json        — user transitions
├── cut.mp4                 — كل المقاطع المبقاة (concat ffmpeg)
├── final_output.mp4        — الإخراج النهائي
├── render.sh               — السكربت اللي يستدعي hyperframes render
├── render.log              — log الرندر
├── progress.json           — { progress, status, engine }
└── hyperframes/
    ├── index.html          — master composition (يبنيه render-hyperframes)
    ├── meta.json
    ├── hyperframes.json
    └── motion_N.html       — كل موشن HTML مولّد بـ AI
```

---

## ١٠. ملفات الكود المهمة

```
src/
├── app/
│   ├── api/
│   │   ├── process/route.js                — pipeline 7 steps (انتهاء = step 7 رندر)
│   │   ├── project/
│   │   │   ├── route.js                    — GET project (يجمع كل JSONs)
│   │   │   ├── generate-motion-html/       — AI يولّد HTML لكل موشن
│   │   │   ├── render-hyperframes/         — Phase 3 محرك التصدير
│   │   │   ├── auto-sfx/                   — يضيف ساوند إفكت تلقائياً
│   │   │   ├── ai-agent/                   — شات Claude tool-use
│   │   │   ├── ai-command/                 — تنفيذ أمر AI
│   │   │   ├── update-timeline/            — يحفظ decisions/silences/segments
│   │   │   ├── update-broll/, edit-caption-word/, etc.
│   │   │   └── ...
│   │   └── video/route.js                  — يخدم ملفات المشروع
│   └── editor/[id]/
│       ├── page.js                         — الصفحة الرئيسية للمحرر
│       └── components/
│           ├── VideoPlayer.jsx             — يضم كل الـ live overlays
│           ├── Timeline.jsx                — تايم لاين سحب/قص
│           ├── TranscriptSidebar.jsx       — تعديل النص (optimistic)
│           ├── ExportPanel.jsx             — زر التصدير + ينتظر save
│           ├── AIChatPanel.jsx             — شات + auto-analyze
│           ├── HyperframesMotionOverlay.jsx — iframe motions
│           ├── LiveCaptionsOverlay.jsx     — كابشن creator + hook
│           ├── LiveHeadlineOverlay.jsx     — هدلاين dark/light/yellow
│           ├── LiveBrollOverlay.jsx        — بي رول/سبلت
│           └── LiveAudioOverlay.jsx        — sfx + موسيقى
├── lib/
│   ├── overlay-timing.js                   — computeOverlayPlan (شغل الـ timing)
│   ├── claude.js                           — Anthropic client
│   ├── motion-selector.js                  — كان للقوالب القديمة (ما زال موجود لـ regenerate-motion props)
│   └── fonts.js                            — قائمة الخطوط
└── remotion/                               — ⚠️ محذوف، لا تنشئه
```

---

## ١١. Public Assets

```
public/
├── backgrounds/IMG_2946-2952.JPG   — ٧ خلفيات للموشن (palette مرتبط)
├── sounds/                          — مكتبة SFX
│   ├── burst.wav
│   ├── hit.wav
│   ├── riser.wav
│   ├── shutter1.wav, shutter2.wav
│   └── whoosh.wav
└── motion/hyperframes/
    ├── lib/
    │   ├── gsap.min.js              — مرفقة محلياً (CDN ينحجب أحياناً)
    │   └── harness.js               — palette + Ken Burns + seek + __HF_MOTION_API
    └── counter/index.html           — composition reference (Phase 1 prototype)
```

---

## ١٢. متغيرات البيئة المطلوبة

```
ANTHROPIC_API_KEY=sk-ant-...        # كل استدعاء Claude (موشن، عناوين، شات)
ELEVENLABS_API_KEY=sk_...           # تفريغ الصوت (Scribe v2)
PEXELS_API_KEY=...                  # بحث البي رول
OPENROUTER_API_KEY=sk-or-...        # legacy (regenerate-motion props لسة يستخدمه)
KIE_API_KEY=...                     # Runway AI broll generation (اختياري)
NEXT_PUBLIC_API_URL=                # يُحلّ تلقائياً من request.url لو فاضي
```

---

## ١٣. القاعدة الذهبية: المعاينة == الرندر

كل ما عرضته `<VideoPlayer>` فوق الـ `<video>` لازم يطلع في `final_output.mp4` بنفس الشكل.

**كيف:**
- نفس `computeOverlayPlan` للجانبين
- نفس ملف `motion_N.html` يُحقن في الجانبين (عبر iframe)
- نفس قواعد splitIntoSubLines للكابشن
- نفس `bgSeed` + AI HTML للموشن
- ExportPanel ينتظر `handleSaveAndRebuild` يكتمل قبل الرندر (يفلش الـ debounce)

**لو لقيت اختلاف:**
1. اقرأ `master.html` المولّد في `projects/<id>/hyperframes/index.html`
2. قارنه مع DOM الـ `<VideoPlayer>` في المتصفح
3. الفرق دائماً يكون في: cqh في preview vs px في render، أو animation timing على master tl، أو iframe seek bridge

---

## ١٤. خطأ شائع: `Your credit balance is too low`

كل شي AI (موشن، هدلاين، شات، Vision verify للبي رول) يعتمد على رصيد Anthropic. لو الرصيد ٠:
- توليد HTML للموشن يفشل
- Pexels يجيب فيديوهات لكن Vision يرفض كلها → broll empty
- شات AI يطلع "حصل خطأ"

**الحل الوحيد:** عبّي رصيد من [console.anthropic.com](https://console.anthropic.com/settings/plans).

---

## ١٥. للمهام المستقبلية

**عند إضافة overlay نوع جديد:**
1. ضيف React component في `editor/[id]/components/Live<X>Overlay.jsx` يقرأ من `project.<X>` ويستخدم cqh/cqw
2. ضيفه في `<VideoPlayer>` JSX  
3. ضيف نفس المنطق في `master.html` generator (`render-hyperframes/route.js`) كـ HTML clip + GSAP tween إذا فيه animation
4. اختبر إن الـ render = preview بصرياً

**عند تعديل قاعدة timing:**
- عدّل `src/lib/overlay-timing.js` فقط
- الجانبين (preview + render) يستخدمونه تلقائياً

**عند إضافة API endpoint جديد:**
- استخدم `request.url` لاستخراج الـ host (مو `localhost:3005` ثابت)
- استخدم `claudeChat` من `src/lib/claude.js` (مش fetch مباشر)

---

## ١٦. Render Performance

- ~ ٢٠-٣٠ ثانية لفيديو دقيقة واحدة
- ٤ workers Chromium parallel
- screenshot mode (بسبب الـ iframes)
- المخرج h264 + AAC 48kHz stereo

---

**آخر تحديث:** مايو ٢٠٢٦ بعد إكمال Phase 3 (إزالة Remotion كاملاً + iframe seek bridge).
