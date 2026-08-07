# Hook 6 (تتبّع وجه + كابشن مضيء + هايلايت) — خطة التنفيذ

> **For agentic workers:** REQUIRED SUB-SKILL: استخدم superpowers:subagent-driven-development أو superpowers:executing-plans لتنفيذ الخطة مهمة-بمهمة. الخطوات بصيغة checkbox (`- [ ]`).

**Goal:** إضافة «هوك نمط ٦» = لقطة المتحدث متتبَّعة الوجه (zoom+pan) خلال نافذة الهوك + كابشن سطرين مضيء بكلام المتحدث + مستطيل هايلايت رمادي شفاف يُرسم يمين→يسار خلف الكلمة المميزة.

**Architecture (قرار رئيسي — يقلّل الخطر):** نتبع **نمط هوك ٥ حرفياً**: نُنتج لقطة الوجه المتتبَّعة **مسبقاً** كملف `hook6.mp4` (سكربت بايثون face_track) ونعرضها فوق الفيديو خلال نافذة الهوك فقط. **لا نلمس تحويلات `#cut`** (زوم/هاندوف/سبلت) إطلاقاً → نتجنّب كل تعارضات GSAP transform ونضمن معاينة==رندر (ملف واحد للطرفين). الكابشن سطرين يعيد استخدام قيم ستايل «حوار» + توهّج، والكلمة المميزة من `hook-emphasis` الموجود.

**Tech Stack:** Next.js 16 · React 19 · MediaPipe FaceDetector (python, موجود) · OpenCV · ffmpeg-static · GSAP · HyperFrames CLI · accum-hook.js (buildHookLines/mergeFirstSentence).

**التحقق (بدل TDD — المشروع بلا إطار اختبارات):** كل مهمة تُتحقّق بـ `npx eslint <ملف>` + (للأجزاء البصرية) إعادة الرندر واستخراج فريمات ومقارنة المعاينة==الرندر، حسب قاعدة المشروع «اشتغل ومُتحقَّق».

---

## بنية الملفات

| ملف | مسؤولية | جديد/تعديل |
|-----|---------|-----------|
| `scripts/face_track_hook.py` | كشف الوجه per-frame + One-Euro + قص warpAffine → ينتج لقطة متتبَّعة | **جديد** (إنتاجي من النموذج المُثبَت) |
| `src/app/api/project/generate-hook-track/route.js` | endpoint: يأخذ نافذة cut.mp4 → يشغّل السكربت → `hook6.mp4` + يحدّث `meta.hook6` | **جديد** (mirror generate-hook-cutout) |
| `src/app/editor/[id]/components/LiveHook6Overlay.jsx` | المعاينة: عرض hook6.mp4 + كابشن سطرين مضيء + هايلايت | **جديد** (mirror LiveHook5Overlay) |
| `src/lib/hook6-caption.js` | منطق مشترك: بناء السطرين + توقيت الظهور + نطاق الهايلايت (معاينة==رندر) | **جديد** |
| `src/app/editor/[id]/components/HookSidebar.jsx` | إضافة اللوك ٦ + تشغيل البناء/الإمفاسس عند الاختيار + مرجع بصري | تعديل |
| `src/app/editor/[id]/components/VideoPlayer.jsx` | تركيب LiveHook6Overlay حسب hookStyle===6 | تعديل |
| `src/app/api/project/render-hyperframes/route.js` | فرع رندر hookStyle===6 (mirror فرع ٥) + استثناء الهدلاين | تعديل |

---

## Task 1: سكربت التتبّع الإنتاجي

**Files:**
- Create: `scripts/face_track_hook.py`
- مرجع: `/tmp/hookproto/scripts/face_track_fast.py` (النموذج المُثبَت) و `scripts/blaze_face_short_range.tflite` (الموديل، موجود)

- [ ] **Step 1: انسخ السكربت الإنتاجي**

أنشئ `scripts/face_track_hook.py` بنفس منطق `face_track_fast.py` المُثبَت (MediaPipe FaceDetector + اختيار زمني يرفض الكشوف الوهمية بعتبة ثقة 0.55 + مرساة الأنف + One-Euro ثنائي الاتجاه + warpAffine بدقّة جزء-البكسل). الواجهة:

