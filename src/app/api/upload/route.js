import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { safeVideoExt, safeDisplayName } from "@/lib/upload-safety";
import { normalizeToMp4 } from "@/lib/video-normalize";
import { writeFile, mkdir, rename, unlink } from "fs/promises";
import { existsSync, createWriteStream } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";
import { exec } from "child_process";
import { promisify } from "util";
const execAsync = promisify(exec);

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

export const dynamic = "force-dynamic";
export const maxDuration = 600; // 10 min for large files

export async function POST(request) {
  try {
    const contentType = request.headers.get("content-type") || "";
    const contentLength = parseInt(request.headers.get("content-length") || "0");
    // نمط التحرير يُمرّر كـ query param (?mode=) لأن الـ body multipart يُحلّل يدوياً.
    const ALLOWED_MODES = ["ai", "split-broll", "broll-only", "split-motion"];
    const reqMode = new URL(request.url).searchParams.get("mode");
    const mode = ALLOWED_MODES.includes(reqMode) ? reqMode : "ai";
    console.log(`[Upload] Starting... Content-Length: ${(contentLength / 1024 / 1024).toFixed(0)}MB`);

    // هذا المسار يحمّل الجسم **كاملاً في الرام** (Buffer.concat) — واجهة الرفع
    // ما ترسل له إلا الملفات الصغيرة (>8MB تروح لـ/api/upload-chunked)، لكن
    // بلا سقف صريح يقدر أي عميل يرسل ملفاً بحجم جيجات فيوقع السيرفر بنفاد رام.
    const MAX_DIRECT_UPLOAD = 128 * 1024 * 1024; // 128MB — أكبر بكثير من قطعة الواجهة
    if (contentLength > MAX_DIRECT_UPLOAD) {
      return NextResponse.json(
        { error: "الملف كبير — حدّث الصفحة وأعد الرفع (الرفع المجزّأ يتكفّل بالملفات الكبيرة)." },
        { status: 413 }
      );
    }

    const projectId = uuidv4().split("-")[0];
    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(PROJECTS_ROOT)) {
      await mkdir(PROJECTS_ROOT, { recursive: true });
    }
    await mkdir(projectDir, { recursive: true });

    let fileName = "input.mp4";
    let fileSize = 0;
    let inputPath;

    if (contentType.includes("multipart/form-data")) {
      // Stream multipart body to disk
      const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^\s;]+))/);
      const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2]) : null;

      if (!boundary || !request.body) {
        return NextResponse.json({ error: "Invalid multipart request" }, { status: 400 });
      }

      // Read body as stream and write file part directly to disk
      const reader = request.body.getReader();
      const chunks = [];
      let totalSize = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        totalSize += value.length;
        // Log progress for large files
        if (totalSize % (50 * 1024 * 1024) < value.length) {
          console.log(`[Upload] Received ${(totalSize / 1024 / 1024).toFixed(0)}MB...`);
        }
      }

      const fullBuffer = Buffer.concat(chunks);
      console.log(`[Upload] Total received: ${(fullBuffer.length / 1024 / 1024).toFixed(0)}MB`);

      // Extract filename from multipart headers
      const headerStr = fullBuffer.slice(0, Math.min(1000, fullBuffer.length)).toString("utf-8");
      const fnMatch = headerStr.match(/filename="([^"]+)"/);
      if (fnMatch) fileName = fnMatch[1];

      // Find the file content (after double CRLF in the first part)
      const boundaryBuf = Buffer.from(`--${boundary}`);
      const firstBoundary = fullBuffer.indexOf(boundaryBuf);
      if (firstBoundary === -1) {
        return NextResponse.json({ error: "Invalid multipart body" }, { status: 400 });
      }

      // Find header end (double newline - try both \r\n\r\n and \n\n)
      let headerEnd = fullBuffer.indexOf("\r\n\r\n", firstBoundary);
      let bodyStart = headerEnd + 4;
      if (headerEnd === -1) {
        headerEnd = fullBuffer.indexOf("\n\n", firstBoundary);
        bodyStart = headerEnd + 2;
      }

      // Find end boundary
      const endBoundary = fullBuffer.lastIndexOf(boundaryBuf);
      let bodyEnd = endBoundary;
      // Trim trailing \r\n before boundary
      if (bodyEnd > 2 && fullBuffer[bodyEnd - 1] === 10 && fullBuffer[bodyEnd - 2] === 13) bodyEnd -= 2;
      else if (bodyEnd > 1 && fullBuffer[bodyEnd - 1] === 10) bodyEnd -= 1;

      const fileContent = fullBuffer.slice(bodyStart, bodyEnd);
      fileSize = fileContent.length;

      // الامتداد يجي من اسم ملف العميل — يُعقَّم قبل بناء المسار وأمر ffmpeg.
      const ext = safeVideoExt(fileName);
      inputPath = join(projectDir, `input.${ext}`);
      await writeFile(inputPath, fileContent);

    } else {
      // Raw body upload
      const ext = contentType.includes("quicktime") ? "mov" : "mp4";
      fileName = `upload.${ext}`;
      inputPath = join(projectDir, `input.${ext}`);

      const reader = request.body.getReader();
      const ws = createWriteStream(inputPath);
      let totalSize = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        ws.write(value);
        totalSize += value.length;
      }
      ws.end();
      await new Promise(resolve => ws.on("finish", resolve));
      fileSize = totalSize;
    }

    console.log(`[Upload] Done! File: ${fileName}, Size: ${(fileSize / 1024 / 1024).toFixed(0)}MB`);

    // Convert MOV/MKV/etc to browser-compatible MP4 (required for Remotion Player preview)
    // نفس منطق /api/upload-chunked: القرار بالترميز والأبعاد لا بالامتداد،
    // فلا نعيد ترميز ملف H.264 صالح أصلاً (انظر lib/video-normalize.js).
    const ext = safeVideoExt(fileName);
    const normOut = ext === "mp4" ? join(projectDir, "input_norm.mp4") : join(projectDir, "input.mp4");
    const norm = await normalizeToMp4(inputPath, normOut, { timeoutMs: 300000 });
    if (norm.mode !== "as-is" && norm.mode !== "failed") {
      await unlink(inputPath).catch(() => {});
      if (ext === "mp4") {
        await rename(normOut, inputPath).catch(() => {});
      } else {
        inputPath = join(projectDir, "input.mp4");
      }
    } else if (norm.mode === "failed" && ext === "mp4") {
      await unlink(normOut).catch(() => {});
    }
    console.log(`[Upload] تحضير الفيديو: ${norm.mode} في ${(norm.ms / 1000).toFixed(0)}ث`);

    const finalExt = inputPath.endsWith(".mp4") ? "mp4" : ext;
    const meta = {
      id: projectId,
      ownerId: getSessionUser(request)?.id || null,
      fileName: safeDisplayName(fileName),
      fileSize,
      inputPath,
      inputExt: finalExt,
      createdAt: new Date().toISOString(),
      status: "uploaded",
      currentStep: 0,
      mode,
    };
    await writeFile(join(projectDir, "meta.json"), JSON.stringify(meta, null, 2));

    return NextResponse.json({ projectId, fileName });
  } catch (err) {
    console.error("Upload error:", err);
    return NextResponse.json({ error: "فشل رفع الملف: " + err.message }, { status: 500 });
  }
}
