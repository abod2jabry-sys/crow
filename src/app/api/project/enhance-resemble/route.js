// م١١: تحسين الصوت "الاحترافي" اليدوي عبر resemble-enhance (lambd 0.5).
// • تلقائي عند الرفع = فلتر FFmpeg السريع (في process/route.js) — ليس هنا.
// • يدوي من صفحة التحرير = هذا الـ endpoint (الأقوى، الأثقل).
//
// المعمارية: طابور in-memory (job واحد في كل لحظة) عشان لا يتعلّق السيرفر
// مع مستخدمين متزامنين على GPU واحد. الـ POST يبدأ المهمة ويرجع فوراً؛
// الـ GET يرجّع حالة التقدّم (يطبع EffectsSidebar حالتها / ترتيب الطابور).
//
// المخرج: يكتب enhanced_audio.wav (نفس الملف الذي يستهلكه buildEnhancedInput
// عند الرندر) فيستفيد منه التصدير مباشرة عند تفعيل خيار تحسين الصوت.

import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { readFile, writeFile, mkdir, copyFile, rename, stat } from "fs/promises";
import { join } from "path";
import { homedir } from "os";
import { spawn } from "child_process";

export const dynamic = "force-dynamic";

const LAMBD = 0.5; // قوة المعالجة (قرار المستخدم).
const RESEMBLE_BIN = process.env.RESEMBLE_BIN || join(homedir(), "resemble-env", "bin", "resemble-enhance");
// الافتراضي cuda على سيرفر GPU؛ على الماك → cpu (MPS لا يدعم العملية
// aten::_weight_norm_interface فيفشل). متغيّر بيئة RESEMBLE_DEVICE يتجاوز.
const DEVICE = process.env.RESEMBLE_DEVICE || (process.platform === "darwin" ? "cpu" : "cuda");

// طابور وحالة على مستوى الموديول (يبقى حياً في سيرفر Node طويل العمر).
const queue = [];           // [projectId, ...]
let running = null;          // projectId قيد المعالجة حالياً، أو null
const progress = new Map();  // projectId → { status, position, message, startedAt, finishedAt }

function setProg(projectId, patch) {
  const cur = progress.get(projectId) || {};
  progress.set(projectId, { ...cur, ...patch });
}

function projectDirOf(projectId) {
  return join(process.cwd(), "projects", String(projectId));
}

// استخرج audio.wav إن لم يكن موجوداً (من input.*).
async function ensureAudioWav(projectDir) {
  const audioWav = join(projectDir, "audio.wav");
  if (existsSync(audioWav)) {
    try { const s = await stat(audioWav); if (s.size > 0) return audioWav; } catch {}
  }
  // ابحث عن ملف إدخال أصلي واستخرج صوته.
  let input = null;
  for (const ext of ["mp4", "mov", "webm", "mkv", "m4v"]) {
    const p = join(projectDir, `input.${ext}`);
    if (existsSync(p)) { input = p; break; }
  }
  if (!input) return null;
  const ffmpeg = (await import("ffmpeg-static")).default;
  await new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ["-y", "-i", input, "-vn", "-ac", "1", "-ar", "44100", audioWav]);
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error("ffmpeg extract failed"))));
  });
  return existsSync(audioWav) ? audioWav : null;
}

async function runResemble(projectId) {
  const projectDir = projectDirOf(projectId);
  setProg(projectId, { status: "running", message: "جاري تحضير الصوت…", startedAt: Date.now() });

  const audioWav = await ensureAudioWav(projectDir);
  if (!audioWav) throw new Error("ما لقيت صوت للمشروع");

  const inDir = join(projectDir, "resemble_in");
  const outDir = join(projectDir, "resemble_out");
  await mkdir(inDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
  const inFile = join(inDir, "input.wav");
  await copyFile(audioWav, inFile);

  setProg(projectId, { status: "running", message: `جاري التحسين (lambd ${LAMBD}, ${DEVICE})…` });

  await new Promise((resolve, reject) => {
    const args = [inDir, outDir, "--lambd", String(LAMBD), "--device", DEVICE];
    // PYTORCH_ENABLE_MPS_FALLBACK=1: أمان لو أُجبر mps — يرجع CPU للعمليات
    // غير المدعومة بدل ما يفشل.
    const proc = spawn(RESEMBLE_BIN, args, { env: { ...process.env, PYTORCH_ENABLE_MPS_FALLBACK: "1" } });
    let stderr = "";
    proc.stderr.on("data", (d) => { stderr += d.toString().slice(0, 200); });
    proc.on("error", (e) => reject(new Error(`تعذّر تشغيل resemble-enhance: ${e.message}`)));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`resemble-enhance فشل (code ${code}): ${stderr.slice(-300)}`));
    });
  });

  const outFile = join(outDir, "input.wav");
  if (!existsSync(outFile)) throw new Error("resemble ما أنتج مخرجاً");
  // استبدل enhanced_audio.wav بالنسخة المحسّنة (يستهلكها الرندر).
  await rename(outFile, join(projectDir, "enhanced_audio.wav"));

  setProg(projectId, { status: "done", message: "تم تحسين الصوت ✓", finishedAt: Date.now() });
  // اكتب علامة على القرص حتى تبقى الحالة بعد إعادة تشغيل السيرفر.
  try { await writeFile(join(projectDir, "resemble_progress.json"), JSON.stringify(progress.get(projectId)), "utf-8"); } catch {}
}

async function pump() {
  if (running || queue.length === 0) return;
  const projectId = queue.shift();
  running = projectId;
  // حدّث ترتيب الباقين.
  queue.forEach((pid, i) => setProg(pid, { position: i + 1 }));
  try {
    await runResemble(projectId);
  } catch (e) {
    setProg(projectId, { status: "error", message: e.message || String(e), finishedAt: Date.now() });
    try { await writeFile(join(projectDirOf(projectId), "resemble_progress.json"), JSON.stringify(progress.get(projectId)), "utf-8"); } catch {}
  } finally {
    running = null;
    pump(); // التالي في الطابور
  }
}

// POST { projectId } → يبدأ مهمة تحسين (أو يرجّع حالة القائمة الحالية).
export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    if (!existsSync(projectDirOf(projectId))) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }
    // مهمة قيد التشغيل/الانتظار لنفس المشروع؟ أرجِع حالتها بدل التكرار.
    if (running === String(projectId) || queue.includes(String(projectId))) {
      return NextResponse.json({ success: true, status: progress.get(String(projectId)) || { status: "queued" } });
    }
    const pid = String(projectId);
    const position = running ? queue.length + 1 : 0;
    setProg(pid, { status: position > 0 ? "queued" : "running", position, message: position > 0 ? `بالطابور — ترتيبك ${position}` : "يبدأ الآن…" });
    queue.push(pid);
    pump();
    return NextResponse.json({ success: true, status: progress.get(pid) });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}

// GET ?id=PROJECT → حالة التقدّم.
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  const pid = String(projectId);
  let status = progress.get(pid);
  if (!status) {
    // حاول قراءة آخر حالة من القرص (بعد إعادة تشغيل السيرفر).
    try { status = JSON.parse(await readFile(join(projectDirOf(pid), "resemble_progress.json"), "utf-8")); } catch {}
  }
  return NextResponse.json({ status: status || { status: "idle" }, queueLength: queue.length, running });
}
