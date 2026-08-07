// render-queue.js — طابور التصدير: يحدّ عدد الرندرات المتوازية على الخادم.
//
// لماذا (قرار السيرفر — SERVER-DECISION-LOG.md §10):
//   الرندر ≈ ٨٠–٨٥٪ من كل حمل المعالج، وقبل هذا الملف كان **بلا أي حدّ**:
//   كل ضغطة «تصدير» تطلق كروم بلا واجهة فوراً. عشرون طلباً معاً = انهيار
//   الخادم (لا بطء — انهيار: نفاد الرام و OOM killer).
//
//   والأهم معمارياً: بدون نقطة طابور واحدة لا يمكن توزيع العمل على أكثر من
//   خادم رندر إطلاقاً. هذا الملف هو تلك النقطة — استبدال محرّكه بـ
//   Redis + BullMQ لاحقاً = تغيير هذا الملف وحده، بلا لمس مسار الرندر.
//
// الحدود (كلها قابلة للضبط من متغيّرات البيئة بلا تعديل كود):
//   RENDER_CONCURRENCY  عدد التصديرات المتوازية. الافتراضي = نواة/٤ بحد أقصى ٤
//                       (القاعدة المقاسة: كل تصدير ≈ ٤ نوى).
//   RENDER_WORKERS      عمّال كروم داخل التصدير الواحد (‎hyperframes -w‎).
//                       الافتراضي ٨ = ‎+٣٤٪‎ سرعة مقاسة. كل عامل ≈ ٢٥٦ ميﭺا رام.
//   RENDER_SLOT_TIMEOUT_MS  صمّام أمان: يحرّر المكان لو علق رندر (لا يقتله).

import os from "os";

const CORES = Math.max(1, os.cpus()?.length || 4);

function intEnv(name, fallback) {
  const raw = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** عمّال كروم لكل تصدير (‎hyperframes render -w‎). مقيّد بعدد النوى الفعلي. */
export const RENDER_WORKERS = clamp(intEnv("RENDER_WORKERS", 8), 1, CORES);

/** كم تصديراً يُسمح بتشغيله في نفس اللحظة. */
export const RENDER_CONCURRENCY = clamp(
  intEnv("RENDER_CONCURRENCY", Math.max(1, Math.min(4, Math.floor(CORES / 4)))),
  1,
  32,
);

/** بعد هذه المدة يُحرَّر المكان للطابور (الرندر نفسه لا يُقتل). */
const SLOT_TIMEOUT_MS = intEnv("RENDER_SLOT_TIMEOUT_MS", 45 * 60 * 1000);

const running = new Map(); // projectId -> startedAt
const waiting = [];        // [{ projectId, run, onQueued }]

/** ترتيب كل منتظر في الطابور (١ = التالي) — يُبلَّغ به كلما تحرّك الطابور. */
function notifyWaiting() {
  const free = Math.max(0, RENDER_CONCURRENCY - running.size);
  waiting.forEach((job, i) => {
    const position = i < free ? 0 : i - free + 1;
    if (position > 0 && job.lastPosition !== position) {
      job.lastPosition = position;
      try { job.onQueued?.(position); } catch {}
    }
  });
}

function pump() {
  while (running.size < RENDER_CONCURRENCY && waiting.length > 0) {
    const job = waiting.shift();
    running.set(job.projectId, Date.now());
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      running.delete(job.projectId);
      notifyWaiting();
      pump();
    };
    // صمّام أمان: لو ما رجع الرندر أبداً (كروم معلّق) لا نخسر المكان للأبد.
    const guard = setTimeout(() => {
      console.error(`[render-queue] تجاوز المهلة — حُرِّر مكان ${job.projectId}`);
      release();
    }, SLOT_TIMEOUT_MS);
    if (typeof guard.unref === "function") guard.unref();

    Promise.resolve()
      .then(() => job.run())
      .catch((err) => {
        console.error(`[render-queue] فشل رندر ${job.projectId}:`, err?.message || err);
      })
      .finally(() => { clearTimeout(guard); release(); });
  }
  notifyWaiting();
}

