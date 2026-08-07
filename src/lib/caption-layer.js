// بند ١: طبقة الكابشن الموحّدة — نفس نمط طبقة البي رول (broll-layer.js).
//
// القرار (المستخدم): نسخة المعاينة (LiveCaptionsOverlay) هي المصدر — الرندر
// يتبعها حرفياً. كل منطق الكابشن (التقسيم، النوافذ، الأحجام بالـ cqh، الحركة)
// يُبنى **هنا فقط** كـ HTML واحد:
//   - المعاينة: /api/project/caption-layer (GET) → buildCaptionPreviewHtml
//     يُعرض في iframe seek-driven داخل LiveCaptionsOverlay.
//   - الرندر: render-hyperframes يكتب caption-layer.html (sub-composition عبر
//     data-composition-src) → buildCaptionSubCompositionHtml.
// نفس الوحدات (cqh/cqw + container-type:size) في الجهتين ⇒ نفس الشكل تماماً.
//
// الأنماط المغطاة: creator · hook (لوك 1/2) · wordbyword · netflix · dialogue.
// الهوكات الخاصة (لوك ٣ شاشة سوداء، لوك ٤ متراكم، critical moment) لها
// أوفرلاياتها خارج هذه الطبقة (تُترك كما هي — قرار الخطة).
//
// الحركة: tweens GSAP على CSS variables (--ty/--tx/--o/--b/--s) حتى تبقى
// القيم بوحدات cqh/cqw حرفياً في الجهتين (GSAP لا يفهم cqh في transform مباشرة).

import { computeOverlayPlan } from "@/lib/overlay-timing";
import { buildDialogueLines } from "@/lib/dialogue-pairs";
import { buildHook6, HOOK6, glowString } from "@/lib/hook6-caption";
import { mergeFirstSentence, stretchEmph } from "@/lib/accum-hook";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const EMPH_REGEX = /^[\d٠-٩]+$|[!؟?]$/;
const isEmphasized = (w) => EMPH_REGEX.test((w || "").trim());

const SHADOW = "0 4px 24px rgba(0,0,0,0.85), 0 2px 8px rgba(0,0,0,0.6)";

// ───── إسقاط الكابشن (مطابق لـ projectCaption في المعاينة) ─────
// captions.json أصلاً بوقت الإخراج — نمرّرها كما هي.
export function projectCaption(cap) {
  if (cap.endTime == null || cap.startTime == null) return null;
  const words = (cap.words || []).map((w) => ({
    content: w.text || w.content,
    outStart: w.globalStart ?? w.startTime ?? cap.startTime,
    outEnd: w.globalEnd ?? w.endTime ?? cap.endTime,
    // نحفظ الوقت الأصلي (للتعديل عبر edit-caption-word الذي يطابق speech_blocks
    // بالوقت الأصلي) والوقت الإخراجي (للتحديث التفاؤلي المحلي). حقول خاملة تماماً
    // في الرندر — لا تُقرأ ولا تؤثر على الشكل/التوقيت (تحافظ على معاينة==رندر).
    origStart: w.originalStart ?? null,
    origEnd: w.originalEnd ?? null,
  }));
  return { text: cap.text, outStart: cap.startTime, outEnd: cap.endTime, words };
}

// ───── splitIntoSubLines — النسخة الموحّدة (منطق المعاينة حرفياً) ─────
// حد ٤ كلمات صارم + قواعد نهاية الجملة/الفاصلة/الوقفة + جسر الفجوات الصغيرة.
export function splitIntoSubLines(cap, maxWords = 4) {
  const words = cap.words || [];
  if (words.length === 0) return [cap];
  const isSentenceEnd = (t) => /[؟?!.؛]$/.test(t || "");
  const isSoftBreak = (t) => /[،,]$/.test(t || "");
  const out = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    out.push({
      text: buf.map((w) => w.content).join(" "),
      outStart: buf[0].outStart,
      outEnd: buf[buf.length - 1].outEnd,
      words: [...buf],
    });
    buf = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    buf.push(w);
    if (isSentenceEnd(w.content)) { flush(); continue; }
    if (isSoftBreak(w.content) && buf.length >= 2 && words.length - i - 1 >= 2) { flush(); continue; }
    if (next && next.outStart - w.outEnd >= 0.25 && buf.length >= 2) { flush(); continue; }
    if (buf.length >= maxWords) flush();
  }
  flush();
  // Bridge tiny gaps + cap final — نفس قيم المعاينة.
  const MAX_BRIDGE = 0.25, TAIL_PAD = 0.08;
  for (let j = 0; j < out.length - 1; j++) {
    const gap = out[j + 1].outStart - out[j].outEnd;
    if (gap > 0 && gap < MAX_BRIDGE) out[j].outEnd = out[j + 1].outStart;
    else if (gap > 0) out[j].outEnd = out[j].outEnd + TAIL_PAD;
  }
  if (out.length) {
    const last = out[out.length - 1];
    last.outEnd = Math.min(cap.outEnd ?? last.outEnd + TAIL_PAD, last.outEnd + TAIL_PAD);
  }
  return out;
}

// أوقات كلمات الهوك (لوك 1/2) — مصدر توقيت واحد لمرئيات الطبقة ولأصوات hit
// في master (الرندر) وفي مشغّل المعاينة.
// الهوك = أول جملة قصيرة فقط (كلمة-كلمة + صوت tick). للفيديو أحادي الكتلة يكون
// الكابشن سطراً واحداً طويلاً (مثلاً 128 كلمة) فيمتد الهوك على كل الفيديو، يطغى
// على ستايل الكابشن المختار، ويكرّر صوت الـ tick طوال الفيديو. نحدّه بأول الكلمات.
export const HOOK_MAX_WORDS = 14;

// عدد كلمات الهوك = حتى نهاية الجملة المنطوقة الأولى. ؟ و ! نهاية قاطعة دائماً؛
// "." و "؛" تُقبل بعد 3 كلمات على الأقل (تفادي الأرقام/الاختصارات مثل "10." في
// البداية التي تقطع الهوك مبكراً = 3 كلمات). وإلا HOOK_MAX_WORDS. مشترك بين
// المعاينة والرندر، فلا يُقطع قبل نهاية الجملة ولا يمتد على كل الفيديو.
export function hookWordCount(words) {
  if (!Array.isArray(words) || !words.length) return 0;
  const cap = Math.min(HOOK_MAX_WORDS, words.length);
  for (let i = 0; i < cap; i++) {
    const t = String(words[i]?.text ?? words[i]?.content ?? "").trim();
    if (/[؟?!]$/.test(t)) return i + 1;            // سؤال/تعجّب → نهاية جملة قاطعة
    if (i >= 4 && /[.؛]$/.test(t)) return i + 1;   // نقطة/فاصلة منقوطة بعد 5 كلمات (تفادي نقاط ASR الزائفة)
  }
  return cap;
}

