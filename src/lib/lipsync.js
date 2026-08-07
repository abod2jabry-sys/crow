// منطق ميزة اللبسنق المشترك:
//   - prepareMedia: تطبيع الصوت→mp3 والفيديو→mp4 + مطابقة المدّة (طول النتيجة = طول الصوت).
//   - runLatentSync: رفع الميديا لـ fal + استدعاء fal-ai/latentsync + تنزيل النتيجة.
//   - probeDuration: مدة ملف عبر ffprobe.
// لا يحتوي مفتاحاً — يقرأ FAL_KEY من البيئة. يُستدعى من routes اللبسنق فقط.

import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { exec } from "child_process";
import { promisify } from "util";
import { fal } from "@fal-ai/client";

const execAsync = promisify(exec);

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const ffprobeDir = join(
  process.cwd(), "node_modules", "@ffprobe-installer",
  process.platform === "darwin" && process.arch === "arm64"
    ? "darwin-arm64"
    : `${process.platform}-${process.arch}`
);
const FFMPEG = join(ffmpegStaticDir, "ffmpeg");
const EXTRA_PATH = `${ffmpegStaticDir}:${ffprobeDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };
const run = (cmd, opts = {}) => execAsync(cmd, { env: ENV, maxBuffer: 64 * 1024 * 1024, ...opts });

// أقصى ضلع قصير يُرسل لـ latentsync. HD ثقيل جداً على موديل الدفيوجن
// (التوليد يأخذ دقائق)، و720p يكفي الوجه تماماً للسوشيال العمودي.
const LIPSYNC_MAX_SHORT = 720;

// مدة ملف بالثواني عبر ffprobe.
export async function probeDuration(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${path}"`);
    return parseFloat(stdout.trim()) || 0;
  } catch { return 0; }
}

// أبعاد فيديو (عرض×ارتفاع) عبر ffprobe.
export async function probeDims(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "${path}"`);
    const [w, h] = stdout.trim().split(",").map((x) => parseInt(x, 10));
    return { w: w || 0, h: h || 0 };
  } catch { return { w: 0, h: 0 }; }
}

// fps الفيديو عبر ffprobe (r_frame_rate = "30000/1001" مثلاً).
async function probeFps(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 "${path}"`);
    const [n, d] = stdout.trim().split("/").map(Number);
    if (n && d) return n / d;
    return parseFloat(stdout.trim()) || 0;
  } catch { return 0; }
}

// سقف fps يُرسل لـ latentsync — fps أعلى = فريمات أكثر = توليد أبطأ بلا فائدة.
const LIPSYNC_FPS_CAP = 25;

// تطبيع الصيغ + مطابقة المدّة. طول الفيديو الناتج = طول الصوت دائماً.
// يرجّع { preparedVideoPath, preparedAudioPath, audioDuration }.
export async function prepareMedia(dir, { audioPath, videoPath }) {
  const preparedAudioPath = join(dir, "audio.mp3");
  const preparedVideoPath = join(dir, "prepared_video.mp4");

  // ١) الصوت → mp3 (latentsync يقبل mp3/wav/m4a/aac/ogg).
  await run(`"${FFMPEG}" -y -i "${audioPath}" -vn -c:a libmp3lame -q:a 2 "${preparedAudioPath}"`);
  const audioDuration = await probeDuration(preparedAudioPath);
  if (!audioDuration) throw new Error("تعذّر قراءة مدة الصوت");

  // ٢) مدّة + أبعاد الفيديو المصدر.
  const videoDuration = await probeDuration(videoPath);
  if (!videoDuration) throw new Error("تعذّر قراءة مدة الفيديو");

  // تصغير الدقّة لـ 720p (الضلع القصير) قبل التوليد — يسرّع latentsync كثيراً
  // على فيديو HD بلا فرق ملموس للوجه. (لا تكبير لو الأصل أصغر.)
  const { w, h } = await probeDims(videoPath);
  let vf = "";
  const shortSide = Math.min(w, h);
  if (shortSide > LIPSYNC_MAX_SHORT) {
    const k = LIPSYNC_MAX_SHORT / shortSide;
    const nw = Math.max(2, Math.round((w * k) / 2) * 2);
    const nh = Math.max(2, Math.round((h * k) / 2) * 2);
    vf = ` -vf scale=${nw}:${nh}`;
  }

  // تقليل fps لو أعلى من السقف (فيديو الجوال غالباً 30/60) → فريمات أقل → أسرع.
  const fps = await probeFps(videoPath);
  const fpsArg = fps > LIPSYNC_FPS_CAP + 0.5 ? ` -r ${LIPSYNC_FPS_CAP}` : "";

  // ٣) مطابقة المدّة (بلا صوت — الصوت يجي من المسار الصوتي):
  const t = audioDuration.toFixed(3);
  if (videoDuration >= audioDuration - 0.05) {
    // أطول/مساوٍ → قص على طول الصوت.
    await run(`"${FFMPEG}" -y -i "${videoPath}" -t ${t} -an${vf}${fpsArg} -c:v libx264 -pix_fmt yuv420p -preset veryfast -crf 20 -movflags +faststart "${preparedVideoPath}"`);
  } else {
    // أقصر → تكرار (loop) ثم قص بالضبط على طول الصوت.
    const loops = Math.ceil(audioDuration / videoDuration) + 1;
    await run(`"${FFMPEG}" -y -stream_loop ${loops} -i "${videoPath}" -t ${t} -an${vf}${fpsArg} -c:v libx264 -pix_fmt yuv420p -preset veryfast -crf 20 -movflags +faststart "${preparedVideoPath}"`);
  }
  if (!existsSync(preparedVideoPath)) throw new Error("فشل تجهيز الفيديو");
  return { preparedVideoPath, preparedAudioPath, audioDuration };
}


