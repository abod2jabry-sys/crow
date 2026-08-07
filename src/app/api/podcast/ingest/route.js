// استقبال بودكاست + بدء المعالجة بالخلفية (P1.3).
//
// المدخل: { url }  (رابط يوتيوب/درايف/أي ما يدعمه yt-dlp)
//      أو multipart فيه ملف (رفع مباشر).
// التدفّق (خلفية، بلا await، مع progress.json):
//   ١. تحميل/استخراج الصوت فقط (توفير مساحة — لا ننزّل الفيديو هنا)
//   ٢. تفريغ Groq Whisper Turbo (+ تقسيم تلقائي لبودكاست طويل)
//   ٣. Claude يختار ٥ مقاطع → clips.json
// يرجّع { podcastId } فوراً، والعميل يلفّ على /api/podcast/progress.
//
// التخزين: projects/podcasts/<podcastId>/  (audio.m4a + transcript.json +
// clips.json + meta.json + progress.json + [source.<ext> للملف المرفوع]).

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { getSessionUser } from "@/lib/auth";
import { chargeOrDeny } from "@/lib/charge-server";
import { safeMediaExt, ALLOWED_VIDEO_EXT } from "@/lib/upload-safety";
import { mkdir, writeFile, readFile, unlink } from "fs/promises";
import { existsSync, createWriteStream } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";
import { exec } from "child_process";
import { promisify } from "util";
import { transcribeAudio, selectClips } from "@/lib/podcast";

const execAsync = promisify(exec);
export const dynamic = "force-dynamic";
export const maxDuration = 60; // يرجّع بسرعة؛ العمل الثقيل بالخلفية

const YTDLP = join(process.env.HOME || "", ".local", "bin", "yt-dlp");
const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const FFMPEG = join(ffmpegStaticDir, "ffmpeg");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };
const run = (cmd, opts = {}) => execAsync(cmd, { env: ENV, maxBuffer: 64 * 1024 * 1024, ...opts });

function podcastDir(id) {
  return join(PROJECTS_ROOT, "podcasts", String(id));
}

async function setProgress(id, progress, status, extra = {}) {
  try {
    await writeFile(join(podcastDir(id), "progress.json"),
      JSON.stringify({ progress, status, ...extra }, null, 2));
  } catch {}
}

// المعالجة الكاملة بالخلفية — تكتب progress في كل مرحلة.
async function processIngest(id, { url, sourcePath, fileName }) {
  const dir = podcastDir(id);
  const audioPath = join(dir, "audio.m4a");
  try {
    // ───── ١. الصوت ─────
    await setProgress(id, 8, "processing", { stage: "audio", label: "جلب الصوت" });
    if (url) {
      // الصوت فقط (ما ننزّل الفيديو إطلاقاً — توفير مساحة). تسريعات:
      //  -N 8           : تحميل أجزاء متوازية (يوتيوب DASH) — أسرع بكثير.
      //  postprocessor  : استخراج 16kHz مونو مباشرة — ملف صغير (يكفي Whisper)
      //                   فيتسرّع الرفع لـ Groq والتقسيم لاحقاً.
      await run(
        `"${YTDLP}" --no-warnings --ffmpeg-location "${FFMPEG}" -N 8 ` +
        `-f bestaudio/best -x --audio-format m4a ` +
        `--postprocessor-args "ffmpeg:-ac 1 -ar 16000 -b:a 48k" ` +
        `-o "${join(dir, "audio.%(ext)s")}" "${url}"`,
        { timeout: 1000 * 60 * 15 }
      );
    } else {
      // ملف مرفوع: نستخرج صوته فقط للتفريغ (16kHz مونو — أسرع وأصغر).
      await run(`"${FFMPEG}" -y -i "${sourcePath}" -vn -ac 1 -ar 16000 -c:a aac -b:a 48k "${audioPath}"`,
        { timeout: 1000 * 60 * 10 });
    }
    if (!existsSync(audioPath)) throw new Error("فشل الحصول على الصوت");

    // ───── ٢. التفريغ ─────
    await setProgress(id, 30, "processing", { stage: "transcribe", label: "تفريغ صوتي (Groq)" });
    const groqKey = process.env.GROQ_API_KEY;
    const transcript = await transcribeAudio(audioPath, { groqKey });
    if (!transcript.segments?.length) throw new Error("التفريغ رجع فاضي");
    await writeFile(join(dir, "transcript.json"), JSON.stringify(transcript, null, 2));

    // ───── ٣. اختيار المقاطع ─────
    await setProgress(id, 70, "processing", { stage: "select", label: "اختيار أقوى ٥ مقاطع (Claude)" });
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf-8"));
    const clips = await selectClips(transcript, { topicHint: meta.title || "" });
    await writeFile(join(dir, "clips.json"), JSON.stringify(clips, null, 2));

    meta.clipsCount = clips.length;
    meta.durationSec = transcript.segments[transcript.segments.length - 1]?.end || 0;
    meta.status = "ready";
    await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));

    await setProgress(id, 100, "ready", { stage: "done", label: "جاهز", clipsCount: clips.length });
  } catch (err) {
    console.error("[podcast ingest]", err);
    await setProgress(id, 0, "failed", { error: err.message });
  }
}

