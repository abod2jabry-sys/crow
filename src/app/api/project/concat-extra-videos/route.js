// رفع عدة فيديوهات = فيديو واحد: يدمج الفيديوهات الإضافية على input.mp4 بالترتيب
// (مع توحيد الأبعاد/معدّل الإطار عبر concat filter) فتصير كلها فيديو متّصل واحد
// يدخل الـ pipeline كأنه تسجيل واحد. يُستدعى من صفحة الرفع بعد رفع الفيديو الأول.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { writeFile, readFile, unlink, rename, rm } from "fs/promises";
import { existsSync, statSync } from "fs";
import { join } from "path";
import { exec } from "child_process";
import { promisify } from "util";
import { transcribeAudio } from "@/lib/podcast";
import { claudeChat } from "@/lib/claude";
import { canAccess } from "@/lib/ownership";

const execAsync = promisify(exec);
const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const ffprobeDir = join(
  process.cwd(), "node_modules", "@ffprobe-installer",
  process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64" : `${process.platform}-${process.arch}`
);
const FFMPEG = join(ffmpegStaticDir, "ffmpeg");
const ENV = { ...process.env, PATH: `${ffmpegStaticDir}:${ffprobeDir}:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH || ""}` };
const run = (cmd, opts = {}) => execAsync(cmd, { env: ENV, maxBuffer: 64 * 1024 * 1024, ...opts });

export const dynamic = "force-dynamic";
export const maxDuration = 600;

async function probeDims(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -select_streams v:0 -show_streams -of json "${path}"`);
    const s = (JSON.parse(stdout).streams || [])[0] || {};
    let w = parseInt(s.width, 10) || 1080;
    let h = parseInt(s.height, 10) || 1920;
    const [n, d] = String(s.r_frame_rate || "30/1").split("/").map(Number);
    const fps = (n && d) ? Math.round(n / d) : 30;
    // فيديو الجوّال الطولي يُخزَّن أفقياً (مثلاً 1920×1080) مع وسم دوران 90/270،
    // و ffprobe يرجّع الأبعاد **الخام**. ffmpeg 6 يدوّر تلقائياً عند فكّ الترميز
    // (حتى في filter_complex) فيصبح الإطار طولياً قبل الفلتر — فأبعاد **العرض**
    // (المقلوبة) هي هدف scale/crop الصحيح. بدونها يُقصّ الطولي داخل إطار أفقي
    // فيطلع الوجه مقصوصاً والناتج بالعرض (بلاغ المستخدم). الدوران قد يأتي كوسم
    // tags.rotate أو كـ Display Matrix في side_data_list.
    let rot = parseInt(s.tags && s.tags.rotate, 10);
    if (!Number.isFinite(rot)) {
      const sd = (s.side_data_list || []).find((x) => x && x.rotation != null);
      rot = sd ? parseInt(sd.rotation, 10) : 0;
    }
    rot = Math.abs(((rot % 360) + 360) % 360);
    if (rot === 90 || rot === 270) { const t = w; w = h; h = t; }
    return { w, h, fps };
  } catch { return { w: 1080, h: 1920, fps: 30 }; }
}

// هل للملف مسار صوت؟ (concat=a=1 يفشل لو ناقص صوت — نعرف لنضيف صوتاً صامتاً.)
async function hasAudio(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "${path}"`);
    return stdout.trim().length > 0;
  } catch { return false; }
}