export function computeHookHits({ captions, noHook, hookStyle, captionStyle }) {
  if (noHook || captionStyle === "dialogue") return [];
  if (hookStyle === 3 || hookStyle === 4 || hookStyle === 5 || hookStyle === 6) return []; // لها أصواتها الخاصة
  // الجملة الأولى الكاملة (عبر البلوكات) — لا أول بلوك فقط — فتُغطّى كل كلمات الهوك.
  const ms = mergeFirstSentence(captions);
  return (ms?.words || []).map((w) => w.globalStart ?? w.startTime).filter((t) => t != null);
}

// حدّ إدراكي أدنى بين تكّتين. الأذن لا تفصل طقّتين أقرب من ~120ms — تسمعهما
// طقّة واحدة مشوّهة، لا اثنتين. قياس فعلي على مشروع حقيقي: نمط «كونتنت كريتور»
// يعرض كلمات السطر كشلال بصري كل 0.075ث (٦٥٪ من التكّات متلاصقة) فيتحوّل الصوت
// إلى طنين؛ بينما «كلمة كلمة» بتوقيت النطق الحقيقي (وسيط 0.34ث) يبقى كما هو.
// فالنتيجة: تك لكل كلمة حيثما كانت مسموعة، وتكّة واحدة نظيفة لكل شلال سريع.
const TICK_MIN_GAP = 0.12;
function finalizeTicks(times) {
  const s = [...times].sort((a, b) => a - b);
  const out = [];
  for (const t of s) if (!out.length || t - out[out.length - 1] >= TICK_MIN_GAP) out.push(t);
  return out;
}

// ───── التوزيع المتغيّر (نمط dynamic) ─────
// موازنة الأسطر: قياس فعلي على مشروع حقيقي أظهر تفاوتاً من 0.34ث إلى 2.60ث.
// السطر القصير جداً لا يكفي لاكتمال حركة الدخول (0.9ث) فيختفي قبل أن يُقرأ،
// والطويل جداً يبقى معلّقاً بعد انتهاء كلامه. ندمج القصير مع تاليه ما دام
// المجموع ضمن حد الكلمات، فتتقارب الأطوال ويصير الإيقاع منتظماً.
const DYN_DESIGNS = 5;      // عدد أشكال التوزيع المتناوبة
const DYN_MIN_DUR = 0.85;   // أقصر نافذة مقبولة لسطر
const DYN_MAX_WORDS = 5;    // سقف الكلمات الاعتيادي (طلب المستخدم)
// سقف أعلى يُسمح به **فقط** عند ابتلاع سطر قصير جداً: البديل ترك سطر 0.26ث
// يومض بلا أن يُقرأ. تجاوز كلمة واحدة أهون من سطر غير مقروء.
const DYN_MAX_WORDS_MERGE = 6;
const DYN_TINY = 0.55;      // «قصير جداً» — يُدمج ولو تجاوز السقف الاعتيادي

function balanceDynLines(flat) {
  const out = [];
  for (const L of flat) {
    if (L.kind !== "dyn") { out.push(L); continue; }
    const prev = out[out.length - 1];
    const dur = L.outEnd - L.outStart;
    const pDur = prev && prev.kind === "dyn" ? prev.outEnd - prev.outStart : Infinity;
    const nWords = (prev?.sub?.words?.length || 0) + (L.sub?.words?.length || 0);
    // ندمج حين يكون أحد الطرفين أقصر من الحد، والمجموع ضمن سقف الكلمات،
    // وبلا فجوة صمت كبيرة بينهما (وإلا دمجنا جملتين متباعدتين).
    const tiny = pDur < DYN_TINY || dur < DYN_TINY;
    const cap = tiny ? DYN_MAX_WORDS_MERGE : DYN_MAX_WORDS;
    if (prev && prev.kind === "dyn" && nWords <= cap
        && (pDur < DYN_MIN_DUR || dur < DYN_MIN_DUR)
        && (L.outStart - prev.outEnd) < 0.5) {
      prev.sub = {
        ...prev.sub,
        words: [...(prev.sub.words || []), ...(L.sub.words || [])],
        text: `${prev.sub.text} ${L.sub.text}`.trim(),
        outStart: prev.sub.outStart,
        outEnd: L.sub.outEnd,
      };
      prev.outEnd = L.outEnd;
    } else {
      out.push({ ...L, sub: { ...L.sub, words: [...(L.sub.words || [])] } });
    }
  }
  return out;
}

// توهّج دافئ خلف النص (مستوحى من مرجع المستخدم) — يفصل الكابشن عن أي خلفية.
// حركة الدخول: كل كلمة تنزل من فوق، تتجاوز موضعها لتحت، ثم ترتد لفوق وتستقر.
// back.out(N): كلما كبر N زاد التجاوز (النطّة). 2.6 = ارتداد واضح بلا مبالغة.
// أحجام الخط (cqh). صُغّرت ~٣٠٪ بطلب المستخدم («كل الخطوط كبيرة»).
// bigSolo/bigPair = سطر البطل بكلمة/بكلمتين · solo/pair = بقية الأسطر.
// سطر البطل بكلمتين أصغر من المنفردة: كلمتان عربيتان طويلتان تفيضان عن 88cqw.
const DYN_FS = { bigSolo: 6.4, bigPair: 4.9, solo: 3.8, pair: 3.3 };

const DYN_EASE = "back.out(2.6)";
const DYN_WORD_DUR = 0.62;   // زمن نزول الكلمة الواحدة
const DYN_BUILD = 0.90;      // زمن اكتمال الجملة كاملة من بدايتها (طلب المستخدم)
const DYN_FADE = 0.30;       // تلاشي الشفافية+البلور (نفس WORD_FADE بالهوك المتراكم)

const DYN_GLOW = "0 0 2.2cqh rgba(255,150,60,0.55), 0 0 4.5cqh rgba(255,90,20,0.35), 0 0.35cqh 0.9cqh rgba(0,0,0,0.85)";

