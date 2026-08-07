import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { denyIfNotOwner } from "@/lib/ownership";
import { renderToken } from "@/lib/internal-key";
import { activeInputPath } from "@/lib/enhanced-audio";
import { readFile, stat } from "fs/promises";
import { join } from "path";
import { existsSync, createReadStream, statSync } from "fs";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  const type = searchParams.get("type") || "input";

  if (!projectId) {
    return NextResponse.json({ error: "مطلوب معرف المشروع" }, { status: 400 });
  }

  const projectDir = join(/*turbopackIgnore: true*/ PROJECTS_ROOT, projectId);
  const metaPath = join(projectDir, "meta.json");

  if (!existsSync(metaPath)) {
    return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
  }

  // توكن الرندر (Puppeteer) يفتح وسائط مشروعه فقط؛ غيره لازم مالك/أدمن.
  const rt = searchParams.get("rt");
  if (!(rt && rt === renderToken(projectId))) {
    const denied = await denyIfNotOwner(NextResponse, request, projectId);
    if (denied) return denied;
  }

  const meta = JSON.parse(await readFile(metaPath, "utf-8"));
  let filePath;

  if (type === "file") {
    const filename = searchParams.get("filename");
    if (!filename || filename.includes("..")) {
        return NextResponse.json({ error: "ملف غير صالح" }, { status: 400 });
    }
    filePath = join(projectDir, filename);
  } else if (type === "audiotrack") {
    const filename = searchParams.get("filename");
    if (!filename || filename.includes("..")) {
        return NextResponse.json({ error: "ملف غير صالح" }, { status: 400 });
    }
    filePath = join(projectDir, "audio-tracks", filename);
  } else {
    // زر «تحسين الصوت» يبدّل مصدر المعاينة بين الأصل والنسخة المحسّنة —
    // فيسمع المستخدم الفرق من الفيديو نفسه بدل مشغّل مقارنة منفصل.
    filePath = activeInputPath(projectDir, meta);
  }

  if (!existsSync(filePath)) {
    return NextResponse.json({ error: "الملف غير موجود" }, { status: 404 });
  }

  const ext = filePath.split('.').pop()?.toLowerCase();
  // ملفات الصوت (audio.wav / enhanced_audio.wav) تُطلب عبر type=file لمقارنة
  // «قبل/بعد» في لوحة التأثيرات — بلا نوع صحيح المتصفح يرفض تشغيلها.
  const AUDIO_TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac' };
  let contentType = AUDIO_TYPES[ext] || (ext === 'mov' ? 'video/mp4' : ext === 'webm' ? 'video/webm' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : ext === 'html' ? 'text/html; charset=utf-8' : 'video/mp4');
  if (type === "audiotrack") {
    contentType = ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : ext === 'm4a' ? 'audio/mp4' : ext === 'ogg' ? 'audio/ogg' : 'audio/mpeg';
  }

  const baseHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
    "Cache-Control": "public, max-age=3600",
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
  };

  const fileSize = statSync(filePath).size;
  const range = request.headers.get("range");

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 2 * 1024 * 1024 - 1, fileSize - 1);
    const chunkSize = end - start + 1;

    // Use streaming read for range requests. Guard every controller call
    // with a `closed` flag — the browser frequently aborts video range
    // requests (seek, scrub, end-of-buffer) and the underlying file stream
    // keeps flushing data after we've already closed the controller. Without
    // the guard those late writes throw "Controller is already closed" as
    // an uncaughtException and pollute the dev log.
    const stream = createReadStream(filePath, { start, end });
    const readable = new ReadableStream({
      start(controller) {
        let closed = false;
        const safeClose = () => { if (!closed) { closed = true; try { controller.close(); } catch {} } };
        const safeEnqueue = (chunk) => { if (!closed) { try { controller.enqueue(chunk); } catch { closed = true; } } };
        const safeError = (err) => { if (!closed) { closed = true; try { controller.error(err); } catch {} } };
        stream.on("data", safeEnqueue);
        stream.on("end", safeClose);
        stream.on("error", safeError);
      },
      cancel() {
        // Browser aborted — destroy the file stream so it stops emitting.
        try { stream.destroy(); } catch {}
      },
    });

    return new Response(readable, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": chunkSize.toString(),
      },
    });
  }

  // For small files (< 5MB), read into memory; for large files, stream
  if (fileSize < 5 * 1024 * 1024) {
    const fileBuffer = await readFile(filePath);
    return new Response(fileBuffer, {
      headers: {
        ...baseHeaders,
        "Content-Length": fileSize.toString(),
      },
    });
  }

  // Stream large files. Same guard pattern as the range branch above —
  // browser aborts must not throw uncaughtExceptions.
  const stream = createReadStream(filePath);
  const readable = new ReadableStream({
    start(controller) {
      let closed = false;
      const safeClose = () => { if (!closed) { closed = true; try { controller.close(); } catch {} } };
      const safeEnqueue = (chunk) => { if (!closed) { try { controller.enqueue(chunk); } catch { closed = true; } } };
      const safeError = (err) => { if (!closed) { closed = true; try { controller.error(err); } catch {} } };
      stream.on("data", safeEnqueue);
      stream.on("end", safeClose);
      stream.on("error", safeError);
    },
    cancel() { try { stream.destroy(); } catch {} },
  });

  return new Response(readable, {
    headers: {
      ...baseHeaders,
      "Content-Length": fileSize.toString(),
    },
  });
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Range, Content-Type",
    },
  });
}
