// قص مقطع + تحويل طولي 9:16 + إنشاء مشروع (P1.4).
//
// المدخل: { podcastId, clipId, mode?, action? }
//   action="editor" (افتراضي): ينشئ مشروعاً عادياً ويرجّع { projectId } →
//          العميل يروح /processing/<projectId> فيكمل المسار الحالي.
//   action="download": يرجّع ملف 9:16 مباشرة (attachment) بلا إنشاء مشروع.
//
// التدفّق:
//   ١. جلب فيديو المقطع فقط: yt-dlp --download-sections (رابط) أو ffmpeg cut (ملف).
//   ٢. كشف الوجه الثابت (detectFaces) → مركز أفقي للمتحدث.
//   ٣. crop ثابت 9:16 متمركز على الوجه (libx264 crf18) — بلا GPU.
//   ٤. (editor) إنشاء projects/<projectId>/ + input.mp4 + meta.json (نمط upload).

import { NextResponse } from "next/server";
import { mkdir, writeFile, readFile, unlink, stat } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";
import { exec } from "child_process";
import { promisify } from "util";
import { detectActiveSpeaker, computeCropWindow, buildCropXExpr, fmtTime } from "@/lib/podcast";

const execAsync = promisify(exec);
export const dynamic = "force-dynamic";
export const maxDuration = 600;

