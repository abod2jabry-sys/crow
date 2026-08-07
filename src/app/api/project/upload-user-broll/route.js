import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { denyIfNotOwner } from "@/lib/ownership";
import { writeFile, readFile, mkdir, readdir, unlink } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { exec as execCb } from "child_process";
import { promisify } from "util";

// ⚠️ ممنوع `import ffmpegStatic from "ffmpeg-static"` — Next يبندل الحزمة
// فيصير المسار `/ROOT/node_modules/...` وينفجر ENOENT وقت التشغيل
// (مطبّ موثّق في ARCHITECTURE §12 بند ٨). نبنيه من process.cwd().
const FFMPEG_BIN = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");

const exec = promisify(execCb);
const runCmd = (cmd) => exec(cmd, { maxBuffer: 50 * 1024 * 1024 });

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// User-uploaded B-roll feature. User ask:
//   - Max 10 clips per project
//   - Max 8 seconds per clip
//   - Files stored under projects/{id}/user_brolls/ so they're clearly separated from
//     AI-fetched clips and can be reasoned about independently.

const MAX_USER_BROLLS = 10;
// لقطات المنتج عادةً أطول من ٨s؛ والوضع يستعمل ~2.5s منها فقط، فطول المصدر لا يضر.
// نرفع الحدّ ليتقبّل لقطات المستخدم بدل رفضها بصمت (شكوى المستخدم: لقطاته اترفضت).
const MAX_CLIP_SEC = 60.0;
const MAX_FILE_BYTES = 200 * 1024 * 1024; // 200MB

// Duration probe — ffmpeg-static ships ffmpeg but NOT ffprobe, which is why
// the first version of this endpoint was rejecting every upload. We now:
//   1) Try ffprobe if it's on the PATH (set up manually or via system install)
//   2) Fall back to parsing `ffmpeg -i file` stderr which always works because
//      the bundled ffmpeg binary prints "Duration: HH:MM:SS.SS" on stderr.
async function probeDurationViaFfprobe(filePath) {
  try {
    const { stdout } = await runCmd(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`
    );
    const d = parseFloat((stdout || "").trim());
    return Number.isFinite(d) ? d : null;
  } catch {
    return null;
  }
}

async function probeDurationViaFfmpeg(filePath) {
  const bin = FFMPEG_BIN;
  try {
    // ffmpeg exits non-zero when given no output, but still prints the duration
    // to stderr. We catch the throw and inspect the stderr on the error object.
    await runCmd(`"${bin}" -hide_banner -i "${filePath}" -f null -`);
    return null; // unexpected — ffmpeg normally errors out
  } catch (err) {
    const out = `${err.stderr || ""}${err.stdout || ""}`;
    const m = out.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
    if (!m) return null;
    const hh = parseInt(m[1], 10), mm = parseInt(m[2], 10), ss = parseFloat(m[3]);
    const d = hh * 3600 + mm * 60 + ss;
    return Number.isFinite(d) ? d : null;
  }
}

async function probeDuration(filePath) {
  const viaProbe = await probeDurationViaFfprobe(filePath);
  if (viaProbe != null) return viaProbe;
  return probeDurationViaFfmpeg(filePath);
}

async function listExistingClips(dir) {
  if (!existsSync(dir)) return [];
  const files = await readdir(dir);
  return files.filter(f => /\.(mp4|mov|webm|mkv|m4v)$/i.test(f));
}

export async function POST(request) {
  try {
    const formData = await request.formData();
    const projectId = formData.get("projectId");
    const file = formData.get("file");

    if (!projectId || !file) {
      return NextResponse.json({ error: "projectId و file مطلوبين" }, { status: 400 });
    }
    // multipart لا تمرّ ببوابة الملكية بالـmiddleware (تقرأ JSON فقط) — نفحص هنا.
    const denied = await denyIfNotOwner(NextResponse, request, String(projectId));
    if (denied) return denied;

    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    const userBrollsDir = join(projectDir, "user_brolls");
    if (!existsSync(userBrollsDir)) await mkdir(userBrollsDir, { recursive: true });

    // Enforce the 10-clip cap BEFORE we write anything to disk
    const existing = await listExistingClips(userBrollsDir);
    if (existing.length >= MAX_USER_BROLLS) {
      return NextResponse.json({
        error: `الحد الأقصى ${MAX_USER_BROLLS} لقطات لكل مشروع — احذف واحدة أولاً`,
        limit: MAX_USER_BROLLS,
        current: existing.length,
      }, { status: 409 });
    }

    // Enforce file-size cap
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.byteLength > MAX_FILE_BYTES) {
      return NextResponse.json({
        error: `الملف أكبر من ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(0)}MB`,
      }, { status: 413 });
    }

    // Write to disk first, then probe with ffprobe. If duration > cap, delete and reject.
    const ext = (file.name?.split(".").pop() || "mp4").toLowerCase();
    const safeExt = /^(mp4|mov|webm|mkv|m4v)$/.test(ext) ? ext : "mp4";
    const clipId = `user_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const filename = `${clipId}.${safeExt}`;
    const filePath = join(userBrollsDir, filename);
    await writeFile(filePath, buf);

    const duration = await probeDuration(filePath);
    if (duration == null) {
      await unlink(filePath).catch(() => {});
      return NextResponse.json({ error: "ما قدرنا نقرأ مدة الملف — تأكد إنه فيديو صالح" }, { status: 400 });
    }
    if (duration > MAX_CLIP_SEC + 0.05) {
      await unlink(filePath).catch(() => {});
      return NextResponse.json({
        error: `مدة اللقطة ${duration.toFixed(1)}s — الحد الأقصى ${MAX_CLIP_SEC}s`,
        duration,
        max: MAX_CLIP_SEC,
      }, { status: 400 });
    }

    // Record in meta.json under userBrolls[] so we can track id → original filename.
    const metaPath = join(projectDir, "meta.json");
    let meta = {};
    try { meta = JSON.parse(await readFile(metaPath, "utf-8")); } catch {}
    if (!Array.isArray(meta.userBrolls)) meta.userBrolls = [];
    meta.userBrolls.push({
      id: clipId,
      filename: `user_brolls/${filename}`,
      originalName: file.name || filename,
      duration,
      uploadedAt: Date.now(),
      placed: false,         // flipped to true once the AI assigns a timeline slot
      description: null,     // filled by the analyzer with a short Vision-AI description
    });
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    return NextResponse.json({
      success: true,
      id: clipId,
      filename: `user_brolls/${filename}`,
      duration,
      count: existing.length + 1,
      max: MAX_USER_BROLLS,
    });
  } catch (err) {
    console.error("upload-user-broll error:", err);
    return serverError("project/upload-user-broll", err);
  }
}