async function probeDuration(path) {
  try {
    const { stdout } = await run(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${path}"`);
    return parseFloat(stdout.trim()) || 5;
  } catch { return 5; }
}

// #3: ترتيب أجزاء الفيديو بالـAI من النص (يفهم أيّها أولاً سردياً) بدل ترتيب الرفع.
// تفريغ مختصر (أول ~50s) لكل جزء عبر Groq ثم Claude يقرّر الترتيب. fallback آمن:
// ترتيب الرفع لو فشل التفريغ/الـAI أو رجع ترتيباً غير صالح (لا يكسر الدمج أبداً).
async function transcribeSnippet(videoPath) {
  try {
    const ap = videoPath.replace(/\.[^.]+$/, "_snip.m4a");
    await run(`"${FFMPEG}" -y -t 50 -i "${videoPath}" -vn -ac 1 -ar 16000 -c:a aac -b:a 48k "${ap}"`);
    const { text } = await transcribeAudio(ap, { groqKey: process.env.GROQ_API_KEY });
    await unlink(ap).catch(() => {});
    return (text || "").slice(0, 600);
  } catch { return ""; }
}
async function aiOrder(paths) {
  const identity = paths.map((_, i) => i);
  if (paths.length < 2) return identity;
  try {
    const texts = await Promise.all(paths.map(transcribeSnippet));
    if (texts.some((t) => !t)) return identity; // تفريغ ناقص → ترتيب الرفع
    const prompt = `لديك ${paths.length} مقاطع هي أجزاء من تسجيل واحد (قصة واحدة) قد تكون مرفوعة بترتيب خاطئ. بداية نص كل جزء:\n${texts.map((t, i) => `[${i}]: ${t}`).join("\n\n")}\n\nرتّبها في التسلسل السردي الصحيح (أيّها يأتي أولاً منطقياً). أرجع **فقط** JSON array بأرقام الفهارس بالترتيب الصحيح مثل [1,0]. لو ترتيب الرفع صحيح أرجع [${identity.join(",")}].`;
    const res = await claudeChat(prompt, { temperature: 0, max_tokens: 80 });
    const m = (res || "").match(/\[[\d,\s]*\]/);
    if (!m) return identity;
    const order = JSON.parse(m[0]);
    const valid = Array.isArray(order) && order.length === paths.length
      && new Set(order).size === paths.length && order.every((i) => Number.isInteger(i) && i >= 0 && i < paths.length);
    return valid ? order : identity;
  } catch { return identity; }
}


export async function POST(request) {
  try {
    const { projectId, extraProjectIds } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    if (!Array.isArray(extraProjectIds) || !extraProjectIds.length) {
      return NextResponse.json({ error: "لا مشاريع فيديو إضافية" }, { status: 400 });
    }

    const projectsRoot = PROJECTS_ROOT;
    const projectDir = join(projectsRoot, String(projectId));
    const inputPath = join(projectDir, "input.mp4");
    if (!existsSync(inputPath)) return NextResponse.json({ error: "الفيديو الأساسي غير موجود" }, { status: 404 });

    // الفيديوهات الإضافية = input.mp4 لكل مشروع مؤقّت (بالترتيب).
    // ⚠️ `extraProjectIds` ما تمرّ ببوابة الملكية بالـmiddleware (تفحص المفاتيح
    // id/projectId فقط)، فبلا هذا الفحص يقدر أي مستخدم يدمج فيديو مستخدم آخر
    // في مشروعه = تسريب محتوى كامل. كل معرّف يُفحص على حدة.
    const extraPaths = [];
    for (const tid of extraProjectIds) {
      const allowed = await canAccess(request, String(tid));
      if (!allowed.ok) {
        return NextResponse.json({ error: "أحد الفيديوهات الإضافية غير موجود" }, { status: 404 });
      }
      const tp = join(projectsRoot, String(tid), "input.mp4");
      if (existsSync(tp)) extraPaths.push(tp);
    }
    if (!extraPaths.length) return NextResponse.json({ error: "ملفات الفيديوهات الإضافية غير موجودة" }, { status: 404 });

    const { w, h, fps } = await probeDims(inputPath);
    let all = [inputPath, ...extraPaths];
    // #3: رتّب الأجزاء بالـAI من النص (بدل ترتيب الرفع) — fallback ترتيب الرفع.
    const order = await aiOrder(all);
    all = order.map((i) => all[i]);
    if (order.some((v, i) => v !== i)) console.log("[concat] AI أعاد ترتيب الأجزاء →", order.join(","));
    // صوت صامت لأي مقطع بلا صوت حتى لا يفشل concat.
    const audioFlags = await Promise.all(all.map(hasAudio));
    const durs = await Promise.all(all.map(probeDuration));
    const silentIdx = all.length; // مدخل anullsrc واحد يكفي للجميع الناقصين

    const inputsArg = all.map((p) => `-i "${p}"`).join(" ");
    const needSilent = audioFlags.some((a) => !a);
    const silentInput = needSilent ? `-f lavfi -t 0.1 -i anullsrc=channel_layout=stereo:sample_rate=44100` : "";

    // crop-fill (تملأ الإطار وتقصّ الزائد) بدل pad — تفادي الحواف السودا والفيديو
    // الصغير عند اختلاف أبعاد الفيديوهين. الهدف = أبعاد الفيديو الأساسي.
    const vParts = all.map((_, i) =>
      `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=${fps}[v${i}]`
    ).join(";");
    // لكل مقطع: مرجع الصوت = صوته إن وُجد، وإلا الصوت الصامت (apad ليطابق طول الفيديو).
    const aParts = all.map((_, i) =>
      audioFlags[i]
        ? `[${i}:a]aresample=44100[a${i}]`
        : `[${silentIdx}:a]apad=whole_dur=${durs[i].toFixed(3)}[a${i}]`
    ).join(";");
    const concatIn = all.map((_, i) => `[v${i}][a${i}]`).join("");
    const filter = `${vParts};${aParts};${concatIn}concat=n=${all.length}:v=1:a=1[v][a]`;

    const outPath = join(projectDir, "input_concat.mp4");
    await run(
      `"${FFMPEG}" -y ${inputsArg} ${silentInput} -filter_complex "${filter}" -map "[v]" -map "[a]" -c:v libx264 -preset fast -crf 20 -pix_fmt yuv420p -c:a aac -movflags +faststart "${outPath}"`,
      { timeout: 1000 * 60 * 20 }
    );
    if (!existsSync(outPath)) throw new Error("فشل دمج الفيديوهات");

    // استبدل input.mp4 بالنسخة المدموجة، ثم احذف المشاريع المؤقّتة بالكامل.
    await unlink(inputPath).catch(() => {});
    await rename(outPath, inputPath);
    for (const tid of extraProjectIds) {
      await rm(join(projectsRoot, String(tid)), { recursive: true, force: true }).catch(() => {});
    }

    const metaPath = join(projectDir, "meta.json");
    let meta = {};
    try { meta = JSON.parse(await readFile(metaPath, "utf-8")); } catch {}
    meta.fileSize = statSync(inputPath).size;
    meta.concatenatedParts = extraPaths.length + 1;
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    return NextResponse.json({ success: true, parts: extraPaths.length + 1 });
  } catch (err) {
    console.error("[concat-extra-videos]", err);
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
