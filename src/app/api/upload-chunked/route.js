import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { writeFile, mkdir, readdir, readFile, unlink, appendFile } from "fs/promises";
import { existsSync, createReadStream, createWriteStream } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";
import { pipeline } from "stream/promises";
import { exec } from "child_process";
import { promisify } from "util";
const execAsync = promisify(exec);
const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

export const dynamic = "force-dynamic";
export const maxDuration = 600;

// POST: init or finalize
export async function POST(request) {
  try {
    const { action, projectId, fileName, fileSize, mode: reqMode } = await request.json();
    const ALLOWED_MODES = ["ai", "split-broll", "broll-only", "split-motion"];
    const mode = ALLOWED_MODES.includes(reqMode) ? reqMode : "ai";

    if (action === "init") {
      // Create project and chunks directory
      const pid = uuidv4().split("-")[0];
      const projectDir = join(process.cwd(), "projects", pid);
      const chunksDir = join(projectDir, "chunks");
      if (!existsSync(join(process.cwd(), "projects"))) {
        await mkdir(join(process.cwd(), "projects"), { recursive: true });
      }
      await mkdir(chunksDir, { recursive: true });

      // Save initial meta
      await writeFile(join(projectDir, "meta.json"), JSON.stringify({
        id: pid, ownerId: getSessionUser(request)?.id || null,
        fileName, fileSize, status: "uploading", currentStep: 0,
        createdAt: new Date().toISOString(), mode,
      }, null, 2));

      console.log(`[Upload] Init chunked: ${fileName} (${(fileSize / 1024 / 1024).toFixed(0)}MB) → ${pid}`);
      return NextResponse.json({ projectId: pid, uploadId: pid });
    }

    if (action === "finalize") {
      // Combine all chunks into final file
      const projectDir = join(process.cwd(), "projects", projectId);
      const chunksDir = join(projectDir, "chunks");
      const ext = (fileName.split(".").pop() || "mp4").toLowerCase();
      const inputPath = join(projectDir, `input.${ext}`);

      // Read chunk files in order and concatenate
      const chunkFiles = (await readdir(chunksDir)).filter(f => f.startsWith("chunk_")).sort((a, b) => {
        const numA = parseInt(a.replace("chunk_", ""));
        const numB = parseInt(b.replace("chunk_", ""));
        return numA - numB;
      });

      console.log(`[Upload] Finalizing ${chunkFiles.length} chunks → ${inputPath}`);

      const ws = createWriteStream(inputPath);
      for (const chunkFile of chunkFiles) {
        const chunkPath = join(chunksDir, chunkFile);
        await pipeline(createReadStream(chunkPath), ws, { end: false });
      }
      ws.end();
      await new Promise(resolve => ws.on("finish", resolve));

      // حوّل non-mp4 → mp4 (المتصفح ما يعرض mov/HEVC في المعاينة فتطلع شاشة سوداء).
      // نفس منطق /api/upload لكن كان ناقصاً هنا — bug: الملفات الكبيرة (chunked)
      // تبقى mov فالمعاينة تطلع سوداء. timeout أطول (20د) للملفات الكبيرة.
      let finalInputPath = inputPath;
      let finalExt = ext;
      if (ext !== "mp4") {
        const mp4Path = join(projectDir, "input.mp4");
        console.log(`[Upload] Converting chunked ${ext} → MP4 for browser preview...`);
        try {
          await execAsync(
            `ffmpeg -y -i "${inputPath}" -c:v libx264 -preset fast -crf 23 -c:a aac -movflags +faststart "${mp4Path}"`,
            { env: ENV, timeout: 1200000 }
          );
          await unlink(inputPath).catch(() => {});
          finalInputPath = mp4Path;
          finalExt = "mp4";
          console.log(`[Upload] Chunked conversion done!`);
        } catch (convErr) {
          console.warn(`[Upload] Chunked conversion failed, keeping original: ${convErr.message}`);
        }
      }

      // Get file size
      const { size } = await import("fs/promises").then(fs => fs.stat(finalInputPath));

      // Update meta
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      meta.inputPath = finalInputPath;
      meta.inputExt = finalExt;
      meta.fileSize = size;
      meta.status = "uploaded";
      meta.fileName = fileName;
      await writeFile(join(projectDir, "meta.json"), JSON.stringify(meta, null, 2));

      // Cleanup chunks
      for (const chunkFile of chunkFiles) {
        await unlink(join(chunksDir, chunkFile)).catch(() => {});
      }

      console.log(`[Upload] Done! ${(size / 1024 / 1024).toFixed(0)}MB`);
      return NextResponse.json({ projectId, fileName, fileSize: size });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err) {
    console.error("[Upload] Error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// PUT: receive a chunk
export async function PUT(request) {
  try {
    const formData = await request.formData();
    const chunk = formData.get("chunk");
    const projectId = formData.get("projectId");
    const chunkIndex = parseInt(formData.get("chunkIndex"));

    if (!chunk || !projectId) {
      return NextResponse.json({ error: "Missing chunk or projectId" }, { status: 400 });
    }

    const chunksDir = join(process.cwd(), "projects", projectId, "chunks");
    const chunkPath = join(chunksDir, `chunk_${String(chunkIndex).padStart(5, "0")}`);

    const buffer = Buffer.from(await chunk.arrayBuffer());
    await writeFile(chunkPath, buffer);

    return NextResponse.json({ ok: true, chunkIndex, size: buffer.length });
  } catch (err) {
    console.error("[Upload Chunk] Error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