/**
 * أضف رندراً للطابور.
 *   run       دالة async تنفّذ الرندر فعلياً وتنتهي عند انتهائه.
 *   onQueued  تُستدعى بترتيب المنتظر (١، ٢، …) كلما تغيّر — لتحديث progress.json.
 * ترجع { position }: صفر = بدأ الآن، وإلا ترتيبه في الانتظار.
 * تكرار نفس المشروع لا يضيف مهمة ثانية (حماية من الضغط المزدوج).
 */
export function enqueueRender({ projectId, run, onQueued }) {
  const pid = String(projectId);
  if (running.has(pid)) return { position: 0, alreadyActive: true };
  const queuedIdx = waiting.findIndex((w) => w.projectId === pid);
  if (queuedIdx >= 0) {
    const free = Math.max(0, RENDER_CONCURRENCY - running.size);
    return { position: queuedIdx < free ? 0 : queuedIdx - free + 1, alreadyActive: true };
  }

  waiting.push({ projectId: pid, run, onQueued, lastPosition: 0 });
  const free = Math.max(0, RENDER_CONCURRENCY - running.size);
  const idx = waiting.length - 1;
  const position = idx < free ? 0 : idx - free + 1;
  pump();
  return { position, alreadyActive: false };
}

// ───── صمّام ثانٍ: مرحلة بناء cut.mp4 (ffmpeg) ─────
// هذه المرحلة تعمل داخل طلب HTTP (لا في الخلفية) فلا تدخل الطابور أعلاه،
// لكنها ≈١٢٪ من الحمل. بلا حدّ، عشرون ضغطة «تصدير» = عشرون ffmpeg معاً.
// الحدّ هنا سخيّ (ضِعف حدّ الرندر) لأن ffmpeg خفيف على الرام وسريع نسبياً —
// الانتظار بالثواني لا بالدقائق، فلا خطر انتهاء مهلة الطلب.
const BUILD_CONCURRENCY = clamp(intEnv("BUILD_CONCURRENCY", RENDER_CONCURRENCY * 2), 1, 64);
let buildActive = 0;
const buildWaiters = [];

/** نفّذ مرحلة بناء ثقيلة (ffmpeg) ضمن حدّ التوازي. */
export async function withBuildSlot(fn) {
  await new Promise((resolve) => {
    if (buildActive < BUILD_CONCURRENCY) { buildActive++; resolve(); }
    else buildWaiters.push(() => { buildActive++; resolve(); });
  });
  try {
    return await fn();
  } finally {
    buildActive--;
    buildWaiters.shift()?.();
  }
}

/**
 * هل لهذا المشروع رندر شغّال أو منتظر الآن؟
 * يُستعمل لمنع إعادة بناء cut.mp4/master.html تحت رندر جارٍ يقرأ نفس الملفات.
 * يرجع null لو ما فيه، وإلا { state, position }.
 */
export function activeRender(projectId) {
  const pid = String(projectId);
  if (running.has(pid)) return { state: "running", position: 0 };
  const i = waiting.findIndex((w) => w.projectId === pid);
  if (i < 0) return null;
  const free = Math.max(0, RENDER_CONCURRENCY - running.size);
  return { state: "queued", position: i < free ? 0 : i - free + 1 };
}