// DELETE — remove a single user broll by clipId
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("projectId");
    const clipId = searchParams.get("clipId");
    if (!projectId || !clipId) {
      return NextResponse.json({ error: "projectId و clipId مطلوبين" }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    const metaPath = join(projectDir, "meta.json");
    let meta = {};
    try { meta = JSON.parse(await readFile(metaPath, "utf-8")); } catch {}
    const list = Array.isArray(meta.userBrolls) ? meta.userBrolls : [];
    const entry = list.find(c => c.id === clipId);
    if (!entry) {
      return NextResponse.json({ error: "اللقطة غير موجودة" }, { status: 404 });
    }

    // Delete the file
    const filePath = join(projectDir, entry.filename);
    await unlink(filePath).catch(() => {});

    // Remove from meta
    meta.userBrolls = list.filter(c => c.id !== clipId);
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    // Also strip from motion_codes.json if placed
    const motionPath = join(projectDir, "motion_codes.json");
    if (existsSync(motionPath)) {
      try {
        const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
        const filtered = motionCodes.filter(m => m.userBrollId !== clipId);
        if (filtered.length !== motionCodes.length) {
          await writeFile(motionPath, JSON.stringify(filtered, null, 2));
        }
      } catch {}
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    return serverError("project/upload-user-broll", err);
  }
}

// GET — list current user brolls
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("projectId");
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(PROJECTS_ROOT, projectId);
    const metaPath = join(projectDir, "meta.json");
    let meta = {};
    try { meta = JSON.parse(await readFile(metaPath, "utf-8")); } catch {}
    const list = Array.isArray(meta.userBrolls) ? meta.userBrolls : [];
    return NextResponse.json({ userBrolls: list, max: MAX_USER_BROLLS });
  } catch (err) {
    return serverError("project/upload-user-broll", err);
  }
}