// كيف تتوزّع N كلمة (1..5) على أسطر، لكل تصميم. ثلاثة تصاميم تتناوب بالجُمَل
// فيتغيّر شكل العرض كل جملة بدل رتابة سطر واحد.
function dynRows(n, design) {
  // **يجب أن يُوزَّع كل كلمة**: جدول ثابت سابق كان يغطي 5 فقط بينما الدمج يسمح
  // بـ6 — فتُحذف الزائدة بصمت (كسر الشكل عند إضافة/تصحيح كلمة). التوليد
  // الخوارزمي يضمن مجموع الأسطر = عدد الكلمات لأي عدد.
  //
  // خمسة أشكال بصِيَغ مختلفة (طلب المستخدم: أشكال أكثر) — تتناوب على الجُمَل:
  //   0 هرم        صغير / بطل / صغير      1 افتتاحية    بطل / وسط / صغير
  //   2 قفلة       صغير / وسط / بطل       3 ثنائي       عريض / بطل
  //   4 قوسان      مفرد / عريض / مفرد
  const N = Math.max(1, n || 1);
  if (N === 1) return [1];
  if (N === 2) return [1, 1];
  const d = ((design % DYN_DESIGNS) + DYN_DESIGNS) % DYN_DESIGNS;
  const half = (k) => Math.ceil(k / 2);
  let rows;
  if (d === 0)      rows = [half(N - 1), 1, N - 1 - half(N - 1)];
  else if (d === 1) rows = [1, half(N - 1), N - 1 - half(N - 1)];
  else if (d === 2) rows = [half(N - 1), N - 1 - half(N - 1), 1];
  else if (d === 3) rows = [Math.ceil(N / 2), Math.floor(N / 2)];       // سطران فقط
  else              rows = N >= 4 ? [1, N - 2, 1] : [1, N - 1];          // قوسان
  return rows.filter((x) => x > 0);
}

// أي سطر يكون «البطل» (الخط الضخم) في كل تصميم.
function dynBigRow(rowCount, design) {
  const d = ((design % DYN_DESIGNS) + DYN_DESIGNS) % DYN_DESIGNS;
  if (rowCount <= 1) return 0;
  if (d === 0) return Math.min(1, rowCount - 1);   // الوسط
  if (d === 1) return 0;                            // الأول
  if (d === 2) return rowCount - 1;                 // الأخير
  if (d === 3) return rowCount - 1;                 // السطر السفلي (ثنائي)
  return Math.min(1, rowCount - 1);                 // الوسط العريض (قوسان)
}

// طرح نوافذ الموشن من نافذة سطر — المعاينة تخفي الكابشن داخل نافذة أي موشن
// (الكابشن يفسح للموشن)، فنطبّق نفس القاعدة على الرندر (المعاينة هي المصدر).
function subtractWindows(start, end, blocks) {
  let spans = [[start, end]];
  for (const b of blocks || []) {
    const next = [];
    for (const [s, e] of spans) {
      if (b.end <= s || b.start >= e) { next.push([s, e]); continue; }
      if (b.start > s) next.push([s, b.start]);
      if (b.end < e) next.push([b.end, e]);
    }
    spans = next;
  }
  return spans.filter(([s, e]) => e - s > 0.04);
}

// كل سطر يملك نافذته وحده — لا تداخل (الجملة تختفي تماماً قبل التالية).
function clampNoOverlap(lines) {
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].outEnd > lines[i + 1].outStart) {
      lines[i].outEnd = Math.max(lines[i].outStart + 0.1, lines[i + 1].outStart);
    }
  }
  return lines;
}