// ───── صمّام ثالث: نداءات التفريغ (ElevenLabs + ffmpeg) ─────
// المشكلة التي يحلّها: توازي التفريغ معرَّف **لكل طلب** (٦ قطع متزامنة).
// مستخدم واحد = ٦ نداءات، لكن عشرة مستخدمين معاً = ٦٠ نداء ElevenLabs
// و٦٠ عملية ffmpeg — يضرب حد المعدّل عند المزوّد ويغرق المعالج، بينما كل
// مستخدم يظن أنه "٦ فقط".
// السقف هنا **عالمي عبر كل الطلبات**: المستخدم الواحد يبقى سريعاً (يأخذ ٦
// أماكن فوراً)، وتحت الضغط تتناقص حصّة الجميع بالتساوي بدل الانهيار.
// ٦٠ (لا ١٢): بعد أن صار القصّ بعملية ffmpeg **واحدة** لكل فيديو والنداء عبر
// fetch أصلي بلا إطلاق curl، لم يعد هذا السقف يحرس المعالج — يحرس **الشبكة
// وحدّ معدّل ElevenLabs** فقط، وهي رخيصة. رفعه يعني عشرة مستخدمين يفرّغون
// كلهم بكامل السرعة بلا انتظار.
// السقف **يضبط نفسه من المزوّد**. ElevenLabs يرسل في ترويسات كل رد:
//   maximum-concurrent-requests  حدّ خطتك الفعلي
//   current-concurrent-requests  المستهلك الآن
// فبدل رقم مخمَّن (يخنق بلا داعٍ لو كان صغيراً، أو يفجّر ٤٢٩ لو كان كبيراً)
// نبدأ بقيمة أوّلية ونصحّحها من أول رد. النتيجة: نستهلك بالضبط ما تسمح به
// خطتك — لا سقف مصطنع على المستخدمين ولا أخطاء معدّل.
// ملاحظة: هذا السقف ما عاد يحمي المعالج (القصّ صار عملية ffmpeg واحدة لكل
// فيديو والنداء fetch أصلي) — يحمي **جودة التفريغ**: تجاوز الحد يرجع ٤٢٩،
// وسُلّم إعادة المحاولة قد ينتهي بنتيجة فارغة = كلمات ضائعة بصمت.
let sttCap = clamp(intEnv("STT_GLOBAL_CONCURRENCY", 60), 1, 256);
let sttCapFromProvider = false;
let sttActive = 0;
const sttWaiters = [];

function drainStt() {
  while (sttActive < sttCap && sttWaiters.length) sttWaiters.shift()();
}

/** يضبط السقف من ترويسة المزوّد. تُستدعى بعد كل رد ناجح. */
export function reportSttLimit(maxConcurrent) {
  const n = Number(maxConcurrent);
  if (!Number.isFinite(n) || n < 1) return;
  const next = clamp(Math.floor(n), 1, 256);
  if (next === sttCap && sttCapFromProvider) return;
  const before = sttCap;
  sttCap = next;
  sttCapFromProvider = true;
  if (next !== before) console.log(`[stt] سقف التزامن من المزوّد: ${before} → ${next}`);
  drainStt();
}

/** تخفيض مؤقّت عند ٤٢٩ — أضيق خطوة بدل الانهيار. */
export function reportSttThrottled() {
  const next = Math.max(1, Math.floor(sttCap * 0.7));
  if (next < sttCap) { console.warn(`[stt] ٤٢٩ — تخفيض السقف ${sttCap} → ${next}`); sttCap = next; }
}

/** نفّذ نداء تفريغ ضمن السقف العالمي. */
export async function withSttSlot(fn) {
  await new Promise((resolve) => {
    if (sttActive < sttCap) { sttActive++; resolve(); }
    else sttWaiters.push(() => { sttActive++; resolve(); });
  });
  try {
    return await fn();
  } finally {
    sttActive--;
    drainStt();
  }
}

/** حالة سقف التفريغ — للتشخيص. */
export function sttStatus() {
  return { cap: sttCap, fromProvider: sttCapFromProvider, active: sttActive, waiting: sttWaiters.length };
}

/** حالة الطابور — للتشخيص ولوحة الأدمن. */
export function renderQueueStatus() {
  return {
    concurrency: RENDER_CONCURRENCY,
    workers: RENDER_WORKERS,
    cores: CORES,
    buildConcurrency: BUILD_CONCURRENCY,
    buildActive,
    buildWaiting: buildWaiters.length,
    running: [...running.keys()],
    waiting: waiting.map((w) => w.projectId),
  };
}