const YTDLP = join(process.env.HOME || "", ".local", "bin", "yt-dlp");
const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const FFMPEG = join(ffmpegStaticDir, "ffmpeg");
const ffprobeDir = join(process.cwd(), "node_modules", "@ffprobe-installer",
  process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64" : `${process.platform}-${process.arch}`);
const EXTRA_PATH = `${ffmpegStaticDir}:${ffprobeDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };
const run = (cmd, opts = {}) => execAsync(cmd, { env: ENV, maxBuffer: 64 * 1024 * 1024, ...opts });

const podcastDir = (id) => join(process.cwd(), "projects", "podcasts", String(id));
const ALLOWED_MODES = ["ai", "split-broll", "broll-only"];

export async function POST(request) {
  try {
    const { podcastId, clipId, mode: reqMode, action = "editor" } = await request.json();
    if (!podcastId || !clipId) {
      return NextResponse.json({ error: "podcastId و clipId مطلوبين" }, { status: 400 });
    }
    const mode = ALLOWED_MODES.includes(reqMode) ? reqMode : "ai";
    const pdir = podcastDir(podcastId);
    const meta = JSON.parse(await readFile(join(pdir, "meta.json"), "utf-8"));
    const clips = JSON.parse(await readFile(join(pdir, "clips.json"), "utf-8"));
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return NextResponse.json({ error: "المقطع غير موجود" }, { status: 404 });

    const startSec = clip.startSec;
    const endSec = clip.endSec;
    const dur = +(endSec - startSec).toFixed(2);

    // ───── ١. جلب فيديو المقطع فقط (أفقي) ─────
    const rawSeg = join(pdir, `seg_${clipId}.mp4`);
    if (existsSync(rawSeg)) await unlink(rawSeg).catch(() => {});
    if (meta.type === "url") {
      // ننزّل **هذا المقطع فقط** — لا الحلقة كاملة (توفير مساحة، طلب الـ spec).
      const section = `*${fmtTime(startSec)}-${fmtTime(endSec)}`;
      const tmpl = join(pdir, `seg_${clipId}.%(ext)s`);
      await run(
        `"${YTDLP}" --no-warnings --ffmpeg-location "${FFMPEG}" ` +
        `--download-sections "${section}" --force-keyframes-at-cuts ` +
        `-f "bestvideo[height<=1080]+bestaudio/best[height<=1080]" ` +
        `--recode-video mp4 -o "${tmpl}" "${meta.url}"`,
        { timeout: 1000 * 60 * 10 }
      );
      if (!existsSync(rawSeg)) {
        // بعض الصيغ تخرج بامتداد مختلف — ابحث عن أي seg_<clipId>.*
        const alt = join(pdir, `seg_${clipId}.mkv`);
        if (existsSync(alt)) await run(`"${FFMPEG}" -y -i "${alt}" -c copy "${rawSeg}"`).catch(async () => {
          await run(`"${FFMPEG}" -y -i "${alt}" -c:v libx264 -c:a aac "${rawSeg}"`);
        });
      }
    } else {
      // ملف مرفوع: قص بـ ffmpeg من المصدر المحفوظ.
      const src = meta.sourcePath;
      if (!src || !existsSync(src)) return NextResponse.json({ error: "ملف المصدر غير موجود" }, { status: 400 });
      await run(
        `"${FFMPEG}" -y -ss ${startSec} -i "${src}" -t ${dur} ` +
        `-c:v libx264 -preset fast -crf 18 -c:a aac -b:a 192k "${rawSeg}"`,
        { timeout: 1000 * 60 * 10 }
      );
    }
    if (!existsSync(rawSeg)) throw new Error("فشل جلب فيديو المقطع");

    // أبعاد المقطع الفعلية.
    const { stdout: dimOut } = await run(`ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "${rawSeg}"`);
    const [srcW, srcH] = dimOut.trim().split(",").map((n) => parseInt(n, 10));

    // ───── ٢. كشف المتكلم النشط → مركز أفقي (ثابت) أو خط تبديل ─────
    let faceCenterX = 0.5;
    let speakerSegments = []; // [{start,end,centerX}] — فاضي = شخص واحد/ثابت
    if (srcW > srcH) { // أفقي → نحتاج reframe
      const det = await detectActiveSpeaker(rawSeg, 24);
      if (det.faces?.length) {
        const main = det.faces.reduce((a, b) => (b.count > a.count ? b : a));
        faceCenterX = main.centerX; // المتحدث الرئيسي (للقص الثابت/الافتراضي)
      }
      // وجهان+ وخط تبديل موجود → الكادر يلاحق المتكلم (طلب المستخدم).
      if (det.segments?.length > 1) speakerSegments = det.segments;
    }

    // ───── ٣. القص الطولي 9:16 ─────
    const verticalPath = join(pdir, `vertical_${clipId}.mp4`);
    if (existsSync(verticalPath)) await unlink(verticalPath).catch(() => {});
    if (srcW > srcH) {
      const dyn = speakerSegments.length ? buildCropXExpr(srcW, srcH, speakerSegments) : null;
      if (dyn) {
        // قص ديناميكي: x كدالة زمن يقفز لوجه المتكلم (تبديل لحظي). encode واحد.
        await run(
          `"${FFMPEG}" -y -i "${rawSeg}" -vf "crop=${dyn.cropW}:${dyn.h}:x='${dyn.xExpr}':y=0" ` +
          `-c:v libx264 -preset fast -crf 18 -c:a aac -b:a 192k -movflags +faststart "${verticalPath}"`,
          { timeout: 1000 * 60 * 10 }
        );
      } else {
        // قص ثابت متمركز على المتحدث (شخص واحد — سلوك المرحلة ١).
        const { x, w, h } = computeCropWindow(srcW, srcH, faceCenterX);
        await run(
          `"${FFMPEG}" -y -i "${rawSeg}" -vf "crop=${w}:${h}:${x}:0" ` +
          `-c:v libx264 -preset fast -crf 18 -c:a aac -b:a 192k -movflags +faststart "${verticalPath}"`,
          { timeout: 1000 * 60 * 10 }
        );
      }
    } else {
      // المصدر طولي/مربع أصلاً — انسخه كما هو (لا reframe).
      await run(`"${FFMPEG}" -y -i "${rawSeg}" -c copy -movflags +faststart "${verticalPath}"`)
        .catch(async () => { await run(`"${FFMPEG}" -y -i "${rawSeg}" -c:v libx264 -crf 18 -c:a aac "${verticalPath}"`); });
    }
    if (!existsSync(verticalPath)) throw new Error("فشل التحويل الطولي");
    await unlink(rawSeg).catch(() => {});

    // ───── action=download: أرجع الملف مباشرة ─────
    if (action === "download") {
      const buf = await readFile(verticalPath);
      const safeName = (clip.title || "clip").replace(/[^؀-ۿa-zA-Z0-9]+/g, "_").slice(0, 40);
      return new NextResponse(buf, {
        headers: {
          "Content-Type": "video/mp4",
          "Content-Disposition": `attachment; filename="${safeName}_9x16.mp4"`,
        },
      });
    }

    // ───── action=editor: إنشاء مشروع عادي (نمط upload/route.js) ─────
    const projectId = uuidv4().split("-")[0];
    const projectDir = join(process.cwd(), "projects", projectId);
    await mkdir(projectDir, { recursive: true });
    const inputPath = join(projectDir, "input.mp4");
    await run(`"${FFMPEG}" -y -i "${verticalPath}" -c copy -movflags +faststart "${inputPath}"`)
      .catch(async () => { await run(`"${FFMPEG}" -y -i "${verticalPath}" -c:v libx264 -crf 18 -c:a aac "${inputPath}"`); });
    const st = await stat(inputPath);

    const fileName = `${(clip.title || "مقطع بودكاست").slice(0, 60)}.mp4`;
    const projMeta = {
      id: projectId,
      fileName,
      fileSize: st.size,
      inputPath,
      inputExt: "mp4",
      createdAt: new Date().toISOString(),
      status: "uploaded",
      currentStep: 0,
      mode,
      // أثر المصدر (للمرجع/التنظيف لاحقاً).
      source: { kind: "podcast", podcastId, clipId, startSec, endSec, title: clip.title, hook: clip.hook },
    };
    await writeFile(join(projectDir, "meta.json"), JSON.stringify(projMeta, null, 2));
    await unlink(verticalPath).catch(() => {});

    return NextResponse.json({ projectId, fileName });
  } catch (err) {
    console.error("[podcast clip]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