```
python3 face_track_hook.py <in.mp4> <out.mp4> <audio_src|none> <ffmpeg_bin> [zoom=1.18] [mincut=1.3] [beta=0.9] [targetY=0.46] [outfps=30] [detect_w=480]
```

- إذا `audio_src == "none"` → أخرج فيديو صامت (الصوت يجي من cut الرئيسي بالمعاينة/الرندر).
- اطبع JSON على stdout: `{"ok":true,"frames":N,"detected":N,"detect_rate":R,"W":W,"H":H,"outfps":F}`.
- المسار المطلق للموديل: `os.path.join(os.path.dirname(__file__), "blaze_face_short_range.tflite")`.

- [ ] **Step 2: تأكّد من الموديل**

Run: `ls -la scripts/blaze_face_short_range.tflite`
Expected: الملف موجود (~230KB). إن غاب: `curl -sSL -o scripts/blaze_face_short_range.tflite "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite"`

- [ ] **Step 3: تحقّق فعلي على لقطة مشروع**

Run:
```bash
cd "$(pwd)"
python3 scripts/face_track_hook.py projects/d9c6f78a/cut.mp4 /tmp/h6test.mp4 none node_modules/ffmpeg-static/ffmpeg 1.18 1.3 0.9 0.46 30 480 2>/dev/null
node_modules/ffmpeg-static/ffmpeg -y -ss 1 -i /tmp/h6test.mp4 -frames:v 1 /tmp/h6test.png -loglevel error
```
Expected: JSON بـ `"ok":true` و `detect_rate` ≥ 0.9؛ والفريم يُظهر الوجه مسنتر مع زوم خفيف.

- [ ] **Step 4: Commit**

```bash
git add scripts/face_track_hook.py scripts/blaze_face_short_range.tflite
git commit -m "feat(hook6): سكربت تتبّع الوجه الإنتاجي (MediaPipe + One-Euro + warpAffine)"
```

---

## Task 2: Endpoint بناء لقطة الهوك المتتبَّعة

**Files:**
- Create: `src/app/api/project/generate-hook-track/route.js`
- مرجع نمط: `src/app/api/project/generate-hook-cutout/route.js` (نفس الهيكل: spawn python، مصدر cut.mp4، تحديث meta)

- [ ] **Step 1: اكتب الـ endpoint**

mirror لـ generate-hook-cutout لكن أبسط (بلا broll). المنطق:
1. `projectId` من body؛ تحقّق المجلد.
2. مصدر الفيديو = `cut.mp4` إن وُجد، وإلا `hook_source.mp4`/concat (نفس منطق generate-hook-cutout الأسطر 46-70)، وإلا input.
3. حدّد نافذة الهوك: `durationSec = num(body.durationSec, buildHookLines(mergeFirstSentence(captions)).end || 3.5)` — اقرأ captions.json لحساب نهاية أول جملة. قصّ أول `durationSec` ثانية من المصدر إلى `hook6_src.mp4` (ffmpeg، يُعاد استخدامه طالما أحدث من المصدر).
4. شغّل: `spawn(PY, ["scripts/face_track_hook.py", hook6Src, hook6Out, "none", FFMPEG, "1.18","1.3","0.9","0.46","30","480"])`، اجمع stdout، parse JSON.
5. `hook6Out = join(projectDir, "hook6.mp4")`.
6. حدّث meta.json: `meta.hook6 = { video: "hook6.mp4", durationSec, fps: 30, builtAt: Date.now() }`.
7. رجّع `{ success:true, video:"hook6.mp4", durationSec, frames, detect_rate }`.

ثوابت أعلى الملف (مثل generate-hook-cutout):
```js
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const PY = process.env.HOOK_PY || "python3";
const FFMPEG = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");
```

استخدم `buildHookLines`/`mergeFirstSentence` من `@/lib/accum-hook` لحساب نهاية الجملة. رسائل المستخدم ودّية (قاعدة `feedback_saas_friendly_errors`)، التفاصيل بالـ console فقط.

- [ ] **Step 2: lint**

Run: `npx eslint src/app/api/project/generate-hook-track/route.js`
Expected: بلا أخطاء.

- [ ] **Step 3: تحقّق فعلي (السيرفر شغّال على 3005)**

