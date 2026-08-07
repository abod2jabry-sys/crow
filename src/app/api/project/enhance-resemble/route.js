// م١١: تحسين الصوت "الاحترافي" اليدوي عبر resemble-enhance (lambd 0.1).
// • تلقائي عند الرفع = فلتر FFmpeg السريع (في process/route.js) — ليس هنا.
// • يدوي من صفحة التحرير = هذا الـ endpoint (الأقوى، الأثقل).
//
// المعمارية: طابور in-memory (job واحد في كل لحظة) عشان لا يتعلّق السيرفر
// مع مستخدمين متزامنين على GPU واحد. الـ POST يبدأ المهمة ويرجع فوراً؛
// الـ GET يرجّع حالة التقدّم (يطبع EffectsSidebar حالتها / ترتيب الطابور).
//
// المخرج: يكتب enhanced_audio.wav (نفس الملف الذي يستهلكه buildEnhancedInput
// عند الرندر) فيستفيد منه التصدير مباشرة عند تفعيل خيار تحسين الصوت.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { chargeOrDeny, refundQuiet } from "@/lib/charge-server";
import { buildEnhancedInput } from "@/lib/enhanced-audio";
import { existsSync } from "fs";
import { readFile, writeFile, mkdir, copyFile, rename, stat, rm, unlink } from "fs/promises";
import { join } from "path";
import { homedir } from "os";
import { spawn } from "child_process";

export const dynamic = "force-dynamic";

// قوة المعالجة (‎--lambd‎ في resemble-enhance، من 0 إلى 1):
// كلما زادت زاد التنظيف — **وزادت معه «صناعية» الصوت**.
// النطاق منخفض عمداً (0.1–0.3): التجربة الفعلية على تسجيلات المستخدم أثبتت أن
// 0.5 (الافتراضي القديم) بل وحتى 0.25 تعطي صوتاً يشبه الـAI. السقف الآن 0.3.
// قيمة واحدة ثابتة — بلا مستويات ولا خيارات بالواجهة (طلب المستخدم:
// «زر تحسين» فقط). 0.1 هي أخف تدخّل يحافظ على طبيعة الصوت؛ ما فوقها كان
// يعطي إحساساً صناعياً على تسجيلات حقيقية.
const LAMBD = 0.1;
const RESEMBLE_BIN = process.env.RESEMBLE_BIN || join(homedir(), "resemble-env", "bin", "resemble-enhance");
// الافتراضي cuda على سيرفر GPU؛ على الماك → cpu (MPS لا يدعم العملية
// aten::_weight_norm_interface فيفشل). متغيّر بيئة RESEMBLE_DEVICE يتجاوز.
const DEVICE = process.env.RESEMBLE_DEVICE || (process.platform === "darwin" ? "cpu" : "cuda");

// ⚠️ ممنوع `import ffmpegStatic from "ffmpeg-static"` (ولا الاستيراد الديناميكي):
// Next يبندل الحزمة فيصير المسار `/ROOT/node_modules/...` وينفجر بـENOENT وقت
// التشغيل. المسار يُبنى من process.cwd() مثل process/route.js (مطبّ موثّق §12).
const FFMPEG_BIN = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");

// طابور وحالة على مستوى الموديول (يبقى حياً في سيرفر Node طويل العمر).
const queue = [];           // [projectId, ...]
let running = null;          // projectId قيد المعالجة حالياً، أو null
const progress = new Map();  // projectId → { status, position, message, startedAt, finishedAt }

function setProg(projectId, patch) {
  const cur = progress.get(projectId) || {};
  progress.set(projectId, { ...cur, ...patch });
}

function projectDirOf(projectId) {
  return join(PROJECTS_ROOT, String(projectId));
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
  await new Promise((resolve, reject) => {
    const p = spawn(FFMPEG_BIN, ["-y", "-i", input, "-vn", "-ac", "1", "-ar", "44100", audioWav]);
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error("ffmpeg extract failed"))));
  });
  return existsSync(audioWav) ? audioWav : null;
}