// ───── قلب الطبقة: clips + tweens لكل الأنماط ─────
export function buildCaptionParts({
  captions, motionCodes = [], segments = [], fps = 30,
  captionStyle = "creator", hookStyle = 1, noHook = false, fontFamily,
  captionTick = false,
  // إزاحة الكابشن عمودياً بالـcqh (+ لفوق، − لتحت). تُضاف لكل ارتفاعات الأسطر
  // في مكان واحد (lineWrap + الحوار) فلا تنحرف الأنماط عن بعضها.
  captionY = 0,
  // مُضاعِف حجم الكابشن (1 = الافتراضي). يُطبَّق كـtransform:scale على غلاف كل
  // سطر — فيكبر النص وخلفيته وتباعدُه معاً بلا لمس أي حجم خط في الأنماط الستة.
  captionScale = 1,
  // وضع الدمج (Composite Mode): "" = عادي، "difference" = طرح ألوان الخلفية.
  // غير متاح لنمطي «هايلايت» و«نتفليكس» — لهما خلفية صلبة، والدمج يقلبها لعكسها
  // فيضيع المقصود منهما.
  captionBlend = "",
  // ألوان نمط «هايلايت» فقط. الافتراضي كما هو: نص أسود على خلفية بيضاء.
  hlText = "#000000",
  hlBg = "#ffffff",
}) {
  const ff = fontFamily || "'IBM Plex Sans Arabic', Arial, sans-serif";
  const clips = [];
  const tweens = [];
  let n = 0;

  // ───── تك الكابشن (اختياري) ─────
  // أوقات صوت التك تُجمَع **هنا** داخل نفس الحلقة التي تبني المرئيات، لا في دالة
  // موازية — فالصوت مشتق حرفياً من لحظة ظهور الكلمة/السطر على الشاشة، ويستحيل
  // أن ينحرف عنها. المعاينة والرندر يستهلكان نفس المصفوفة ⇒ المعاينة==الرندر.
  //   • كلمة-كلمة (wordbyword) → تك عند ظهور كل كلمة (توقيت النطق الفعلي).
  //   • كونتنت كريتور        → تك عند ظهور كل كلمة (توقيت الـstagger المرئي).
  //   • حوار (dialogue)      → تك عند دخول كل سطر (جملة) — بطلب المستخدم.
  //   • نتفليكس              → غير مدعوم إطلاقاً (الخيار مخفي أصلاً بالواجهة).
  // كلمات الهوك (لوك ١/٢) مستثناة: لها صوت hit خاص من computeHookHits، فلا نكدّس صوتين.
  const wantTick = !!captionTick && captionStyle !== "netflix";
  const tickTimes = [];
  const addTick = (t, ws, we) => {
    if (!wantTick || t == null) return;
    if (t < ws - 0.001 || t >= we) return; // مخفي داخل نافذة موشن ⇒ لا صوت
    tickTimes.push(+t.toFixed(3));
  };

  // نوافذ الموشن — نفس مصدر المعاينة (computeOverlayPlan بدون فلترة).
  const motionWindows = computeOverlayPlan({ motionCodes, segments, fps })
    .motions.map((m) => ({ start: m.startSec, end: m.endSec }));

  const outCaptions = (captions || []).map(projectCaption).filter(Boolean);

  // الطبقة تملك إظهار/إخفاء كل سطر بنفسها عبر tl.set عند حدّي نافذته —
  // محرك HF يَسوي seek للتايم لاين فقط ولا يدير ظهور div clips داخل
  // sub-composition (بخلاف الميديا)، فبدون هذه الـ sets تتكدس الأسطر فوق
  // بعض في الرندر. opacity:0 افتراضياً + set(1) عند البداية + set(0) عند
  // النهاية = نافذة حادة مطابقة للمعاينة (سطر واحد ظاهر فقط).
  const gateClip = (id, start, end) => {
    tweens.push(`tl.set("#${id}", { opacity: 1 }, ${start.toFixed(3)});`);
    tweens.push(`tl.set("#${id}", { opacity: 0 }, ${end.toFixed(3)});`);
  };

  // غلاف سطر عام: flex سفلي وسط — نفس حاوية المعاينة حرفياً.
  const CY = Number(captionY) || 0;
  // ⚠️ لا يُطبَّق mix-blend-mode هنا: الطبقة تُعرض داخل iframe/sub-composition،
  // والدمج **لا يتجاوز سياق التكديس** فلا يصل الفيديو خلفها (بقي بلا أثر مرئي).
  // يُطبَّق على **المضيف** بدلاً من ذلك — نفس نمط طبقة الترنزشن (trans-layer-host):
  //   • الرندر  : على div الـcaption-layer-host
  //   • المعاينة: على عنصر الـiframe نفسه
  const BLEND = "";
  // مع الدمج تُلغى كل الظلال/التوهّج: الظل يُطرح هو أيضاً من الخلفية فيعطي
  // هالة موحلة حول الحروف بدل حدّ نظيف (طلب المستخدم: «بدون شدو»).
  const blendOn = !!captionBlend && captionStyle !== "highlight" && captionStyle !== "netflix";
  const SH = blendOn ? "none" : SHADOW;
  const GLOW = blendOn ? "none" : DYN_GLOW;
  const CS = Math.max(0.4, Math.min(2.5, Number(captionScale) || 1));
  const scaleWrap = (html) => CS === 1 ? html
    : `<div style="transform:scale(${CS});transform-origin:bottom center;display:inline-block;">${html}</div>`;
  const lineWrap = (id, start, dur, inner, { bottomCqh = 23.4, z = 7, ls = null, le = null } = {}) => {
    bottomCqh = Math.max(2, bottomCqh + CY);
    inner = scaleWrap(inner);
    gateClip(id, start, start + dur);
    // data-ls/data-le = المدى الزمني الأصلي للسطر (للتعديل عبر edit-caption-line).
    // خاملة تماماً في الرندر. تُوضع على غلاف السطر ليجدها hit-test المعاينة.
    const editAttr = (ls != null && isFinite(ls)) ? ` data-ls="${ls}" data-le="${(le != null && isFinite(le)) ? le : ls}"` : "";
    return `<div id="${id}" class="clip"${editAttr} data-start="${start.toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="3" style="position:absolute;inset:0;pointer-events:none;z-index:${z};opacity:0;display:flex;align-items:flex-end;justify-content:center;padding-left:6cqw;padding-right:6cqw;padding-bottom:${bottomCqh}cqh;${BLEND}">${inner}</div>`;
  };
  // مدى **وقت الإخراج** (global) لمجموعة كلمات — للتعديل بالجملة. نستخدم الإخراج
  // لا الأصلي لأنه متصل ومتسلسل دائماً داخل السطر (الأصلي يقفز عند القصات).
  const origRange = (words) => {
    const s = (words || []).map((w) => w.outStart).filter((v) => v != null);
    const e = (words || []).map((w) => w.outEnd).filter((v) => v != null);
    if (!s.length) return {};
    return { ls: Math.min(...s), le: e.length ? Math.max(...e) : Math.min(...s) };
  };

  // كابشن هوك ٦ (سطرين مضيء + هايلايت) — يُرسم قبل كل الأنماط فيشتغل مهما كان
  // captionStyle (بما فيها dialogue الذي يرجع مبكراً). المصدر موحّد = المعاينة==الرندر.
  const renderHook6 = () => {
    const h6 = buildHook6(captions);
    if (!h6) return null;
    const glow = glowString((v) => `${v}cqh`);
    // صفحات: سطران كحد أقصى معاً؛ الجملة الطويلة تتبدّل صفحات (يختفي السطران
    // ويظهر اللذان بعدهما) بدل ما يلتفّ السطر لسطر ثالث.
    (h6.pages || [{ lines: h6.lines, end: h6.end }]).forEach((pg, pi) => {
      pg.lines.forEach((line, li) => {
      const bottom = li === 0 ? HOOK6.SLOT0_BOTTOM_CQH : HOOK6.SLOT1_BOTTOM_CQH;
      const start = line.start;
      const end = pg.end ?? h6.end;
      if (start == null || end == null || end <= start) return;
      const fromTx = li === 0 ? HOOK6.ENTER_FROM_X_CQW : 0;
      const fromTy = li === 1 ? HOOK6.ENTER_FROM_Y_CQH : 0;
      const id = `cl-h6-${pi}-${li}`;
      const inner = line.words.map((w, wi) => {
        const t = esc(w.content);
        if (!w.emph) return `<span>${t} </span>`;
        return `<span style="position:relative;display:inline-block;"><span id="${id}-hl${wi}" style="position:absolute;top:-0.3cqh;bottom:-0.5cqh;left:-0.8cqw;right:-0.8cqw;background:${HOOK6.HL_COLOR};border-radius:0.7cqh;transform-origin:right center;transform:scaleX(var(--hl,0));z-index:0;"></span><span style="position:relative;z-index:1;">${t}</span> </span>`;
      }).join("");
      clips.push(`<div id="${id}" class="clip" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;width:88%;bottom:${bottom}cqh;text-align:center;direction:rtl;z-index:8;pointer-events:none;opacity:0;${BLEND}"><div id="${id}-t" style="font-size:${HOOK6.FONT_CQH}cqh;font-weight:${HOOK6.WEIGHT};line-height:1.0;font-family:${ff};color:#fff;text-shadow:${glow};opacity:var(--o,0);transform:translate(calc(var(--tx,${fromTx})*1cqw), calc(var(--ty,${fromTy})*1cqh));">${inner}</div></div>`);
      gateClip(id, start, end);
      tweens.push(`tl.fromTo("#${id}-t", { "--tx": ${fromTx}, "--ty": ${fromTy}, "--o": 0 }, { "--tx": 0, "--ty": 0, "--o": 1, duration: ${HOOK6.ENTER_DUR}, ease: "power3.out", immediateRender: false }, ${start.toFixed(3)});`);
      line.words.forEach((w, wi) => {
        if (!w.emph) return;
        tweens.push(`tl.fromTo("#${id}-hl${wi}", { "--hl": 0 }, { "--hl": 1, duration: ${HOOK6.HL_DRAW_DUR}, ease: "power2.out", immediateRender: false }, ${(w.outStart + HOOK6.HL_DELAY).toFixed(3)});`);
      });
      });
    });
    return h6.end;
  };
  const hook6End = (!noHook && hookStyle === 6) ? renderHook6() : null;

  // ===== Dialogue (جملتين-جملتين) =====
  if (captionStyle === "dialogue") {
    let dLines = buildDialogueLines(outCaptions, 0.4);
    // ف١٤: لوك ٣ (شاشة سوداء) ولوك ٤ (متراكم) ولوك ٥ (شخص معزول) لها أوفرلاي
    // هوك خاص يعرض الافتتاحية بنفسه — ما نعرض أسطر الـ dialogue داخل نافذة
    // الهوك (نفس قاعدة الفرع العادي تحت، سطر ٢٤٤). قبل هذا التصحيح كان
    // الاستثناء يقتصر على لوك ٣ فقط، فيطلع كابشن الحوار العادي فوق كابشن
    // الهوك المتراكم/المعزول في نفس اللحظة (مؤكَّد بصرياً بالمتصفح).
    if (!noHook && (hookStyle === 3 || hookStyle === 4 || hookStyle === 5)) {
      const hookEnd = outCaptions[0]?.outEnd ?? 0;
      dLines = dLines.filter((l) => l.lineStart >= hookEnd - 0.05);
    }
    // لوك ٦: كابشن الهوك المضيء رُسم مسبقاً (renderHook6) — لا نكرّر أول جملة كحوار.
    if (!noHook && hookStyle === 6 && hook6End != null) {
      dLines = dLines.filter((l) => l.lineStart >= hook6End - 0.05);
    }
    dLines.forEach((l) => {
      const bottomCqh = Math.max(2, (l.slot === 0 ? 28.125 : 21.875) + (Number(captionY) || 0));
      for (const [ws, we] of subtractWindows(l.lineStart, l.pairEnd, motionWindows)) {
        addTick(l.lineStart, ws, we); // تك عند دخول الجملة
        const id = `cl-dlg-${n++}`;
        // الدخول: من اليمين → tx من -24.07cqw؛ من الأسفل → ty من +5.73cqh. opacity مع نفس الإيزنج.
        const fromTx = l.enter === "right" ? -24.07 : 0;
        const fromTy = l.enter === "bottom" ? 5.73 : 0;
        // البوابة على عنصر داخلي حتى لا تتعارض set(opacity) مع tween الدخول (--o).
        clips.push(`<div id="${id}" class="clip" data-start="${ws.toFixed(3)}" data-duration="${(we - ws).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;width:88%;bottom:${bottomCqh}cqh;direction:rtl;z-index:8;pointer-events:none;opacity:0;"><div style="text-align:center;font-size:calc(4.583cqh * ${CS});font-weight:900;line-height:1.0;font-family:${ff};color:${l.color || "#fff"};text-shadow:${blendOn ? 'none' : '0 0.36cqh 0 rgba(0,0,0,0.92)'};opacity:var(--o,0);transform:translate(calc(var(--tx,${fromTx})*1cqw), calc(var(--ty,${fromTy})*1cqh));" id="${id}-t">${esc(l.text)}</div></div>`);
        gateClip(id, ws, we);
        // ف١٣: حركة 1.8ث expo.out — نفس قيم المعاينة.
        tweens.push(`tl.fromTo("#${id}-t", { "--tx": ${fromTx}, "--ty": ${fromTy}, "--o": 0 }, { "--tx": 0, "--ty": 0, "--o": 1, duration: 1.8, ease: "expo.out", immediateRender: false }, ${l.lineStart.toFixed(3)});`);
      }
    });
    return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  "), tickTimes: finalizeTicks(tickTimes) };
  }

  // هوك ١/٢: كلمات الجملة الأولى **الكاملة** عبر البلوكات (mergeFirstSentence) لا
  // أول بلوك فقط — فلا يقتصر الهوك على ٣ كلمات حين يقسّم الـASR الجملة على بلوكات
  // قصيرة. hook12End = نهاية آخر كلمة هوك ⇒ نخفي كلمات الهوك من العرض العادي.
  let hookMergedWords = null, hook12End = null;
  if (!noHook && (hookStyle === 1 || hookStyle === 2)) {
    const ms = mergeFirstSentence(captions);
    const mw = (ms?.words || [])
      .map((w) => ({ content: w.text || w.content, outStart: w.globalStart ?? w.startTime, outEnd: w.globalEnd ?? w.endTime }))
      .filter((w) => w.content && w.outStart != null);
    if (mw.length) { hookMergedWords = mw; hook12End = mw[mw.length - 1].outEnd ?? mw[mw.length - 1].outStart; }
  }

  // ===== بناء قائمة الأسطر المسطّحة (هوك + بقية الأنماط) =====
  const flat = [];
  outCaptions.forEach((c, i) => {
    if (i === 0 && !noHook) {
      // لوك ٣/٤/٥ لها أوفرلي هوك خاص؛ ولوك ٦ رُسم كابشنه المضيء مسبقاً (renderHook6).
      if (hookStyle === 3 || hookStyle === 4 || hookStyle === 5 || hookStyle === 6) return;
      // الهوك (لوك 1/2): كلمة-كلمة من الجملة الأولى الكاملة (عبر البلوكات).
      if (hookMergedWords) {
        hookMergedWords.forEach((w, wi) => {
          const next = hookMergedWords[wi + 1];
          const start = w.outStart;
          const end = next ? next.outStart : (w.outEnd ?? c.outEnd);
          if (start == null || end == null || end <= start) return;
          flat.push({ kind: "hook", outStart: start, outEnd: end, word: w });
        });
      }
      // كلمات البلوك الأول بعد نهاية الهوك → كابشن عادي (نادر؛ عادة الهوك يتجاوز البلوك الأول).
      const restWords = c.words.filter((w) => (w.outStart ?? 0) >= (hook12End ?? 0) - 0.001);
      if (restWords.length > 0) {
        const restCap = { ...c, words: restWords, outStart: restWords[0].outStart, outEnd: c.outEnd };
        if (captionStyle === "wordbyword") {
          restWords.forEach((w, wi) => {
            const next = restWords[wi + 1];
            const start = w.outStart;
            const end = next ? next.outStart : (w.outEnd ?? c.outEnd);
            if (start == null || end == null || end <= start) return;
            flat.push({ kind: "wbw", outStart: start, outEnd: end, word: w });
          });
        } else if (captionStyle === "netflix") {
          for (const sub of splitIntoSubLines(restCap, 4)) flat.push({ kind: "nf", outStart: sub.outStart, outEnd: sub.outEnd, sub });
        } else if (captionStyle === "highlight") {
          for (const sub of splitIntoSubLines(restCap, 4)) flat.push({ kind: "hl", outStart: sub.outStart, outEnd: sub.outEnd, sub });
        } else if (captionStyle === "dynamic") {
          for (const sub of splitIntoSubLines(restCap, 5)) flat.push({ kind: "dyn", outStart: sub.outStart, outEnd: sub.outEnd, sub });
        } else {
          for (const sub of splitIntoSubLines(restCap, 4)) flat.push({ kind: "creator", outStart: sub.outStart, outEnd: sub.outEnd, sub });
        }
      }
      return;
    }
    // هوك ١/٢: أخفِ كلمات الجملة الأولى (رُسمت مسبقاً كهوك) من البلوكات التالية.
    if (hook12End != null) {
      const fw = c.words.filter((w) => (w.outStart ?? c.outStart ?? 0) >= hook12End - 0.001);
      if (!fw.length) return;
      if (fw.length !== c.words.length) c = { ...c, words: fw, outStart: fw[0].outStart, outEnd: c.outEnd };
    }
    if (captionStyle === "wordbyword") {
      c.words.forEach((w, wi) => {
        const next = c.words[wi + 1];
        const start = w.outStart;
        const end = next ? next.outStart : (w.outEnd ?? c.outEnd);
        if (start == null || end == null || end <= start) return;
        flat.push({ kind: "wbw", outStart: start, outEnd: end, word: w });
      });
      return;
    }
    if (captionStyle === "netflix") {
      for (const sub of splitIntoSubLines(c, 4)) flat.push({ kind: "nf", outStart: sub.outStart, outEnd: sub.outEnd, sub });
      return;
    }
    if (captionStyle === "highlight") {
      for (const sub of splitIntoSubLines(c, 4)) flat.push({ kind: "hl", outStart: sub.outStart, outEnd: sub.outEnd, sub });
      return;
    }
    if (captionStyle === "dynamic") {
      for (const sub of splitIntoSubLines(c, 5)) flat.push({ kind: "dyn", outStart: sub.outStart, outEnd: sub.outEnd, sub });
      return;
    }
    for (const sub of splitIntoSubLines(c, 4)) flat.push({ kind: "creator", outStart: sub.outStart, outEnd: sub.outEnd, sub });
  });
  // رقم التصميم يتناوب على الجُمَل (0,1,2,0,…) ⇒ كل جملة بشكل مختلف عن سابقتها.
  // موازنة أسطر النمط المتغيّر **عبر البلوكات** — الأسطر القصيرة غالباً بلوكات
  // كابشن مستقلة لا أسطر داخل بلوك، فالدمج داخل البلوك وحده لا يطالها.
  if (captionStyle === "dynamic") { const b = balanceDynLines(flat); flat.length = 0; flat.push(...b); }
  { let di = 0; for (const L of flat) if (L.kind === "dyn") L.design = di++; }
  clampNoOverlap(flat);

  flat.forEach((line) => {
    for (const [ws, we] of subtractWindows(line.outStart, line.outEnd, motionWindows)) {
      const dur = we - ws;

      if (line.kind === "hook") {
        const w = line.word;
        const emph = isEmphasized(w.content);
        const id = `cl-hook-${n++}`;
        // المعاينة: expo.out على 0.15ث، نزول من 1.3cqh (50px/1920) — بلا fade.
        const inner = `<span id="${id}-w" style="font-size:${emph ? 5.63 : 4.69}cqh;font-weight:${emph ? 900 : 700};font-family:${ff};color:${emph ? "#FFD700" : "#fff"};text-shadow:${SH};white-space:nowrap;line-height:1.1;display:inline-block;transform:translateY(calc(var(--ty,1.3)*1cqh));">${esc(w.content)}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 20.8, z: 8, ...origRange([w]) }));
        tweens.push(`tl.fromTo("#${id}-w", { "--ty": 1.3 }, { "--ty": 0, duration: 0.15, ease: "expo.out", immediateRender: false }, ${line.outStart.toFixed(3)});`);
        continue;
      }

      if (line.kind === "wbw") {
        const w = line.word;
        addTick(line.outStart, ws, we); // تك عند ظهور الكلمة
        const id = `cl-wbw-${n++}`;
        // المعاينة: scale 0.85→1 + opacity على 0.12ث easeOutCubic (= power2.out).
        const inner = `<span id="${id}-w" style="font-size:6.5cqh;font-weight:900;font-family:${ff};color:#fff;text-shadow:${SH};white-space:nowrap;line-height:1.1;display:inline-block;opacity:var(--o,0);transform:scale(var(--s,0.85));">${esc(w.content)}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7, ...origRange([w]) }));
        tweens.push(`tl.fromTo("#${id}-w", { "--s": 0.85, "--o": 0 }, { "--s": 1, "--o": 1, duration: 0.12, ease: "power2.out", immediateRender: false }, ${line.outStart.toFixed(3)});`);
        continue;
      }

      // ═══ هايلايت (النمط الخامس) ═══ بلا أي حركة: الجملة على خلفية بيضاء
      // صلبة ونصّها أسود. طلب المستخدم — أبسط شكل ممكن، يُقرأ فوراً.
      // ═══ توزيع متغيّر (النمط السادس) ═══
      // كل جملة تُعرض بتوزيع مختلف عن سابقتها (٣ تصاميم تتناوب دورياً)، والكلمات
      // موزّعة على أسطر بأحجام متفاوتة — سطر «بطل» بخط ضخم وبقية الأسطر أصغر،
      // مع كلمة واحدة بلون مميّز. الدخول من فوق لتحت سريع ثم يتباطأ (expo.out).
      if (line.kind === "dyn") {
        const sub = line.sub;
        const id = `cl-dyn-${n++}`;
        const ws2 = sub.words || [];
        let rows = dynRows(ws2.length, line.design);
        // ضمان نهائي: لو بقي فائض (لأي سبب) نضيفه سطراً بدل أن يختفي.
        const placed = rows.reduce((a, b) => a + b, 0);
        if (placed < ws2.length) rows = [...rows, ws2.length - placed];
        const bigRow = dynBigRow(rows.length, line.design);
        // الكلمة المميّزة: المشدَّدة (رقم/؟/!) إن وُجدت، وإلا أطول كلمة.
        let hi = ws2.findIndex((w) => isEmphasized(w.content));
        if (hi < 0) {
          let best = -1, bl = -1;
          ws2.forEach((w, k) => { const L = (w.content || "").length; if (L > bl) { bl = L; best = k; } });
          hi = best;
        }
        let wi = 0;
        const wordIds = [];
        const rowHtml = rows.map((count, ri) => {
          const isBig = ri === bigRow;
          const cells = [];
          for (let k = 0; k < count && wi < ws2.length; k++, wi++) {
            const w = ws2[wi];
            const gold = wi === hi;
            const fs = isBig ? (count >= 2 ? DYN_FS.bigPair : DYN_FS.bigSolo)
                             : (count >= 2 ? DYN_FS.pair : DYN_FS.solo);
            // كلمة وحيدة في سطرها ⇒ تُمطَّط بالكشيدة (طلب المستخدم: «ممطوطة
            // مثل هيـــــك»). تملأ عرض السطر فلا تبدو يتيمة، وتُبرز اللحظة.
            // نفس دالة الهوك المتراكم (stretchEmph) — مصدر واحد للتمطيط.
            const label = count === 1 ? stretchEmph(w.content) : w.content;
            // كل كلمة عنصر مستقل ← تنزل وحدها (لا السطر كوحدة) وتُحرَّك بمتغيّرها.
            cells.push(`<span id="${id}-w${wi}" style="font-size:${fs}cqh;font-weight:900;font-family:${ff};color:${gold ? "#FFD23F" : "#fff"};line-height:0.98;white-space:nowrap;display:inline-block;opacity:var(--o${wi},0);transform:translateY(calc(var(--ty${wi},-7)*1cqh));filter:blur(calc(var(--b${wi},8)*1px));text-shadow:${GLOW};">${esc(label)}</span>`);
            wordIds.push(wi);
          }
          return `<div style="display:flex;gap:1.6cqw;justify-content:center;align-items:baseline;flex-wrap:wrap;direction:rtl;">${cells.join("")}</div>`;
        }).join("");
        const inner = `<div style="display:flex;flex-direction:column;gap:0.3cqh;align-items:center;max-width:88cqw;direction:rtl;">${rowHtml}</div>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7, ...origRange(ws2) }));
        // الدخول **كلمة كلمة** بتتابع، مع ارتداد زنبركي: back.out يتجاوز الموضع
        // النهائي لتحت ثم يرجع لفوق ويستقر — أي إحساس «النطّة» الذي طلبه المستخدم.
        // التتابع يوزَّع على أول 45% من نافذة السطر حتى تكتمل الجملة قبل نهايتها
        // مهما قصرت (وإلا تأخّرت آخر كلمة عن ظهورها).
        // **الجملة كاملة تنزل خلال DYN_BUILD ثانية من بداية السطر** (طلب المستخدم).
        // الربط بوقت نطق كل كلمة جُرِّب فبدا متأخراً: كلمات الجملة الواحدة تُنطق
        // على امتداد ثوانٍ، فتبقى الجملة ناقصة أغلب نافذتها. الآن كل الكلمات
        // تتوزّع على نافذة قصيرة ثابتة فتكتمل الجملة فوراً مع أول الكلام.
        // آخر كلمة تبدأ عند (BUILD − FADE) فيكتمل تلاشيها عند BUILD بالضبط.
        const nW = wordIds.length;
        // البناء لا يتجاوز 70% من نافذة السطر: لولا هذا يختفي السطر القصير قبل
        // اكتمال دخوله (سطر 0.34ث مقابل بناء 0.9ث — مقيس فعلياً).
        const winDur = Math.max(0.25, line.outEnd - line.outStart);
        const build = Math.min(DYN_BUILD, winDur * 0.7);
        const fade = Math.min(DYN_FADE, build * 0.5);
        const step = nW > 1 ? Math.max(0, build - fade) / (nW - 1) : 0;
        wordIds.forEach((k, order) => {
          const at = line.outStart + order * step;
          addTick(at, ws, we);   // تك مع ظهور كل كلمة (كان النمط بلا صوت)
          const t = at.toFixed(3);
          tweens.push(`tl.fromTo("#${id}-w${k}", { "--ty${k}": -7 }, { "--ty${k}": 0, duration: ${DYN_WORD_DUR}, ease: "${DYN_EASE}", immediateRender: false }, ${t});`);
          tweens.push(`tl.fromTo("#${id}-w${k}", { "--o${k}": 0, "--b${k}": 8 }, { "--o${k}": 1, "--b${k}": 0, duration: ${fade.toFixed(3)}, ease: "none", immediateRender: false }, ${t});`);
        });
        continue;
      }

      if (line.kind === "hl") {
        const sub = line.sub;
        const id = `cl-hl-${n++}`;
        const txt = esc(sub.text || (sub.words || []).map((x) => x.content).join(" "));
        const inner = `<span style="font-size:3.6cqh;font-weight:800;font-family:${ff};color:${esc(hlText)};background:${esc(hlBg)};padding:0.7cqh 1.8cqw;border-radius:0.5cqh;direction:rtl;max-width:86cqw;text-align:center;line-height:1.35;display:inline-block;box-decoration-break:clone;-webkit-box-decoration-break:clone;">${txt}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7, ...origRange(sub.words) }));
        continue;
      }

      if (line.kind === "nf") {
        const sub = line.sub;
        const id = `cl-nf-${n++}`;
        const inner = `<span style="font-size:3.4cqh;font-weight:700;font-family:${ff};color:#fff;background:rgba(0,0,0,0.65);padding:0.6cqh 1.5cqw;border-radius:0.6cqh;direction:rtl;max-width:85cqw;text-align:center;line-height:1.2;display:inline-block;">${esc(sub.text || (sub.words || []).map((x) => x.content).join(" "))}</span>`;
        clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7, ...origRange(sub.words) }));
        continue;
      }

      // creator — كل كلمات السطر (≤4) مع stagger 0.3/عدد الكلمات:
      //   نزول (3.13 + i²×0.625)cqh على 1ث easeOutCubic (= power2.out — القوس
      //   يتلاشى بنفس الإيزنج فيُدمج في tween واحد)، opacity خطي 0.3ث،
      //   blur 8px→0 خطي 0.3ث — نفس قيم المعاينة حرفياً.
      const sub = line.sub;
      const id = `cl-cr-${n++}`;
      const words = sub.words || [];
      const stagger = words.length > 1 ? 0.3 / words.length : 0;
      const spans = words.map((w, wi) => {
        const emph = isEmphasized(w.content);
        const fromTy = 3.13 + wi * wi * 0.625;
        // data-* خاملة للرندر، تُستعمل فقط في المعاينة (وضع التحرير) لتحديد هوية
        // الكلمة: os/oe = الوقت الأصلي (للحفظ عبر edit-caption-word)، gs/ge = الإخراجي.
        const dataAttrs = `data-cw="1" data-os="${w.origStart ?? ""}" data-oe="${w.origEnd ?? ""}" data-gs="${w.outStart}" data-ge="${w.outEnd}" data-wt="${esc(w.content)}"`;
        return `<span id="${id}-w${wi}" ${dataAttrs} style="font-size:${emph ? 4.48 : 3.75}cqh;font-weight:${emph ? 900 : 700};font-family:${ff};color:${emph ? "#FFD700" : "#fff"};text-shadow:${SH};white-space:nowrap;line-height:1.1;display:inline-block;opacity:var(--o,0);filter:blur(calc(var(--b,8)*1px));transform:translateY(calc(var(--ty,${fromTy.toFixed(3)})*1cqh));">${esc(w.content)}</span>`;
      }).join("");
      const inner = `<div style="display:flex;gap:1.11cqw;flex-wrap:nowrap;justify-content:center;max-width:88cqw;direction:rtl;">${spans}</div>`;
      clips.push(lineWrap(id, ws, dur, inner, { bottomCqh: 23.4, z: 7, ...origRange(words) }));
      words.forEach((w, wi) => {
        const wordStart = (line.outStart + wi * stagger).toFixed(3);
        addTick(line.outStart + wi * stagger, ws, we); // تك عند ظهور كل كلمة (نفس لحظة الحركة)
        const fromTy = (3.13 + wi * wi * 0.625).toFixed(3);
        tweens.push(`tl.fromTo("#${id}-w${wi}", { "--ty": ${fromTy} }, { "--ty": 0, duration: 1.0, ease: "power2.out", immediateRender: false }, ${wordStart});`);
        tweens.push(`tl.fromTo("#${id}-w${wi}", { "--o": 0, "--b": 8 }, { "--o": 1, "--b": 0, duration: 0.3, ease: "none", immediateRender: false }, ${wordStart});`);
      });
    }
  });

  return { clipsHtml: clips.join("\n"), tweensJs: tweens.join("\n  "), tickTimes: finalizeTicks(tickTimes) };
}