Run:
```bash
curl -s -X POST http://localhost:3005/api/project/generate-hook-track -H "Content-Type: application/json" -d '{"projectId":"d9c6f78a"}'
ls -la projects/d9c6f78a/hook6.mp4
```
Expected: JSON `success:true`؛ وملف `hook6.mp4` أُنشئ؛ و`meta.hook6` مكتوب.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/project/generate-hook-track/route.js
git commit -m "feat(hook6): endpoint بناء لقطة الوجه المتتبَّعة مسبقاً (hook6.mp4)"
```

---

## Task 3: منطق الكابشن المشترك (معاينة==رندر)

**Files:**
- Create: `src/lib/hook6-caption.js`

- [ ] **Step 1: اكتب الوحدة المشتركة**

تبني سطري الكابشن من أول جملة + توقيت ظهور كل سطر + نطاق الكلمة المميزة. تعيد بنية يستهلكها الطرفان حرفياً:

```js
import { buildHookLines, mergeFirstSentence } from "@/lib/accum-hook";

// قيم الستايل (cqh = نفس وحدات الموقع، معاينة==رندر). مطابقة لستايل «حوار» + توهّج.
export const HOOK6 = {
  FONT_CQH: 4.583, WEIGHT: 900,
  SLOT0_BOTTOM_CQH: 28.125, SLOT1_BOTTOM_CQH: 21.875,
  ENTER_DUR: 1.0, ENTER_FROM_X_CQW: 22, ENTER_FROM_Y_CQH: 4.5,
  GLOW: "0 0 0.47cqh rgba(255,255,255,.95),0 0 1.25cqh rgba(255,255,255,.65),0 0 2.6cqh rgba(255,232,170,.5),0 0.31cqh 0.31cqh rgba(0,0,0,.55)",
  HL_COLOR: "rgba(130,130,130,.42)", HL_DRAW_DUR: 0.45, HL_DELAY: 0.4,
};

// يرجع: { lines:[{ words:[{content,outStart,outEnd,emph}], start }], end } لأول سطرين فقط.
export function buildHook6(captions) {
  const h = buildHookLines(mergeFirstSentence(captions));
  if (!h) return null;
  const lines = h.lines.slice(0, 2).map((l) => ({
    words: l.words, start: l.words[0]?.outStart ?? h.start,
  }));
  return { lines, end: h.end };
}
```

- [ ] **Step 2: lint**

Run: `npx eslint src/lib/hook6-caption.js`
Expected: بلا أخطاء.

- [ ] **Step 3: Commit**

```bash
git add src/lib/hook6-caption.js
git commit -m "feat(hook6): منطق الكابشن سطرين المشترك (معاينة==رندر)"
```

---

## Task 4: مكوّن المعاينة LiveHook6Overlay

**Files:**
- Create: `src/app/editor/[id]/components/LiveHook6Overlay.jsx`
- مرجع: `LiveHook5Overlay.jsx` (نمط عرض فيديو مبنيّ مسبقاً + مزامنة currentTime)

- [ ] **Step 1: اكتب المكوّن**

mirror LiveHook5Overlay لكن: (أ) فيديو `hook6.mp4` بدل hook5، (ب) كابشن سطرين مضيء (من buildHook6) بدل كلمة-بكلمة، (ج) هايلايت رمادي خلف الكلمة المميزة يُرسم يمين→يسار حسب currentTime.

```jsx
"use client";
import { useEffect, useMemo, useRef } from "react";
import { buildHook6, HOOK6 } from "@/lib/hook6-caption";

