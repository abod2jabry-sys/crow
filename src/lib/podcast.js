// منطق ميزة "بودكاست → شورتات" المشترك (P1.1).
//   - transcribeAudio: تفريغ Groq Whisper Turbo مع تقسيم تلقائي (أمان حد الحجم).
//   - selectClips: Claude يختار ٥ مقاطع مكتملة المعنى على حدود الجمل.
//   - helpers: snapToSentences, computeCropWindow, fmtTime.
// لا يحتوي أي مفتاح — يقرأ من البيئة. يُستدعى من routes البودكاست فقط.

import { writeFile, unlink, readFile } from "fs/promises";
import { join, dirname } from "path";
import { exec } from "child_process";
import { promisify } from "util";
import { claudeChat } from "@/lib/claude";

const execAsync = promisify(exec);

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const ffprobeDir = join(process.cwd(), "node_modules", "@ffprobe-installer",
  process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64" : `${process.platform}-${process.arch}`);
const EXTRA_PATH = `${ffmpegStaticDir}:${ffprobeDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

const run = (cmd, opts = {}) => execAsync(cmd, { env: ENV, maxBuffer: 64 * 1024 * 1024, ...opts });

// مدة الصوت بالثواني عبر ffprobe.
export async function probeDuration(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${path}"`);
    return parseFloat(stdout.trim()) || 0;
  } catch { return 0; }
}

const CHUNK_SEC = 600; // ١٠ دقائق لكل جزء (تحت حد Groq لأي بِترِيت معقول)
const GROQ_MODEL = "whisper-large-v3-turbo";

// تفريغ ملف صوت واحد عبر Groq (verbose_json + segment timestamps). يرجّع
// { text, segments:[{start,end,text}] } بأوقات داخل هذا الملف (تُزاح لاحقاً).
async function groqTranscribeFile(audioPath, { groqKey, language }) {
  const langArg = language ? `-F "language=${language}" ` : "";
  // curl يتعامل مع multipart نظيفاً (نفس نمط voice-transcribe الموجود).
  const cmd =
    `curl -s --max-time 300 https://api.groq.com/openai/v1/audio/transcriptions ` +
    `-H "Authorization: Bearer ${groqKey}" ` +
    `-F "file=@${audioPath}" ` +
    `-F "model=${GROQ_MODEL}" ` +
    langArg +
    `-F "temperature=0" ` +
    `-F "response_format=verbose_json" ` +
    `-F "timestamp_granularities[]=segment"`;
  const { stdout } = await run(cmd, { maxBuffer: 128 * 1024 * 1024 });
  let resp;
  try { resp = JSON.parse(stdout); }
  catch { throw new Error("رد Groq غير صالح: " + (stdout || "").slice(0, 200)); }
  if (resp.error) throw new Error("Groq: " + (resp.error.message || JSON.stringify(resp.error)));
  const segments = (resp.segments || []).map((s) => ({
    start: s.start, end: s.end, text: (s.text || "").trim(),
  })).filter((s) => s.text);
  return { text: (resp.text || "").trim(), segments };
}

// تشغيل دوال غير متزامنة مع سقف تزامن (pool) — لتفريغ الأجزاء بالتوازي بلا
// إغراق حد معدّل Groq.
async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

// تفريغ جزء مع إعادة محاولة + backoff (يعالج 429/أخطاء عابرة من Groq).
async function groqTranscribeWithRetry(path, opts, attempts = 3) {
  let lastErr;
  for (let a = 0; a < attempts; a++) {
    try {
      return await groqTranscribeFile(path, opts);
    } catch (e) {
      lastErr = e;
      if (a < attempts - 1) await new Promise((r) => setTimeout(r, 3000 * (a + 1)));
    }
  }
  throw lastErr;
}

const TRANSCRIBE_CONCURRENCY = 5; // أجزاء متوازية (توازن السرعة وحد المعدّل)

