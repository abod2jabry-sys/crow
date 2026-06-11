# ملخص الشات — 26-27 أبريل 2026

## 1. تحسينات الأداء (Parallelization)

### المشكلة
- `generateMotionCode` كان يشتغل sequential — كل proposal يستنى السابق
- 10 proposals × 15-20s لكل = 150-200 ثانية إجمالي

### الحل
**`src/app/api/process/ai-helpers.js`**
- تحويل for loop إلى `Promise.all(motionProposals.map(processProposal))`
- كل proposal يشتغل بالتوازي → وقت إجمالي ~20-30s

**`src/app/api/process/route.js`**
- `analyzeVideo`: parallelized 4 ffprobe calls بـ `Promise.all`
- `extractAudio`: parallelized channel volume probes بـ `Promise.all`

---

## 2. إصلاح ElevenLabs Hallucination (كلمة "la")

### المشكلة
- ElevenLabs تسمع أصوات التنفس وتكتبها "la" / "La" بين الكلمات العربية

### الحل (مستويين)

**المستوى 1 — بعد التفريغ مباشرة** (`route.js` — بعد parsing ElevenLabs):
```js
const ELEVENLABS_FILLERS = new Set(["la","la,","la.","laa","lah","the","a","an","mm","hmm","uh","um","oh","ah","eh"]);
const KEEP_LATIN = new Set(["b-roll","broll","motion","ai","api","ui","ux","seo","ok","okay","yes","no"]);
// تُحذف الكلمة فقط إذا كانت مجاورة لكلمة عربية
words = rawWords.filter((w, i) => {
  const lower = w.content.toLowerCase().replace(/[.,،؟?!]/g, "");
  if (!ELEVENLABS_FILLERS.has(lower)) return true;
  if (KEEP_LATIN.has(lower)) return true;
  const prevAr = i === 0 || isArabicWord(rawWords[i-1]?.content);
  const nextAr = i === rawWords.length-1 || isArabicWord(rawWords[i+1]?.content);
  if (prevAr || nextAr) return false;
  return true;
});
```

**المستوى 2 — في buildCaptionsStep** (`route.js`):
```js
const CAPTION_STRIP_WORDS = new Set(["la","laa","lah","the","mm","hmm","uh","um"]);
if (shouldStripWord(w.content)) { continue; } // يشيلها من الكابشن بدون ما يقص الفيديو
```

> ⚠️ الفيكس يشيل الكلمات من النص فقط — لا يؤثر على توقيت الفيديو

---

## 3. إصلاح فلتر نسبة Latin (B-roll كانت تُحذف غلط)

### المشكلة
- كلمة "B-roll" فيها 5 أحرف Latin / 18 إجمالي = 27.8% → فوق حد 25% → تُحذف كنص غير مفهوم

### الحل
قبل حساب النسبة، نشيل الكلمات المعروفة:
```js
const stripped = text
  .replace(/سوشال|ميديا|يوتيوب|انستقرام|.../g, "")
  .replace(/\b(b-?roll|motion|ai|api|seo|cms|ui|ux|saas|...)\b/gi, "");
// احسب النسبة على stripped وليس text الأصلي
```

---

## 4. إصلاح تعديل الكابشن من المحرر

### المشكلة الجذرية
- `captions.json` يحفظ `globalStart` (وقت بعد الحذف — وقت OUTPUT)
- `TranscriptSidebar` يرسل `wordStartTime` من speech_blocks (وقت أصلي قبل الحذف)
- الوقتان مختلفان → المطابقة تفشل → الكابشن لا تتحدث في الفيديو

### الحل
**`route.js` (buildCaptionsStep)**:
```js
words: words.map(w => ({
  text: w.content,
  globalStart: w.globalStart,
  globalEnd: w.globalEnd,
  originalStart: w.originalStart,  // ← أُضيف
  originalEnd: w.originalEnd,      // ← أُضيف
}))
```

**`edit-caption-word/route.js`**:
```js
const byOriginalTime = w.originalStart != null && Math.abs(w.originalStart - wordStartTime) < EPS;
const byText = w.originalStart == null && oldText != null && w.text === oldText; // fallback للمشاريع القديمة
if (byOriginalTime || byText) { w.text = newText; }
```

**للمشروع `0897415a` (backfill)**:
- سكريبت Python أضاف `originalStart` لـ 47 كلمة موجودة بدون إعادة رندر

---

## 5. فحص مشاريع

### مشروع `893478ee`
- **المشكلة**: عالق في step 1 (ElevenLabs لم تشتغل)
- **الحل**: شُغّلت steps 1-5 يدوياً عبر curl → اكتمل

### مشروع `0897415a`
- **Status**: ✅ Render اكتمل (949 فريم، 45.2MB)
- **مشاكل وُجدت**:
  - "la"/"La" في الكابشن (4 أماكن) — مشروع قديم قبل الفيكس
  - Motion "big_word" لسيغمنت 2 ضاع (فشل AI call أثناء parallel execution)
  - Split سيغمنت 6 بدون B-roll (`filename: null`) — Pexels ما لاقى مناسب

---

## 6. طريقة تعديل الكابشن من الواجهة

1. افتح المحرر ← **"التفريغ والقص"**
2. اختر **"فقرة تفاعلية"**
3. **نقر مزدوج** على أي كلمة = input تعديل مباشر
4. **نقر مرة** = تحديد للحذف
5. الحفظ يُحدّث `captions.json` و`speech_blocks.json` مباشرة
6. الفيديو عند التصدير يأخذ النص المعدّل

---

## الملفات المعدّلة

| الملف | التغيير |
|---|---|
| `src/app/api/process/route.js` | Parallelization + ElevenLabs filter + Latin ratio fix + originalStart في captions |
| `src/app/api/process/ai-helpers.js` | Promise.all للـ proposals |
| `src/app/api/project/edit-caption-word/route.js` | Match بـ originalStart بدل globalStart |
| `src/app/editor/[id]/components/TranscriptSidebar.jsx` | hint "التعديل يُحدّث الكابشن في الفيديو" |
| `projects/0897415a/captions.json` | backfill originalStart لـ 47 كلمة |