export default function LiveHook6Overlay({ project, projectId, currentTime, isPlaying, fontFamily }) {
  const captions = project?.captions || [];
  const h6 = project?.hook6 || null;
  const hook = useMemo(() => buildHook6(captions), [captions]);
  const vref = useRef(null);
  const dur = Number(h6?.durationSec) || hook?.end || 0;
  const inWindow = !!h6 && !!hook && currentTime >= 0 && currentTime < dur;

  useEffect(() => {
    const v = vref.current;
    if (!v || !inWindow) return;
    if (Math.abs(v.currentTime - currentTime) > 0.12) { try { v.currentTime = currentTime; } catch {} }
    if (isPlaying && v.paused) v.play().catch(() => {});
    if (!isPlaying && !v.paused) v.pause();
  }, [currentTime, isPlaying, inWindow]);

  if (!inWindow) return null;
  const src = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(h6.video)}&v=${h6.builtAt || 0}`;
  const ff = fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif";

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 6, pointerEvents: "none", overflow: "hidden", containerType: "size" }}>
      <video ref={vref} src={src} muted playsInline preload="auto"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
      {hook.lines.map((line, li) => {
        const bottom = li === 0 ? HOOK6.SLOT0_BOTTOM_CQH : HOOK6.SLOT1_BOTTOM_CQH;
        const p = Math.max(0, Math.min(1, (currentTime - line.start) / HOOK6.ENTER_DUR));
        const e = 1 - Math.pow(1 - p, 3); // power3.out
        const fromX = li === 0 ? HOOK6.ENTER_FROM_X_CQW : 0;
        const fromY = li === 1 ? HOOK6.ENTER_FROM_Y_CQH : 0;
        const tx = fromX * (1 - e), ty = fromY * (1 - e);
        if (currentTime < line.start - 0.01) return null;
        return (
          <div key={li} style={{ position: "absolute", left: "6%", width: "88%", bottom: `${bottom}cqh`,
            textAlign: "center", direction: "rtl", fontFamily: ff, fontWeight: HOOK6.WEIGHT,
            fontSize: `${HOOK6.FONT_CQH}cqh`, lineHeight: 1.0, color: "#fff", textShadow: HOOK6.GLOW,
            opacity: e, transform: `translate(${tx}cqw, ${ty}cqh)` }}>
            {line.words.map((w, wi) => {
              if (!w.emph) return <span key={wi}>{w.content} </span>;
              const hb = Math.max(0, Math.min(1, (currentTime - (w.outStart + HOOK6.HL_DELAY)) / HOOK6.HL_DRAW_DUR));
              return (
                <span key={wi} style={{ position: "relative", display: "inline-block" }}>
                  <span style={{ position: "absolute", top: "-0.3cqh", bottom: "-0.5cqh", left: "-0.8cqw", right: "-0.8cqw",
                    background: HOOK6.HL_COLOR, borderRadius: "0.7cqh", transformOrigin: "right center",
                    transform: `scaleX(${hb})`, zIndex: 0 }} />
                  <span style={{ position: "relative", zIndex: 1 }}>{w.content}</span>
                  {" "}
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
```
> ملاحظة: احذف كلمة `why` المتسرّبة في سطر الـ video (خطأ مطبعي متعمّد للكشف). السطر الصحيح: `style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />`

- [ ] **Step 2: lint**

Run: `npx eslint "src/app/editor/[id]/components/LiveHook6Overlay.jsx"`
Expected: بلا أخطاء.

- [ ] **Step 3: Commit**

```bash
git add "src/app/editor/[id]/components/LiveHook6Overlay.jsx"
git commit -m "feat(hook6): مكوّن معاينة (فيديو متتبَّع + كابشن مضيء + هايلايت)"
```

---

## Task 5: تركيب المكوّن في VideoPlayer

**Files:**
- Modify: `src/app/editor/[id]/components/VideoPlayer.jsx` (استيراد ~8-16؛ تفريع ~436-444؛ useEffect كشف ~111)

- [ ] **Step 1: استيراد + تفريع العرض**

أضف الاستيراد بجانب LiveHook5Overlay:
```js
import LiveHook6Overlay from "./LiveHook6Overlay";
```
وبعد بلوك `hookStyle === 5` (بعد ~السطر 444) أضف نفس الشرط لـ 6:
```jsx
{!showOriginal && !inCompareMode && !previewVideoUrl && hookStyle === 6 && !noHook && (
  <LiveHook6Overlay project={project} projectId={projectId} currentTime={currentTime}
    isPlaying={isPlaying} fontFamily={fontFamily} />
)}
```

- [ ] **Step 2: استدعاء البناء التلقائي عند فتح هوك ٦**

