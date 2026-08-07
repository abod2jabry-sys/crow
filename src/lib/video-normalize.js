// video-normalize.js — تحضير الفيديو المرفوع للمعاينة والمعالجة.
//
// المشكلة التي يحلّها (حادثة فيديو ٢٨ دقيقة / ١٠ جيجا):
//   كان مسارا الرفع يقرّران بالامتداد: أي ملف غير .mp4 → إعادة ترميز كاملة
//   بـ libx264 **بالدقة الأصلية**. فيديو 4K طولي (2160×3840) استغرق ~١٨ دقيقة
//   يقف فيها المستخدم على ٩٥٪ بلا أي تفسير — مع أن:
//     • الملف أصلاً H.264 (المتصفح يشغّله بلا ترميز أصلاً)، و
//     • مخرجات الموقع النهائية 1080p، فالترميز بـ4K يحرق ٤ أضعاف الشغل هدراً.
//
// القرار الآن يُبنى على **الترميز والأبعاد الفعلية** لا على الامتداد:
//   ١) H.264 + عرض ≤1080 + صوت AAC  → إعادة تغليف فقط (‎-c copy‎) — ثوانٍ.
//   ٢) غير ذلك → ترميز بالعتاد (videotoolbox) مع تصغير لـ1080p، والسقوط
//      على libx264 veryfast لو ما فيه عتاد (سيرفرات Linux بلا GPU).
//
// قياس فعلي على الملف المذكور (لكل دقيقة فيديو):
//   libx264 @4K = 37.4s  ·  إعادة تغليف = 1.1s  ·  عتاد@1080p = 7.3s

import { exec } from "child_process";
import { promisify } from "util";
import { join } from "path";

const execAsync = promisify(exec);

const ffmpegDir = join(process.cwd(), "node_modules", "ffmpeg-static");
export const FFMPEG = join(ffmpegDir, "ffmpeg");

function ffprobeBin() {
  const platDir = `${process.platform}-${process.arch}`;
  return join(process.cwd(), "node_modules", "@ffprobe-installer", platDir, "ffprobe");
}

/** ترميز/أبعاد الفيديو، أو null لو تعذّر الفحص. */
export async function probeVideo(path) {
  try {
    const { stdout } = await execAsync(
      `"${ffprobeBin()}" -v error -select_streams v:0 ` +
      `-show_entries stream=codec_name,width,height -of json "${path}"`,
      { maxBuffer: 8 * 1024 * 1024 }
    );
    const v = JSON.parse(stdout)?.streams?.[0];
    if (!v) return null;
    let audioCodec = null;
    try {
      const { stdout: a } = await execAsync(
        `"${ffprobeBin()}" -v error -select_streams a:0 ` +
        `-show_entries stream=codec_name -of json "${path}"`,
        { maxBuffer: 1024 * 1024 }
      );
      audioCodec = JSON.parse(a)?.streams?.[0]?.codec_name || null;
    } catch {}
    return {
      codec: v.codec_name || null,
      width: Number(v.width) || 0,
      height: Number(v.height) || 0,
      audioCodec,
    };
  } catch { return null; }
}

// هل يتوفّر مرمّز عتادي؟ يُفحص مرّة واحدة لكل عملية.
let hwCache;
async function hasVideotoolbox() {
  if (hwCache !== undefined) return hwCache;
  try {
    const { stdout } = await execAsync(`"${FFMPEG}" -hide_banner -encoders`, { maxBuffer: 4 * 1024 * 1024 });
    hwCache = stdout.includes("h264_videotoolbox");
  } catch { hwCache = false; }
  return hwCache;
}

const TARGET_SHORT_SIDE = 1080;   // مخرجات الموقع 1080×1920

/**
 * يحضّر الملف المرفوع كـmp4 صالح للمعاينة والمعالجة.
 * @returns {Promise<{path, mode, ms}>} mode: "as-is" | "remux" | "encode"
 */
export async function normalizeToMp4(inputPath, outputPath, { timeoutMs = 40 * 60_000 } = {}) {
  const started = Date.now();
  const info = await probeVideo(inputPath);
  const done = (path, mode) => ({ path, mode, ms: Date.now() - started });

  // الجانب الأقصر — الفيديو الطولي عرضه هو الأقصر.
  const shortSide = info ? Math.min(info.width, info.height) : 0;
  const browserSafeVideo = info?.codec === "h264";
  const browserSafeAudio = !info?.audioCodec || ["aac", "mp3"].includes(info.audioCodec);

  // (١) جاهز أصلاً: نفس الترميز والدقة المطلوبة، والامتداد mp4 → لا شي يُعمل.
  if (browserSafeVideo && browserSafeAudio && shortSide <= TARGET_SHORT_SIDE && inputPath.endsWith(".mp4")) {
    return done(inputPath, "as-is");
  }

  // (٢) إعادة تغليف: الفيديو صالح للمتصفح وبالدقة المطلوبة — ننسخ الفيديو كما
  //     هو ونضغط الصوت فقط لو احتاج. ثوانٍ بدل دقائق.
  if (browserSafeVideo && shortSide > 0 && shortSide <= TARGET_SHORT_SIDE) {
    const acodec = browserSafeAudio ? "copy" : "aac";
    try {
      await execAsync(
        `"${FFMPEG}" -y -i "${inputPath}" -c:v copy -c:a ${acodec} -movflags +faststart "${outputPath}"`,
        { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }
      );
      return done(outputPath, "remux");
    } catch (e) {
      console.warn("[normalize] فشل إعادة التغليف، ننتقل للترميز:", e.message?.slice(0, 200));
    }
  }

  // (٣) ترميز: تصغير لـ1080p على الجانب الأقصر (بلا تكبير لو أصغر) + عتاد إن وُجد.
  //     الصيغة تتعامل مع الأفقي والطولي معاً بلا افتراض اتجاه.
  const scale =
    `scale='if(gt(iw,ih),-2,min(${TARGET_SHORT_SIDE},iw))':'if(gt(iw,ih),min(${TARGET_SHORT_SIDE},ih),-2)'`;
  const hw = await hasVideotoolbox();
  const vArgs = hw
    ? `-c:v h264_videotoolbox -b:v 10M`
    : `-c:v libx264 -preset veryfast -crf 23`;
  try {
    await execAsync(
      `"${FFMPEG}" -y -i "${inputPath}" -vf "${scale}" ${vArgs} -c:a aac -movflags +faststart "${outputPath}"`,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }
    );
    return done(outputPath, hw ? "encode-hw" : "encode-sw");
  } catch (e) {
    console.error("[normalize] فشل الترميز:", e.message?.slice(0, 300));
    return done(inputPath, "failed");   // نُبقي الأصل — أفضل من لا شي
  }
}
