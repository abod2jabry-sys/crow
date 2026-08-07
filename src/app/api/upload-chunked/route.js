import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { getSessionUser } from "@/lib/auth";
import { denyIfNotOwner } from "@/lib/ownership";
import { safeVideoExt } from "@/lib/upload-safety";
import { normalizeToMp4 } from "@/lib/video-normalize";
import { writeFile, mkdir, readdir, readFile, unlink, appendFile, rm, rename, statfs } from "fs/promises";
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

// المساحة الحرة على قرص المشاريع (بالبايت)، أو null لو تعذّرت القراءة.
async function freeBytes() {
  try {
    const s = await statfs(PROJECTS_ROOT);
    return s.bavail * s.bsize;
  } catch { return null; }
}

// نرفض الرفع مبكراً لو المساحة ما تكفي، بدل ما نكتشف الامتلاء بعد رفع
// جيجابايتات ونخلّف ملفات ميتة. نطلب حجم الملف + هامش ٢٠٪ (التحويل لـmp4
// والمعالجة يحتاجان مساحة مؤقتة زيادة).
const DISK_MARGIN = 1.2;
const MIN_FREE = 2 * 1024 * 1024 * 1024; // نُبقي ٢ جيجا للنظام دائماً

// POST: init or finalize
export async function POST(request) {
  try {
    const { action, projectId, fileName, fileSize, mode: reqMode } = await request.json();
    const ALLOWED_MODES = ["ai", "split-broll", "broll-only", "split-motion"];
    const mode = ALLOWED_MODES.includes(reqMode) ? reqMode : "ai";

    if (action === "init") {
      // حارس المساحة — يمنع رفعاً محكوماً عليه بالفشل من أوّله.
      const need = Number(fileSize) || 0;
      const free = await freeBytes();
      if (free != null && need > 0 && free - MIN_FREE < need * DISK_MARGIN) {
        const gb = (n) => (n / 1024 / 1024 / 1024).toFixed(1);
        console.error(`[Upload] مساحة غير كافية: مطلوب ~${gb(need * DISK_MARGIN)}GB، متاح ${gb(free)}GB`);
        return NextResponse.json({
          error: `المساحة ما تكفي لهذا الملف (${gb(need)} جيجا). احذف مشاريع قديمة أو ارفع ملفاً أصغر.`,
        }, { status: 507 });
      }

      // Create project and chunks directory
      const pid = uuidv4().split("-")[0];
      const projectDir = join(PROJECTS_ROOT, pid);
      const chunksDir = join(projectDir, "chunks");
      if (!existsSync(PROJECTS_ROOT)) {
        await mkdir(PROJECTS_ROOT, { recursive: true });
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
      const ownerDenied = await denyIfNotOwner(NextResponse, request, String(projectId));
      if (ownerDenied) return ownerDenied;

      const projectDir = join(PROJECTS_ROOT, projectId);
      const chunksDir = join(projectDir, "chunks");
      // الامتداد من اسم ملف العميل — يُعقَّم قبل دخوله المسار وأمر ffmpeg.
      const ext = safeVideoExt(fileName);
      const inputPath = join(projectDir, `input.${ext}`);

      // Read chunk files in order and concatenate
      const chunkFiles = (await readdir(chunksDir)).filter(f => f.startsWith("chunk_")).sort((a, b) => {
        const numA = parseInt(a.replace("chunk_", ""));
        const numB = parseInt(b.replace("chunk_", ""));
        return numA - numB;
      });

      console.log(`[Upload] Finalizing ${chunkFiles.length} chunks → ${inputPath}`);

      // ⚠️ كل قطعة تُحذف **فور** كتابتها في الملف النهائي.
      // قبل هذا كانت القطع تبقى كلها حتى نهاية التجميع، فيلزم القرصَ **ضعف**
      // حجم الملف (١٠ جيجا قطع + ١٠ جيجا ناتج = ٢٠ لملف حجمه ١٠). فيديو نصف
      // ساعة بجودة عالية ملأ القرص ووقف التجميع في منتصفه، وخلّف ١٥ جيجا ميتة.
      // بالحذف التدريجي المساحة المطلوبة = حجم الملف نفسه فقط.
      const ws = createWriteStream(inputPath);
      for (const chunkFile of chunkFiles) {
        const chunkPath = join(chunksDir, chunkFile);
        await pipeline(createReadStream(chunkPath), ws, { end: false });
        await unlink(chunkPath).catch(() => {});
      }
      ws.end();
      await new Promise(resolve => ws.on("finish", resolve));

      // تحضير الملف للمعاينة/المعالجة — القرار بالترميز والأبعاد لا بالامتداد.
      // (كان: أي ملف غير mp4 يُعاد ترميزه كاملاً بالدقة الأصلية → ١٨ دقيقة
      //  انتظار على فيديو 4K مدته نصف ساعة، مع أنه أصلاً H.264.)
      const tmpOut = join(projectDir, "input_norm.mp4");
      const norm = await normalizeToMp4(inputPath, ext === "mp4" ? tmpOut : join(projectDir, "input.mp4"));
      let finalInputPath = inputPath;
      let finalExt = ext;
      if (norm.mode !== "as-is" && norm.mode !== "failed") {
        if (ext === "mp4") {
          // الأصل نفسه input.mp4 — نستبدله بالنسخة المحضَّرة.
          await unlink(inputPath).catch(() => {});
          await rename(tmpOut, inputPath).catch(() => {});
          finalInputPath = inputPath;
        } else {
          await unlink(inputPath).catch(() => {});
          finalInputPath = join(projectDir, "input.mp4");
          finalExt = "mp4";
        }
      } else if (norm.mode === "failed" && ext === "mp4") {
        await unlink(tmpOut).catch(() => {});
      }
      console.log(`[Upload] تحضير الفيديو: ${norm.mode} في ${(norm.ms / 1000).toFixed(0)}ث`);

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

      // القطع حُذفت أولاً بأول أعلاه؛ نمسح المجلد الفاضي فقط.
      await rm(chunksDir, { recursive: true, force: true }).catch(() => {});

      console.log(`[Upload] Done! ${(size / 1024 / 1024).toFixed(0)}MB`);
      return NextResponse.json({ projectId, fileName, fileSize: size });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (err) {
    console.error("[Upload] Error:", err);
    // تنظيف بعد فشل التجميع: بلا هذا يبقى مجلد المشروع بقطعه وملفه الناقص
    // على القرص للأبد (خلّف ١٥ جيجا في حادثة القرص الممتلئ). المشروع لم يكتمل
    // رفعه أصلاً فلا شي فيه يستحق الاحتفاظ.
    try {
      const b = await request.clone().json().catch(() => ({}));
      if (b?.action === "finalize" && b?.projectId && !String(b.projectId).includes("..")) {
        const dir = join(PROJECTS_ROOT, String(b.projectId));
        const m = JSON.parse(await readFile(join(dir, "meta.json"), "utf-8").catch(() => "{}"));
        if (m.status === "uploading") {
          await rm(dir, { recursive: true, force: true });
          console.error(`[Upload] حُذف مشروع الرفع الفاشل ${b.projectId} لتحرير المساحة`);
        }
      }
    } catch {}
    return serverError("upload-chunked", err);
  }
}

// PUT: receive a chunk
// ───── توازي الرفع المتكيّف (فكرة المستخدم) ─────
// بدل تعليق أحد في طابور، نخبر كل عميل كم قطعة يرفع بالتوازي حسب عدد الرافعين
// الآن. رافع واحد ⇒ ٣ قطع معاً (أسرع). عشرة ⇒ قطعة واحدة لكلٍّ (نفس الحمل
// الكلّي على القرص) — ولا أحد ينتظر، الجميع يتقدّم.
const UPLOAD_BUDGET = Math.max(1, Number(process.env.UPLOAD_CHUNK_BUDGET) || 12);
const MAX_PER_CLIENT = 3;
const ACTIVE_TTL_MS = 30_000;
const activeUploads = new Map(); // projectId → آخر لحظة نشاط

function chunkBudgetFor(projectId) {
  const now = Date.now();
  activeUploads.set(String(projectId), now);
  for (const [k, t] of activeUploads) if (now - t > ACTIVE_TTL_MS) activeUploads.delete(k);
  const n = Math.max(1, activeUploads.size);
  return Math.max(1, Math.min(MAX_PER_CLIENT, Math.floor(UPLOAD_BUDGET / n)));
}

export async function PUT(request) {
  try {
    const formData = await request.formData();
    const chunk = formData.get("chunk");
    const projectId = formData.get("projectId");
    const chunkIndex = parseInt(formData.get("chunkIndex"));

    if (!chunk || !projectId) {
      return NextResponse.json({ error: "Missing chunk or projectId" }, { status: 400 });
    }
    // multipart لا تمرّ ببوابة الملكية بالـmiddleware (تقرأ JSON فقط) — نفحص هنا،
    // وإلا يقدر مستخدم يحقن قطعاً في رفع مستخدم آخر.
    const denied = await denyIfNotOwner(NextResponse, request, String(projectId));
    if (denied) return denied;
    if (!Number.isFinite(chunkIndex) || chunkIndex < 0 || chunkIndex > 200000) {
      return NextResponse.json({ error: "chunkIndex غير صالح" }, { status: 400 });
    }

    const chunksDir = join(PROJECTS_ROOT, projectId, "chunks");
    const chunkPath = join(chunksDir, `chunk_${String(chunkIndex).padStart(5, "0")}`);

    const buffer = Buffer.from(await chunk.arrayBuffer());
    await writeFile(chunkPath, buffer);

    // العميل يقرأ هذا الرقم ويعدّل توازيه لحظياً (بلا انتظار ولا إعادة اتصال).
    return NextResponse.json({
      ok: true, chunkIndex, size: buffer.length,
      chunkConcurrency: chunkBudgetFor(projectId),
    });
  } catch (err) {
    console.error("[Upload Chunk] Error:", err);
    return serverError("upload-chunked", err);
  }
}