بعد useEffect كشف السبلت (~السطر 111) أضف useEffect يبني hook6.mp4 إن غاب:
```js
const hook6Tried = useRef(false);
useEffect(() => {
  if (hook6Tried.current || hookStyle !== 6 || project?.hook6 || !projectId) return;
  hook6Tried.current = true;
  fetch("/api/project/generate-hook-track", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) })
    .then((r) => r.json())
    .then((d) => { if (d?.success && setProject) setProject((p) => ({ ...p, hook6: { video: d.video, durationSec: d.durationSec, builtAt: Date.now() } })); })
    .catch(() => {});
}, [hookStyle, project?.hook6, projectId, setProject]);
```
> تحقّق أن `hookStyle`, `projectId`, `setProject` متاحة في نطاق المكوّن (موجودة بالفعل لاستخدام السبلت).

- [ ] **Step 3: lint + تحقّق معاينة فعلي (preview tools)**

Run: `npx eslint "src/app/editor/[id]/components/VideoPlayer.jsx"`
ثم عبر preview_* على `http://localhost:3005/editor/d9c6f78a`: اختر هوك ٦، شغّل، التقط snapshot/screenshot للحظة الهوك. Expected: لقطة المتحدث متتبَّعة + سطرين مضيئين + هايلايت رمادي يُرسم.

- [ ] **Step 4: Commit**

```bash
git add "src/app/editor/[id]/components/VideoPlayer.jsx"
git commit -m "feat(hook6): تركيب أوفرلي الهوك ٦ + بناء تلقائي للقطة المتتبَّعة"
```

---

## Task 6: فرع الرندر (render-hyperframes)

**Files:**
- Modify: `src/app/api/project/render-hyperframes/route.js` (فرع جديد بعد ~السطر 406؛ استثناء الهدلاين ~السطر 410؛ تمرير hook6 لـ buildMasterHtml ~98/752)

- [ ] **Step 1: تمرير hook6 إلى buildMasterHtml**

تأكّد أن `hook6` (من meta) متاح في buildMasterHtml مثل `hook5` (نفس مكان التمرير ~السطر 98 توقيع الدالة، و~752 الاستدعاء). أضف `hook6 = null` للتوقيع و`hook6: meta.hook6` للاستدعاء.

- [ ] **Step 2: اكتب فرع hookStyle===6 (mirror فرع ٥ الأسطر 383-406)**

بعد بلوك hookStyle===5 (السطر 406)، باستخدام `buildHook6` من `@/lib/hook6-caption`:
```js
if (!noHook && hookStyle === 6 && hook6 && hook6.video) {
  const dur6 = Number(hook6.durationSec) || 0;
  if (dur6 > 0) {
    captionBlocks.push(`<video id="hook6-vid" data-start="0" data-duration="${dur6.toFixed(3)}" data-track-index="3" muted playsinline src="${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(hook6.video)}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:7;pointer-events:none;"></video>`);
    const h6 = buildHook6(captions);
    if (h6) {
      h6.lines.forEach((line, li) => {
        const bottom = li === 0 ? HOOK6.SLOT0_BOTTOM_CQH : HOOK6.SLOT1_BOTTOM_CQH;
        const fromX = li === 0 ? HOOK6.ENTER_FROM_X_CQW : 0;
        const fromY = li === 1 ? HOOK6.ENTER_FROM_Y_CQH : 0;
        const id = `h6l-${li}`;
        // بناء innerHTML للسطر مع span الهايلايت للكلمة المميزة
        const inner = line.words.map((w, wi) => {
          if (!w.emph) return `<span>${escapeHtml(w.content)} </span>`;
          return `<span style="position:relative;display:inline-block;"><span id="${id}-hl${wi}" style="position:absolute;top:-0.3cqh;bottom:-0.5cqh;left:-0.8cqw;right:-0.8cqw;background:${HOOK6.HL_COLOR};border-radius:0.7cqh;transform-origin:right center;transform:scaleX(0);z-index:0;"></span><span style="position:relative;z-index:1;">${escapeHtml(w.content)}</span> </span>`;
        }).join("");
        const fpx = ((HOOK6.FONT_CQH / 100) * H).toFixed(1);
        captionBlocks.push(`<div id="${id}" class="clip" data-start="${line.start.toFixed(3)}" data-duration="${(dur6 - line.start + 0.3).toFixed(3)}" data-track-index="4" style="position:absolute;left:6%;width:88%;bottom:${(bottom/100*H).toFixed(1)}px;text-align:center;direction:rtl;font-family:${fontFamily};font-weight:${HOOK6.WEIGHT};font-size:${fpx}px;line-height:1.0;color:#fff;text-shadow:${HOOK6.GLOW.replace(/cqh/g,'px').replace(/([\d.]+)px/g, (m,n)=>((+n/100*H).toFixed(1)+'px'))};z-index:26;">${inner}</div>`);
        captionAnims.push(`tl.fromTo("#${id}", { xPercent:${fromX?-100:0}, y:${(fromY/100*H).toFixed(1)}, opacity:0 }, { xPercent:0, y:0, opacity:1, duration:${HOOK6.ENTER_DUR}, ease:"power3.out", immediateRender:false }, ${line.start.toFixed(3)});`);
        line.words.forEach((w, wi) => {
          if (!w.emph) return;
          captionAnims.push(`tl.fromTo("#${id}-hl${wi}", { scaleX:0 }, { scaleX:1, duration:${HOOK6.HL_DRAW_DUR}, ease:"power2.out", immediateRender:false }, ${(w.outStart + HOOK6.HL_DELAY).toFixed(3)});`);
        });
      });
    }
  }
}
```
> **تنبيه وحدات:** المعاينة بـ cqh على جذر container-type:size؛ الرندر هنا يحوّل cqh→px على H (مثل فرع ٥ الذي يستخدم `(x/100)*H`). تأكّد التطابق البصري بالفريمات (Step 4). إن لزم، استخرج تحويل cqh→px في دالة صغيرة لتفادي السلسلة الهشّة في `text-shadow`.