// ───── ترجمة أخطاء fal لرسائل مفهومة ─────
// fal يرجّع تفاصيل دقيقة داخل ‎error.body.detail[]‎ (مثل «ما فيه وجه بالفيديو»)،
// لكن ‎error.message‎ نفسه مجرّد "Unprocessable Entity" — وهي ما كانت تصل
// للمستخدم. فيقف أمام فشل بلا سبب ولا يعرف كيف يصلحه.
export function friendlyFalError(err) {
  const details = err?.body?.detail;
  const first = Array.isArray(details) ? details[0] : null;
  const type = first?.type || "";
  const msg = String(first?.msg || "");

  if (type === "face_detection_error" || /no face detected/i.test(msg)) {
    return "ما لقينا وجهاً واضحاً في الفيديو. ارفع مقطعاً يظهر فيه وجه شخص بوضوح ومواجه للكاميرا (بلا نظارة شمس أو إضاءة خلفية قوية).";
  }
  if (/duration|too long|too short/i.test(msg)) {
    return "مدة الصوت أو الفيديو غير مناسبة — جرّب مقطعاً أقصر.";
  }
  if (/format|codec|decode/i.test(msg)) {
    return "صيغة الملف غير مدعومة — جرّب MP4 للفيديو وMP3/WAV للصوت.";
  }
  if (/balance|credit|quota|402/i.test(msg) || err?.status === 402) {
    return "خدمة اللبسنق غير متاحة حالياً — جرّب بعد شوي.";
  }
  // نص المزوّد الأصلي يبقى في اللوق فقط.
  console.error("[lipsync] fal error:", err?.status, JSON.stringify(details || err?.message || err).slice(0, 400));
  return "تعذّر توليد اللبسنق. تأكد أن الفيديو فيه وجه واضح والصوت مسموع، وحاول مرة ثانية.";
}

// رفع الفيديو+الصوت لـ fal، استدعاء latentsync، تنزيل النتيجة. يرجّع مسار result.mp4.
export async function runLatentSync(dir, { videoPath, audioPath, onProgress } = {}) {
  const falKey = process.env.FAL_KEY;
  if (!falKey) throw new Error("FAL_KEY غير مضبوط في البيئة");
  fal.config({ credentials: falKey });

  // رفع — File إن متاح (Node 20+) وإلا Blob.
  onProgress?.(38, "رفع الملفات لـ fal");
  const videoBuf = await readFile(videoPath);
  const audioBuf = await readFile(audioPath);
  const mkFile = (buf, name, type) =>
    typeof File !== "undefined" ? new File([buf], name, { type }) : new Blob([buf], { type });
  const [video_url, audio_url] = await Promise.all([
    fal.storage.upload(mkFile(videoBuf, "video.mp4", "video/mp4")),
    fal.storage.upload(mkFile(audioBuf, "audio.mp3", "audio/mpeg")),
  ]);

  // استدعاء الموديل مع تغذية تقدّم حيّة — التوليد يأخذ دقائق، فبدون onQueueUpdate
  // يتجمّد البار ويبدو «واقفاً». نزحف بالنسبة على كل تحديث IN_PROGRESS.
  onProgress?.(50, "بدء التوليد على fal");
  let creep = 58;
  const subscribePromise = fal.subscribe("fal-ai/latentsync", {
    input: { video_url, audio_url },
    logs: false,
    onQueueUpdate: (update) => {
      try {
        if (update?.status === "IN_QUEUE") {
          const pos = typeof update.queue_position === "number" ? update.queue_position : null;
          onProgress?.(54, pos != null ? `في طابور fal (المركز ${pos})` : "في طابور fal");
        } else if (update?.status === "IN_PROGRESS") {
          creep = Math.min(88, creep + 1);
          onProgress?.(creep, "توليد اللبسنق (قد يأخذ دقائق للدقّة العالية)");
        }
      } catch {}
    },
  });

  // مهلة أمان — لو علّق fal، نفشل برسالة واضحة بدل تجمّد للأبد.
  const TIMEOUT_MS = 20 * 60 * 1000; // ٢٠ دقيقة
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("تجاوز توليد اللبسنق المهلة (٢٠ دقيقة) — جرّب مقطعاً أقصر")),
      TIMEOUT_MS
    );
  });
  let result;
  try {
    result = await Promise.race([subscribePromise, timeoutPromise]);
  } catch (e) {
    // نحوّل خطأ المزوّد لرسالة يفهمها المستخدم ويقدر يتصرّف بناءً عليها.
    if (/timeout|المهلة/i.test(e?.message || "")) throw e;
    throw new Error(friendlyFalError(e));
  } finally {
    clearTimeout(timer);
  }

  // قراءة دفاعية لبنية الرد (قد تكون result.data.video.url أو result.video.url).
  const out = result?.data || result || {};
  const url = out?.video?.url || out?.video_url || out?.url;
  if (!url) throw new Error("رد fal بلا رابط فيديو: " + JSON.stringify(out).slice(0, 200));

  onProgress?.(92, "تنزيل النتيجة");
  const resultPath = join(dir, "result.mp4");
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("فشل تنزيل نتيجة fal: HTTP " + resp.status);
  const arrBuf = await resp.arrayBuffer();
  await writeFile(resultPath, Buffer.from(arrBuf));
  return resultPath;
}