// تفريغ كامل مع تقسيم تلقائي: لو المدة > CHUNK_SEC نقسّم الصوت ونفرّغ الأجزاء
// **بالتوازي** (سقف TRANSCRIBE_CONCURRENCY) ونزيح الأوقات بـ index*CHUNK_SEC
// ثم ندمج بالترتيب. التوازي يقصّ زمن التفريغ من ~مجموع الأجزاء إلى ~أبطأ موجة.
export async function transcribeAudio(audioPath, { groqKey, language } = {}) {
  if (!groqKey) throw new Error("GROQ_API_KEY غير موجود");
  const dur = await probeDuration(audioPath);
  if (dur <= CHUNK_SEC + 5) {
    return groqTranscribeFile(audioPath, { groqKey, language });
  }
  // تقسيم لمقاطع CHUNK_SEC. الصوت أصلاً 16kHz مونو صغير (من مرحلة الجلب)،
  // فنقسّم بـ -c copy (لحظي، بلا إعادة ترميز).
  const dir = dirname(audioPath);
  const pattern = join(dir, "chunk_%03d.m4a");
  await run(`ffmpeg -y -i "${audioPath}" -f segment -segment_time ${CHUNK_SEC} -c copy "${pattern}"`);

  // اجمع مسارات الأجزاء الموجودة.
  const chunks = [];
  for (let i = 0; ; i++) {
    const chunkPath = join(dir, `chunk_${String(i).padStart(3, "0")}.m4a`);
    try { await readFile(chunkPath); } catch { break; }
    chunks.push({ path: chunkPath, offset: i * CHUNK_SEC });
  }

  // تفريغ متوازٍ.
  const results = await mapPool(chunks, TRANSCRIBE_CONCURRENCY, async (c) => {
    try {
      const r = await groqTranscribeWithRetry(c.path, { groqKey, language });
      return { offset: c.offset, ...r };
    } finally {
      await unlink(c.path).catch(() => {});
    }
  });

  // دمج بالترتيب الزمني مع إزاحة الأوقات.
  const allSegments = [];
  const allText = [];
  for (const r of results) {
    if (!r) continue;
    for (const s of r.segments) allSegments.push({ start: s.start + r.offset, end: s.end + r.offset, text: s.text });
    if (r.text) allText.push(r.text);
  }
  return { text: allText.join(" "), segments: allSegments };
}

// HH:MM:SS من ثوانٍ (لـ yt-dlp --download-sections).
export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

// ضبط حدود مقطع على أقرب حدود جملة (segment) من التفريغ — لا يبدأ/ينتهي بنص جملة.
export function snapToSentences(startSec, endSec, segments) {
  if (!segments?.length) return { startSec, endSec };
  // البداية: بداية أقرب segment يبدأ عند/قبل startSec بقليل.
  let bestStart = segments[0].start, dS = Infinity;
  for (const s of segments) { const d = Math.abs(s.start - startSec); if (d < dS) { dS = d; bestStart = s.start; } }
  // النهاية: نهاية أقرب segment ينتهي عند/بعد endSec بقليل.
  let bestEnd = segments[segments.length - 1].end, dE = Infinity;
  for (const s of segments) { const d = Math.abs(s.end - endSec); if (d < dE) { dE = d; bestEnd = s.end; } }
  if (bestEnd <= bestStart + 3) bestEnd = bestStart + 3; // حماية مدة دنيا
  return { startSec: bestStart, endSec: bestEnd };
}

// كشف الوجوه الثابتة عبر سكربت Python (OpenCV). يرجّع
// { width, height, faces:[{centerX,centerY,width,height,count}] } أو faces=[].
export async function detectFaces(videoPath, samples = 20) {
  const script = join(process.cwd(), "scripts", "detect_faces.py");
  try {
    const { stdout } = await run(`python3 "${script}" "${videoPath}" ${samples}`);
    const data = JSON.parse(stdout.trim());
    if (data.error) { console.warn("[detectFaces]", data.error); return { width: 0, height: 0, faces: [] }; }
    return data;
  } catch (e) {
    console.warn("[detectFaces] failed:", e.message);
    return { width: 0, height: 0, faces: [] };
  }
}

// نافذة قص 9:16 من إطار أفقي: عرض النافذة = ارتفاع×9/16، تتمركز أفقياً على
// مركز الوجه (نسبة 0-1 من العرض). تُقصّ x داخل [0, W-cropW].
export function computeCropWindow(srcW, srcH, faceCenterX = 0.5) {
  const cropW = Math.round((srcH * 9) / 16);
  const w = Math.min(cropW, srcW); // لو المصدر أضيق من 9:16 أصلاً
  let x = Math.round(faceCenterX * srcW - w / 2);
  x = Math.max(0, Math.min(srcW - w, x));
  return { x, w, h: srcH };
}

// اكتشاف المتكلم النشط (P2): خط زمني لتبديل الكادر على وجه من يتكلم.
// يرجّع { width, height, faces, segments:[{start,end,centerX}] }؛ segments
// فاضية = أقل من وجهين (يقع المستدعي على قص ثابت — سلوك المرحلة ١).
export async function detectActiveSpeaker(videoPath, samples = 24) {
  const script = join(process.cwd(), "scripts", "detect_active_speaker.py");
  try {
    const { stdout } = await run(`python3 "${script}" "${videoPath}" ${samples}`);
    const data = JSON.parse(stdout.trim());
    if (data.error) { console.warn("[detectActiveSpeaker]", data.error); return { width: 0, height: 0, faces: [], segments: [] }; }
    return data;
  } catch (e) {
    console.warn("[detectActiveSpeaker] failed:", e.message);
    return { width: 0, height: 0, faces: [], segments: [] };
  }
}

