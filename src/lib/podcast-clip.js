// عمليات قص المقطع + التحويل الطولي (مشتركة بين reframe و clip routes) — P3.
// كلها ffmpeg/yt-dlp على CPU. لا مفاتيح، لا منطق واجهة.

import { existsSync } from "fs";
import { unlink } from "fs/promises";
import { join } from "path";
import { exec } from "child_process";
import { promisify } from "util";
import { detectActiveSpeaker, computeCropWindow, buildCropXExpr, fmtTime, probeDuration } from "@/lib/podcast";

const execAsync = promisify(exec);
const YTDLP = join(process.env.HOME || "", ".local", "bin", "yt-dlp");
const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const FFMPEG = join(ffmpegStaticDir, "ffmpeg");
const ffprobeDir = join(process.cwd(), "node_modules", "@ffprobe-installer",
  process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64" : `${process.platform}-${process.arch}`);
const EXTRA_PATH = `${ffmpegStaticDir}:${ffprobeDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };
const run = (cmd, opts = {}) => execAsync(cmd, { env: ENV, maxBuffer: 64 * 1024 * 1024, ...opts });

export { FFMPEG, run };

// أبعاد فيديو [w,h].
export async function probeDims(path) {
  const { stdout } = await run(`ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "${path}"`);
  const [w, h] = stdout.trim().split(",").map((n) => parseInt(n, 10));
  return [w || 0, h || 0];
}

// يضمن وجود المقطع الخام الأفقي (seg_<clipId>.mp4) — ينزّله/يقصّه لو ناقص.
// يبقيه للقرص لإعادة التأطير عند الضبط بلا إعادة تنزيل.
export async function ensureRawSegment(pdir, meta, clip) {
  const rawSeg = join(pdir, `seg_${clip.id}.mp4`);
  if (existsSync(rawSeg)) return rawSeg;
  const startSec = clip.startSec, endSec = clip.endSec, dur = +(endSec - startSec).toFixed(2);
  if (meta.type === "url") {
    // ⚠️ ممنوع `--force-keyframes-at-cuts`: يجعل ffmpeg يطلب من يوتيوب بجلسة
    // منفصلة فيرفضها (HTTP 403). بدونه يستخدم yt-dlp منزّله الأصلي (يمرّ).
    // المقابل: يبدأ من أقرب keyframe قبل البداية فتزيد المدة — نقصّ الزيادة
    // بدقة لاحقاً (الزيادة كلها بالبداية، والنهاية مضبوطة).
    const section = `*${fmtTime(startSec)}-${fmtTime(endSec)}`;
    const overPath = join(pdir, `over_${clip.id}.mp4`);
    if (existsSync(overPath)) await unlink(overPath).catch(() => {});
    const base =
      `"${YTDLP}" --no-warnings --ffmpeg-location "${FFMPEG}" -N 8 ` +
      `--download-sections "${section}" ` +
      `-f "bestvideo[height<=1080]+bestaudio/best[height<=1080]" ` +
      `--merge-output-format mp4 -o "${join(pdir, `over_${clip.id}.%(ext)s`)}"`;
    try {
      await run(`${base} "${meta.url}"`, { timeout: 1000 * 60 * 10 });
    } catch (e1) {
      // فشل (قد يحتاج تسجيل دخول/تقييد عمر) → أعد بكوكيز متصفح Chrome.
      await run(`${base} --cookies-from-browser chrome "${meta.url}"`, { timeout: 1000 * 60 * 10 });
    }
    if (!existsSync(overPath)) throw new Error("فشل تحميل المقطع من يوتيوب");
    // قصّ زيادة الـ keyframe في البداية بدقة: الزيادة = المدة المحمّلة − المطلوبة.
    const D = await probeDuration(overPath);
    const lead = Math.max(0, D - dur);
    await run(
      `"${FFMPEG}" -y -ss ${lead.toFixed(3)} -i "${overPath}" -t ${dur} ` +
      `-c:v libx264 -preset fast -crf 18 -c:a aac -b:a 192k -movflags +faststart "${rawSeg}"`,
      { timeout: 1000 * 60 * 10 }
    );
    await unlink(overPath).catch(() => {});
  } else {
    const src = meta.sourcePath;
    if (!src || !existsSync(src)) throw new Error("ملف المصدر غير موجود");
    await run(
      `"${FFMPEG}" -y -ss ${startSec} -i "${src}" -t ${dur} ` +
      `-c:v libx264 -preset fast -crf 18 -c:a aac -b:a 192k "${rawSeg}"`,
      { timeout: 1000 * 60 * 10 }
    );
  }
  if (!existsSync(rawSeg)) throw new Error("فشل جلب فيديو المقطع");
  return rawSeg;
}

// يكتشف المتكلم النشط على المقطع الخام → { srcW, srcH, faces, segments, mainCenterX }.
// segments فاضية = شخص واحد/ثابت.
export async function analyzeReframe(rawSeg) {
  const [srcW, srcH] = await probeDims(rawSeg);
  if (srcW <= srcH) return { srcW, srcH, faces: [], segments: [], mainCenterX: 0.5, vertical: true };
  const det = await detectActiveSpeaker(rawSeg, 24);
  let mainCenterX = 0.5;
  if (det.faces?.length) {
    const main = det.faces.reduce((a, b) => (b.count > a.count ? b : a));
    mainCenterX = main.centerX;
  }
  const segments = det.segments?.length > 1 ? det.segments : [];
  return { srcW, srcH, faces: det.faces || [], segments, mainCenterX, vertical: false };
}

// يبني المقطع الطولي 9:16 من الخام:
//   - segments موجودة → قص ديناميكي يلاحق المتكلم (تعبير زمني).
//   - وإلا → قص ثابت على mainCenterX (شخص واحد).
//   - hq=true → جودة أعلى (crf 16 + preset slow).
// المصدر طولي أصلاً → نسخ كما هو.
export async function buildReframed(rawSeg, outPath, { srcW, srcH, segments, mainCenterX = 0.5, hq = false } = {}) {
  if (existsSync(outPath)) await unlink(outPath).catch(() => {});
  const crf = hq ? 16 : 18;
  const preset = hq ? "slow" : "fast";
  const audio = hq ? "-c:a aac -b:a 256k" : "-c:a aac -b:a 192k";
  if (srcW > srcH) {
    const dyn = segments?.length ? buildCropXExpr(srcW, srcH, segments) : null;
    if (dyn) {
      await run(
        `"${FFMPEG}" -y -i "${rawSeg}" -vf "crop=${dyn.cropW}:${dyn.h}:x='${dyn.xExpr}':y=0" ` +
        `-c:v libx264 -preset ${preset} -crf ${crf} ${audio} -movflags +faststart "${outPath}"`,
        { timeout: 1000 * 60 * 12 }
      );
    } else {
      const { x, w, h } = computeCropWindow(srcW, srcH, mainCenterX);
      await run(
        `"${FFMPEG}" -y -i "${rawSeg}" -vf "crop=${w}:${h}:${x}:0" ` +
        `-c:v libx264 -preset ${preset} -crf ${crf} ${audio} -movflags +faststart "${outPath}"`,
        { timeout: 1000 * 60 * 12 }
      );
    }
  } else {
    await run(`"${FFMPEG}" -y -i "${rawSeg}" -c copy -movflags +faststart "${outPath}"`)
      .catch(async () => { await run(`"${FFMPEG}" -y -i "${rawSeg}" -c:v libx264 -crf ${crf} ${audio} "${outPath}"`); });
  }
  if (!existsSync(outPath)) throw new Error("فشل التحويل الطولي");
  return outPath;
}