export async function POST(request) {
  try {
    const contentType = request.headers.get("content-type") || "";
    const id = uuidv4().split("-")[0];
    // خصم كردت تحليل الحلقة على السيرفر (تنزيل + تفريغ + Claude) — كان مجاناً
    // لمن يستدعي المسار مباشرة.
    const denied = chargeOrDeny(request, "podcastAnalyze", id);
    if (denied) return denied;

    const dir = podcastDir(id);
    await mkdir(dir, { recursive: true });

    let url = null, sourcePath = null, fileName = null, title = null;

    if (contentType.includes("application/json")) {
      const body = await request.json();
      url = (body.url || "").trim();
      title = body.title || "";
      if (!url) return NextResponse.json({ error: "رابط مطلوب" }, { status: 400 });
      if (!/^https?:\/\//i.test(url)) return NextResponse.json({ error: "رابط غير صالح" }, { status: 400 });
    } else if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!file) return NextResponse.json({ error: "ملف مطلوب" }, { status: 400 });
      fileName = file.name || "podcast.mp4";
      title = fileName;
      // الامتداد من اسم ملف العميل — يُعقَّم قبل بناء المسار وأوامر ffmpeg/yt-dlp.
      const ext = safeMediaExt(fileName, "mp4", [...ALLOWED_VIDEO_EXT, "mp3", "m4a", "wav", "aac", "ogg"]);
      sourcePath = join(dir, `source.${ext}`);
      // كتابة الملف المرفوع للقرص (stream).
      const ws = createWriteStream(sourcePath);
      const reader = file.stream().getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ws.write(Buffer.from(value));
      }
      ws.end();
      await new Promise((res) => ws.on("finish", res));
    } else {
      return NextResponse.json({ error: "نوع الطلب غير مدعوم" }, { status: 400 });
    }

    const meta = {
      id, ownerId: getSessionUser(request)?.id || null, type: url ? "url" : "file",
      url: url || null, sourcePath: sourcePath || null, fileName: fileName || null,
      title: title || "", createdAt: new Date().toISOString(), status: "processing",
    };
    await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));
    await setProgress(id, 3, "processing", { stage: "queued", label: "بدء المعالجة" });

    // تشغيل المعالجة بالخلفية (سيرفر Node دائم — العمل يكمل بعد الرد).
    processIngest(id, { url, sourcePath, fileName });

    return NextResponse.json({ podcastId: id });
  } catch (err) {
    console.error("[podcast ingest] fatal", err);
    return serverError("podcast/ingest", err);
  }
}
