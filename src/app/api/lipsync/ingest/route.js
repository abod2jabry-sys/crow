// استقبال صوت + فيديو + بدء توليد اللبسنق بالخلفية.
// المدخل: multipart { audio, video }.
// التدفّق (خلفية، بلا await، مع progress.json):
//   ١. تجهيز الميديا (تطبيع + مطابقة المدّة) عبر prepareMedia.
//   ٢. رفع لـ fal + استدعاء latentsync + تنزيل النتيجة عبر runLatentSync.
// يرجّع { lipsyncId } فوراً، والعميل يلفّ على /api/lipsync/progress.
// التخزين: projects/lipsync/<id>/.

import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { mkdir, writeFile, readFile, unlink } from "fs/promises";
import { createWriteStream, existsSync } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";
import { prepareMedia, runLatentSync, probeDuration } from "@/lib/lipsync";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // يرجّع بسرعة؛ العمل الثقيل بالخلفية

function lipsyncDir(id) {
  return join(process.cwd(), "projects", "lipsync", String(id));
}

async function setProgress(id, progress, status, extra = {}) {
  try {
    await writeFile(
      join(lipsyncDir(id), "progress.json"),
      JSON.stringify({ progress, status, ...extra }, null, 2)
    );
  } catch {}
}

async function saveUpload(file, destPath) {
  const ws = createWriteStream(destPath);
  const reader = file.stream().getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    ws.write(Buffer.from(value));
  }
  ws.end();
  await new Promise((res) => ws.on("finish", res));
}

// المعالجة الكاملة بالخلفية — تكتب progress في كل مرحلة.
async function processLipsync(id, { audioRawPath, videoRawPath }) {
  const dir = lipsyncDir(id);
  try {
    await setProgress(id, 12, "processing", { label: "تجهيز الميديا" });
    const { preparedVideoPath, preparedAudioPath, audioDuration } =
      await prepareMedia(dir, { audioPath: audioRawPath, videoPath: videoRawPath });

    // حرّر الملفات الخام فوراً (المصدر قد يكون بالجيجابايت) — ما نحتاجها بعد التجهيز.
    for (const p of [audioRawPath, videoRawPath]) { try { await unlink(p); } catch {} }

    const resultPath = await runLatentSync(dir, {
      videoPath: preparedVideoPath,
      audioPath: preparedAudioPath,
      onProgress: (progress, label) => setProgress(id, progress, "processing", { label }),
    });
    if (!existsSync(resultPath)) throw new Error("لم تُنتج نتيجة لبسنق");

    // تنظيف الوسيطة بعد النجاح — نبقي result.mp4 + meta + progress فقط.
    for (const p of [preparedVideoPath, preparedAudioPath]) { try { await unlink(p); } catch {} }

    let meta = {};
    try { meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf-8")); } catch {}
    meta.status = "ready";
    meta.audioDuration = audioDuration;
    meta.resultDuration = await probeDuration(resultPath);
    await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));

    await setProgress(id, 100, "ready", { label: "جاهز" });
  } catch (err) {
    console.error("[lipsync ingest]", err);
    await setProgress(id, 0, "failed", { error: err.message });
  }
}

export async function POST(request) {
  try {
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.includes("multipart/form-data")) {
      return NextResponse.json({ error: "نوع الطلب غير مدعوم" }, { status: 400 });
    }
    const form = await request.formData();
    const audio = form.get("audio");
    const video = form.get("video");
    if (!audio) return NextResponse.json({ error: "الصوت مطلوب" }, { status: 400 });
    if (!video) return NextResponse.json({ error: "الفيديو مطلوب" }, { status: 400 });

    const id = uuidv4().split("-")[0];
    const dir = lipsyncDir(id);
    await mkdir(dir, { recursive: true });

    const audioExt = ((audio.name || "audio.mp3").split(".").pop() || "mp3").toLowerCase();
    const videoExt = ((video.name || "video.mp4").split(".").pop() || "mp4").toLowerCase();
    const audioRawPath = join(dir, `audio_raw.${audioExt}`);
    const videoRawPath = join(dir, `source_video.${videoExt}`);
    await saveUpload(audio, audioRawPath);
    await saveUpload(video, videoRawPath);

    const meta = {
      id,
      ownerId: getSessionUser(request)?.id || null,
      createdAt: new Date().toISOString(),
      status: "processing",
      audioName: audio.name || null,
      videoName: video.name || null,
    };
    await writeFile(join(dir, "meta.json"), JSON.stringify(meta, null, 2));
    await setProgress(id, 3, "processing", { label: "بدء المعالجة" });

    // تشغيل بالخلفية (سيرفر Node دائم — العمل يكمل بعد الرد).
    processLipsync(id, { audioRawPath, videoRawPath });

    return NextResponse.json({ lipsyncId: id });
  } catch (err) {
    console.error("[lipsync ingest] fatal", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