// ───── المقاطع المُبقاة (بوقت الفيديو الأصلي) ─────
// نحسّن **ما بقي بعد القص فقط**: المتحدّث اللي قصّ نصف فيديوه ما فيه سبب
// ينتظر تحسين النصف المحذوف. المعالجة على المعالج (بلا GPU) تكلّف دقائق لكل
// دقيقة صوت، فالتوفير مباشر ونسبي لنسبة المحذوف.
async function keptRanges(projectDir) {
  try {
    const raw = JSON.parse(await readFile(join(projectDir, "segments_decision.json"), "utf-8"));
    const list = Array.isArray(raw) ? raw : (raw.decisions || raw.segments || []);
    const kept = list
      .filter((s) => (s.status || s.type) !== "remove" && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
      .map((s) => ({ start: Number(s.start), end: Number(s.end) }))
      .sort((a, b) => a.start - b.start);
    // دمج المتلاصقة/المتداخلة حتى ما تتكرر عيّنات عند الحدود.
    const merged = [];
    for (const r of kept) {
      const last = merged[merged.length - 1];
      if (last && r.start <= last.end + 0.001) last.end = Math.max(last.end, r.end);
      else merged.push({ ...r });
    }
    return merged;
  } catch { return []; }
}

const ff = async (args) => {
  await new Promise((resolve, reject) => {
    const p = spawn(FFMPEG_BIN, ["-y", ...args]);
    let err = "";
    p.stderr.on("data", (d) => { err += d.toString().slice(0, 300); });
    p.on("error", reject);
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg: ${err.slice(-250)}`))));
  });
};

async function runResemble(projectId) {
  const projectDir = projectDirOf(projectId);
  setProg(projectId, { status: "running", message: "جاري تحضير الصوت…", startedAt: Date.now() });

  const audioWav = await ensureAudioWav(projectDir);
  if (!audioWav) throw new Error("ما لقيت صوت للمشروع");

  const inDir = join(projectDir, "resemble_in");
  const outDir = join(projectDir, "resemble_out");
  await rm(inDir, { recursive: true, force: true }).catch(() => {});
  await rm(outDir, { recursive: true, force: true }).catch(() => {});
  await mkdir(inDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
  const inFile = join(inDir, "input.wav");

  // نستخرج المُبقى فقط ونلصقه في ملف واحد يُرسل للمحسّن.
  // نحتفظ بالمدد لنعيد تركيب المُخرَج **بنفس مواضعه الأصلية** بعد التحسين —
  // فيبقى enhanced_audio.wav محاذياً للفيديو الأصلي تماماً، ولا يلزم تغيير
  // buildEnhancedInput ولا مسار الرندر إطلاقاً.
  const ranges = await keptRanges(projectDir);
  const partial = ranges.length > 0;
  if (partial) {
    const parts = [];
    for (let i = 0; i < ranges.length; i++) {
      const p = join(inDir, `k_${String(i).padStart(4, "0")}.wav`);
      await ff(["-ss", String(ranges[i].start), "-to", String(ranges[i].end), "-i", audioWav,
                "-ac", "1", "-ar", "44100", p]);
      parts.push(p);
    }
    const listPath = join(inDir, "concat.txt");
    await writeFile(listPath, parts.map((p) => `file '${p}'`).join("\n"), "utf-8");
    await ff(["-f", "concat", "-safe", "0", "-i", listPath, "-ac", "1", "-ar", "44100", inFile]);
    for (const p of parts) await unlink(p).catch(() => {});
    await unlink(listPath).catch(() => {});
    const total = ranges.reduce((s, r) => s + (r.end - r.start), 0);
    console.log(`[resemble] ${projectId}: تحسين ${total.toFixed(1)}ث مُبقاة من ${ranges.length} مقطعاً (بدل الفيديو كامل)`);
  } else {
    // بلا قرارات قص (مشروع لسه ما اتقصّ) → الصوت كامل كما كان.
    await copyFile(audioWav, inFile);
  }

  setProg(projectId, { status: "running", message: "جاري التحسين…" });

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

  const finalPath = join(projectDir, "enhanced_audio.wav");
  if (!partial) {
    await rename(outFile, finalPath);
  } else {
    // ───── إعادة التركيب على الخط الزمني الأصلي ─────
    // المُخرَج المحسَّن = المقاطع المُبقاة ملتصقة. نعيد تقطيعه بنفس المدد
    // ونضعه في مواضعه، والفجوات (المحذوف) تُملأ من الصوت **الأصلي** لا
    // بالصمت — حتى لو رجّع المستخدم مقطعاً محذوفاً لاحقاً يسمع كلامه لا فراغاً.
    setProg(projectId, { status: "running", message: "جاري تركيب الصوت على الفيديو…" });
    const asmDir = join(projectDir, "resemble_asm");
    await rm(asmDir, { recursive: true, force: true }).catch(() => {});
    await mkdir(asmDir, { recursive: true });

    const pieces = [];
    let cursor = 0;      // موضعنا في الصوت الأصلي
    let offset = 0;      // موضعنا داخل الملف المحسَّن الملتصق
    let n = 0;
    const push = async (args, name) => {
      const p = join(asmDir, name);
      await ff([...args, "-ac", "1", "-ar", "44100", p]);
      pieces.push(p);
    };
    for (const r of ranges) {
      if (r.start > cursor + 0.001) {
        // فجوة محذوفة → من الأصلي
        await push(["-ss", String(cursor), "-to", String(r.start), "-i", audioWav], `g_${String(n).padStart(4, "0")}.wav`);
        n++;
      }
      const dur = r.end - r.start;
      await push(["-ss", String(offset), "-t", String(dur), "-i", outFile], `e_${String(n).padStart(4, "0")}.wav`);
      n++;
      offset += dur;
      cursor = r.end;
    }
    // الذيل بعد آخر مقطع مُبقى
    await push(["-ss", String(cursor), "-i", audioWav], `g_${String(n).padStart(4, "0")}.wav`).catch(() => {});

    const listPath = join(asmDir, "concat.txt");
    await writeFile(listPath, pieces.map((p) => `file '${p}'`).join("\n"), "utf-8");
    await ff(["-f", "concat", "-safe", "0", "-i", listPath, "-ac", "1", "-ar", "44100", finalPath]);
    await rm(asmDir, { recursive: true, force: true }).catch(() => {});
  }
  await rm(inDir, { recursive: true, force: true }).catch(() => {});
  await rm(outDir, { recursive: true, force: true }).catch(() => {});

  // ركّب الصوت المحسّن على الفيديو **الآن** وفعّل الزر — فيسمعه المستخدم
  // فور انتهاء التحسين بلا خطوة إضافية. (كانت buildEnhancedInput دالة ميتة
  // لا تُستدعى، فالتحسين يشتغل دقائق ثم لا يُسمع في المعاينة ولا التصدير.)
  setProg(projectId, { status: "running", message: "جاري تركيبه على الفيديو…" });
  try {
    const metaPath = join(projectDir, "meta.json");
    const meta = JSON.parse(await readFile(metaPath, "utf-8"));
    const built = await buildEnhancedInput(projectDir, meta.inputPath);
    if (built) {
      meta.useEnhancedAudio = true;      // مفعّل افتراضياً بعد نجاح التحسين
      meta.enhancedAudioAt = Date.now();
      await writeFile(metaPath, JSON.stringify(meta, null, 2), "utf-8");
    }
  } catch (e) {
    console.error("[resemble] تعذّر تركيب الصوت على الفيديو:", e.message);
  }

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
    const pdir = projectDirOf(projectId);
    if (!existsSync(pdir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    // خصم الكردت على السيرفر — التحسين يشغّل GPU/عملية ثقيلة.
    const denied = chargeOrDeny(request, "audioEnhance", String(projectId));
    if (denied) return denied;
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
    // العملية فشلت قبل ما تسلّم شيئاً — نرجّع الكردت (ما نحاسب على فشل عندنا).
    refundQuiet(request, "audioEnhance", typeof projectId !== "undefined" ? String(projectId) : null);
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

// PATCH ?— تبديل زر «الصوت المحسّن» بين تشغيل وإطفاء.
// المعاينة والتصدير كلاهما يقرأ meta.useEnhancedAudio عبر activeInputPath،
// فالتبديل مسموع فوراً من نفس فيديو المعاينة — بلا مشغّل مقارنة منفصل.
export async function PATCH(request) {
  try {
    const { projectId, enabled } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    const dir = projectDirOf(projectId);
    const metaPath = join(dir, "meta.json");
    let meta;
    try { meta = JSON.parse(await readFile(metaPath, "utf-8")); }
    catch { return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 }); }

    if (enabled && !existsSync(join(dir, "input_enhanced.mp4"))) {
      // النسخة المحسّنة غير مبنية بعد (مشروع قديم حُسّن قبل هذي الميزة) — نبنيها.
      const built = await buildEnhancedInput(dir, meta.inputPath);
      if (!built) return NextResponse.json({ error: "ما فيه صوت محسّن — شغّل التحسين أولاً." }, { status: 400 });
    }
    meta.useEnhancedAudio = !!enabled;
    await writeFile(metaPath, JSON.stringify(meta, null, 2), "utf-8");
    return NextResponse.json({ ok: true, useEnhancedAudio: !!enabled });
  } catch (err) {
    console.error("[enhance-resemble PATCH]", err);
    return NextResponse.json({ error: "تعذّر تبديل الصوت المحسّن." }, { status: 500 });
  }
}