// ───── غلاف الرندر: sub-composition بقالب <template> ─────
// الجذر container-type:size بمقاس المسرح ⇒ 1cqh = H/100 px (19.2px على 1920) —
// نفس وحدات المعاينة تماماً.
export function buildCaptionSubCompositionHtml({ parts, totalSec, W, H, gsapSrc }) {
  return `<template id="caption-layer-template">
  <div data-composition-id="caption-layer" data-width="${W}" data-height="${H}" style="container-type:size;position:relative;width:${W}px;height:${H}px;">
    ${parts.clipsHtml}
    <script src="${gsapSrc}"><\/script>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${parts.tweensJs}
      window.__timelines["caption-layer"] = tl;
    <\/script>
  </div>
</template>
`;
}

// ───── غلاف المعاينة: صفحة مستقلة seek-driven (نمط broll-layer) ─────
// body نفسه حاوية container-type:size تملأ iframe المحرر (الذي يغطي مساحة
// الفيديو) ⇒ cqh = نسبة من حاوية الفيديو — نفس مرجع المعاينة القديمة.
export function buildCaptionPreviewHtml({ parts, totalSec, fontsCss = "", gsapSrc, edit = false }) {
  // وضع التحرير (edit=true، معاينة فقط): يفعّل التقاط النقر على كلمات الكابشن
  // الظاهرة ويرسلها للأب. مطفأ افتراضياً = صفر تكلفة (بلا مستمع نقر، بلا CSS إضافي)،
  // وغير موجود إطلاقاً في مسار الرندر (buildCaptionSubCompositionHtml منفصل).
  // pointer-events:auto على الكلمات فقط ليعيدها elementFromPoint (لا يؤثر على
  // نفاذ النقر للفيديو — عنصر الـiframe نفسه يبقى pointer-events:none).
  const editCss = edit ? `[data-cw]{pointer-events:auto;}` : "";
  // جسر التحرير (event-driven، بلا polling): الأب يلتقط الدبل-كليك على المسرح
  // ويرسل إحداثياته؛ نحدّد الكلمة الظاهرة عندها بـ elementFromPoint ونرجّع هويتها.
  const editJs = edit
    ? `
  window.addEventListener("message", (ev) => {
    if (!ev.data || ev.data.type !== "caption-hittest") return;
    // نمسك **السطر الظاهر حالياً** (له data-ls) — لا نحتاج إصابة كلمة بالضبط،
    // يكفي الدبل-كليك في منطقة الكابشن. لو أكثر من سطر ظاهر، الأقرب عمودياً للنقرة.
    var clips = Array.prototype.slice.call(document.querySelectorAll(".clip[data-ls]"));
    var vis = clips.filter(function(c){ return c.style.visibility !== "hidden"; });
    if (!vis.length) return;
    var line = vis[0];
    if (vis.length > 1) {
      var best = Infinity;
      vis.forEach(function(c){ var r=c.getBoundingClientRect(); var cy=(r.top+r.bottom)/2; var d=Math.abs(cy-ev.data.y); if(d<best){best=d;line=c;} });
    }
    // النص: كلمات creator (data-cw) بمسافات، وإلا نص السطر كما هو.
    var cws = line.querySelectorAll("[data-cw]");
    var txt = cws.length
      ? Array.prototype.map.call(cws, function(x){return x.dataset.wt || x.textContent;}).join(" ")
      : (line.textContent || "");
    txt = txt.replace(/\\s+/g, " ").trim();
    // مستطيل النص الفعلي (أول عنصر داخلي) لا كامل عرض الـclip.
    var inner = line.querySelector("div,span") || line;
    var r = inner.getBoundingClientRect();
    window.parent.postMessage({ type: "caption-line-click",
      lineStart: parseFloat(line.dataset.ls),
      lineEnd: (line.dataset.le === "" || line.dataset.le == null) ? parseFloat(line.dataset.ls) : parseFloat(line.dataset.le),
      text: txt,
      rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    }, "*");
  });`
    : "";
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
${fontsCss}
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
  #root { position: absolute; inset: 0; container-type: size; }
  [data-start] { visibility: hidden; }
  ${editCss}
</style>
<script src="${gsapSrc}"></script>
</head>
<body>
<div id="root">
${parts.clipsHtml}
</div>
<script>
  const tl = gsap.timeline({ paused: true });
  ${parts.tweensJs}

  // مشغّل المعاينة — نافذة كل clip من data-start/data-duration (نفس قيم الرندر).
  const clips = Array.from(document.querySelectorAll("[data-start]")).map((el) => ({
    el,
    start: parseFloat(el.dataset.start) || 0,
    dur: parseFloat(el.dataset.duration) || 0,
  }));
  function applySeek(t) {
    tl.seek(Math.max(0, Math.min(${totalSec.toFixed(3)}, t)), false);
    tl.pause();
    for (const c of clips) {
      const local = t - c.start;
      c.el.style.visibility = (local >= 0 && local < c.dur) ? "visible" : "hidden";
    }
  }
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "seek" || m.type === "play" || m.type === "pause") applySeek(m.time ?? tl.time());
  });
  // نعرّضها لمعاينة الهوفر ذاتية اللوب (وضع loop في مسار caption-layer) — معاينة فقط.
  window.__CAP_SEEK = applySeek;${editJs}
  if (window.parent !== window) window.parent.postMessage({ type: "hf-ready", layer: "captions" }, "*");
  applySeek(0);
</script>
</body>
</html>
`;
}