// تعبير ffmpeg لـ crop.x كدالة زمن (تبديل لحظي على المتكلم). يبني نافذة 9:16
// لكل مقطع زمني عند مركز وجه متكلمه. يرجّع { cropW, h, xExpr } أو null لو لا
// مقاطع. الحدود مقصوصة داخل [0, srcW-cropW].
export function buildCropXExpr(srcW, srcH, segments) {
  if (!segments?.length) return null;
  const cropW = Math.min(Math.round((srcH * 9) / 16), srcW);
  const xOf = (cx) => Math.max(0, Math.min(srcW - cropW, Math.round(cx * srcW - cropW / 2)));
  // نبني if(between(t,s,e), x, ...) متداخلة؛ الافتراضي = x آخر مقطع.
  let expr = String(xOf(segments[segments.length - 1].centerX));
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i];
    expr = `if(between(t,${s.start.toFixed(2)},${s.end.toFixed(2)}),${xOf(s.centerX)},${expr})`;
  }
  return { cropW, h: srcH, xExpr: expr };
}

// ───── اختيار المقاطع عبر Claude ─────
export async function selectClips(transcript, { topicHint = "", count = 5 } = {}) {
  const segs = transcript.segments || [];
  if (!segs.length) throw new Error("لا يوجد تفريغ لاختيار المقاطع منه");
  // نمرّر السطور مع وقت البداية (مضغوط) حتى يضبط Claude الحدود على الجمل.
  const lines = segs.map((s, i) => `[${i}] ${fmtTime(s.start)} ${s.text}`).join("\n");
  const totalMin = Math.round((segs[segs.length - 1].end || 0) / 60);

  const prompt = `أنت محرر شورتات محترف. عندك تفريغ بودكاست (~${totalMin} دقيقة) مقسّم لجُمل، كل سطر فيه فهرسه ووقت بدايته (HH:MM:SS) والنص.

مهمتك: اختر **أقوى ${count} مقاطع** تصلح شورتات طولية فيروسية.

## قواعد إلزامية:
- كل مقطع **مكتمل المعنى**: فكرة/قصة/معلومة/رأي كامل — يبدأ وينتهي طبيعي، **ممنوع** يبدأ أو ينتهي بنص جملة.
- المدة المستهدفة ٣٠-٦٠ ثانية (مرن حسب اكتمال الفكرة، السقف ٩٠ ثانية).
- فضّل: معلومة مفاجئة/قيّمة، قصة مؤثرة، رأي جريء، أو جملة افتتاحية قوية تصلح هوك يوقف السكرول.
- وزّع المقاطع على طول الحلقة (مو كلها من البداية).
- لا تكرّر نفس الفكرة في مقطعين.
${topicHint ? `- سياق الحلقة: ${topicHint}` : ""}

## المخرج — JSON Array فقط (أول حرف \`[\`)، ${count} عناصر، كل عنصر:
{"startSec": رقم ثواني بداية المقطع, "endSec": رقم ثواني نهايته, "title": "عنوان جذّاب بالعربي ≤6 كلمات", "hook": "أول جملة/هوك المقطع بالعربي", "reason": "ليش هذا المقطع قوي (جملة قصيرة)", "score": رقم 0-100 لقوة المقطع}

استخدم أوقات البداية الظاهرة لتحديد startSec/endSec بدقة (حوّل HH:MM:SS لثواني). رتّب تنازلياً بالـ score.

## التفريغ:
${lines}`;

  const raw = await claudeChat(prompt, { temperature: 0.4, max_tokens: 2000 });
  const match = (raw || "").match(/\[[\s\S]*\]/);
  if (!match) throw new Error("Claude ما رجّع JSON صالح لاختيار المقاطع");
  let clips;
  try { clips = JSON.parse(match[0]); } catch { throw new Error("فشل تحليل JSON المقاطع"); }
  if (!Array.isArray(clips)) throw new Error("مخرج المقاطع ليس مصفوفة");

  // تنظيف + ضبط الحدود على الجمل + معرّفات.
  return clips
    .filter((c) => typeof c.startSec === "number" && typeof c.endSec === "number" && c.endSec > c.startSec)
    .map((c, i) => {
      const snapped = snapToSentences(c.startSec, c.endSec, segs);
      return {
        id: `clip${i + 1}`,
        startSec: +snapped.startSec.toFixed(2),
        endSec: +snapped.endSec.toFixed(2),
        title: String(c.title || `مقطع ${i + 1}`).trim(),
        hook: String(c.hook || "").trim(),
        reason: String(c.reason || "").trim(),
        score: Math.max(0, Math.min(100, Math.round(c.score ?? 50))),
      };
    })
    .sort((a, b) => b.score - a.score);
}