- [ ] **Step 3: استثناء الهدلاين للوك ٦**

عدّل شرط السطر 410:
```js
if (captionStyle === "dialogue" || hookStyle === 3 || hookStyle === 4 || hookStyle === 5 || hookStyle === 6 || noHook) {
  headlines = [];
}
```
وأضف import أعلى الملف: `import { buildHook6, HOOK6 } from "@/lib/hook6-caption";` (إن لم يكن مستورداً، وبجانب buildHookLines).

- [ ] **Step 4: lint + تحقّق رندر فعلي + مقارنة معاينة==رندر**

Run:
```bash
npx eslint src/app/api/project/render-hyperframes/route.js
curl -s -X POST http://localhost:3005/api/process -H "Content-Type: application/json" -d '{"projectId":"d9c6f78a","step":7}' | tail -1
node_modules/ffmpeg-static/ffmpeg -y -ss 1 -i projects/d9c6f78a/final_output.mp4 -frames:v 1 /tmp/h6render.png -loglevel error
```
Expected: الرندر ينجح؛ والفريم يطابق المعاينة (وجه متتبَّع + سطرين مضيئين + هايلايت رمادي بنفس المواضع). قارن `/tmp/h6render.png` بلقطة معاينة Task 5.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/project/render-hyperframes/route.js
git commit -m "feat(hook6): فرع الرندر (لقطة متتبَّعة + كابشن مضيء + هايلايت) — معاينة==رندر"
```

---

## Task 7: واجهة HookSidebar (اللوك ٦ + التشغيل + المرجع البصري)

**Files:**
- Modify: `src/app/editor/[id]/components/HookSidebar.jsx` (HOOK_LOOKS ~8-39؛ معالج الاختيار ~260-268؛ LookPreview ~42)

- [ ] **Step 1: أضف اللوك ٦ إلى HOOK_LOOKS**

بعد عنصر id:5 (السطر 38):
```js
{
  id: 6,
  name: "تتبّع وجه + كابشن مضيء",
  desc: "لقطة المتحدث تُكبّر وتلاحق وجهه (مسنتر) خلال الهوك، وجملته الأولى تظهر سطرين مضيئين، وهايلايت رمادي شفاف يُرسم يمين←يسار خلف الكلمة المميزة.",
  hasHeadline: false,
},
```

- [ ] **Step 2: شغّل البناء + الإمفاسس عند اختيار اللوك ٦**

في معالج اختيار اللوك (حيث `id === 4` يستدعي hook-emphasis، ~السطر 260)، أضف فرع `id === 6`:
```js
if (id === 6) {
  // كلمات مميزة (مثل لوك 4)
  const already = (project?.captions?.[0]?.words || []).some((w) => w.emph);
  if (!already) {
    fetch("/api/project/hook-emphasis", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) })
      .then((r) => r.json()).then(() => refreshProject && refreshProject()).catch(() => {});
  }
  // بناء لقطة الوجه المتتبَّعة (إن غابت) — VideoPlayer يبنيها أيضاً، لكن نبدأها مبكراً هنا
  if (!project?.hook6) {
    fetch("/api/project/generate-hook-track", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) })
      .then((r) => r.json()).then(() => refreshProject && refreshProject()).catch(() => {});
  }
}
```
> تحقّق من أسماء `project`, `projectId`, `refreshProject` في نطاق المعالج (نفس المستخدمة في فرع id===4).

- [ ] **Step 3: مرجع بصري مصغّر للوك ٦**

في `LookPreview` أضف فرع `if (id === 6)` يرسم تخطيطاً بسيطاً: مستطيل وجه مكبّر بإطار + سطرين نص أسفل + شريط رمادي تحت كلمة. (محاكاة بسيطة بنفس أسلوب اللوكات الأخرى.)

- [ ] **Step 4: lint + تحقّق UI**

Run: `npx eslint "src/app/editor/[id]/components/HookSidebar.jsx"`
ثم preview على تبويب الهوك: تأكّد ظهور خيار «تتبّع وجه + كابشن مضيء» واختياره يحفظ hookStyle=6 ويشغّل البناء.

- [ ] **Step 5: Commit**

```bash
git add "src/app/editor/[id]/components/HookSidebar.jsx"
git commit -m "feat(hook6): خيار اللوك بالواجهة + تشغيل البناء/الإمفاسس + مرجع بصري"
```

---

## Task 8: تحقّق نهائي شامل (معاينة==رندر + قص آمن)

**Files:** لا تعديل — تحقّق فقط.

- [ ] **Step 1: دورة كاملة على مشروع نظيف**

على مشروع متحدّث (مثلاً d9c6f78a): افتح المحرّر → اختر هوك ٦ → انتظر بناء hook6.mp4 → عايِن → صدّر (step 7).

- [ ] **Step 2: مقارنة فريمات المعاينة بالرندر**

التقط لقطة معاينة عند t≈1.5 و t≈3.0 (preview_screenshot)، واستخرج نفس اللحظات من `final_output.mp4`. Expected: تطابق موضع/حجم الوجه، مواضع السطرين، توقيت ورسم الهايلايت يمين→يسار.

- [ ] **Step 3: عدم كسر اللوكات الأخرى**

بدّل بين هوك ١/٤/٥/٦ وتأكّد كل واحد يشتغل كما كان (لا تعارض). تأكّد أن الفيديوهات بلا هوك ٦ ما تتأثر.

- [ ] **Step 4: تحديث الذاكرة الدائمة**

أضف ملف ذاكرة `project_video_editor_hook6` يلخّص: نمط البناء المسبق (hook6.mp4 مثل هوك ٥)، الملفات، وقرار تجنّب تحويلات #cut. حدّث سطر في MEMORY.md.

- [ ] **Step 5: Commit نهائي**

```bash
git add -A
git commit -m "docs(hook6): تحقّق نهائي معاينة==رندر + ذاكرة الميزة"
```

---

## مخاطر ومعالجات

1. **تطابق وحدات cqh↔px بين المعاينة والرندر (الكابشن/الهايلايت):** الخطر الأعلى. المعالجة: تحويل cqh→px على H في الرندر بدالة واحدة، والتحقّق بمقارنة فريمات فعلية (Task 6 Step 4، Task 8 Step 2). إن انحرف: وحّد المصدر أكثر في `hook6-caption.js`.
2. **نافذة الهوك مقابل مدة hook6.mp4:** لو نهاية الجملة (buildHook6.end) > مدة اللقطة المبنيّة → الكابشن يمتد بعد اختفاء الفيديو. المعالجة: ابنِ اللقطة بمدة = max(end, durationSec) واقصص العرض على dur6.
3. **الأداء (كشف الوجه):** ~نصف زمن المقطع لمرة وحدة. المعالجة: cache في `meta.hook6` + إعادة الاستخدام طالما أحدث من cut.mp4 (Task 2).
4. **single-block:** لو الفيديو بلا سكتات، أول جملة قد تكون طويلة. buildHookLines/mergeFirstSentence تعالجها أصلاً (نفس لوك ٤/٥).
```
