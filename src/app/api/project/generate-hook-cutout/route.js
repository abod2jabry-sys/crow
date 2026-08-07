// generate-hook-cutout — محرّك "هوك 5" (الشخص المعزول فوق B-roll).
//
// يقص الشخص من نافذة الهوك (أول ثواني) ويركّبه فوق لقطة B-roll، وينتج mp4 واحد
// (بلا alpha — ffmpeg-static لا يرمّز alpha) تستهلكه المعاينة والرندر بالتساوي.
//
// المدخل: { projectId, brollUrl | brollPath, startSec?, durationSec?, fps? }
// المخرج: { success, video: "hook5.mp4", frames, width, height }
// يحدّث meta.json: hook5 = { video, broll, durationSec, fps, builtAt }.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { spawn, exec } from "child_process";
import { promisify } from "util";
import { join } from "path";
import { existsSync, statSync } from "fs";
import { readFile, writeFile, unlink } from "fs/promises";
import { createWriteStream } from "fs";
import { pipeline } from "stream/promises";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

const PY = process.env.HOOK_PY || "python3";
const FFMPEG = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");
const execAsync = promisify(exec);

export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId } = body;
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, String(projectId));
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    const durationSec = num(body.durationSec, 3.5);
    const fps = num(body.fps, 30);

    // مصدر فيديو الهوك لازم يكون **الـ output المقصوص** (لا الفيديو الخام) حتى
    // يتزامن الشخص المعزول مع الصوت في المعاينة (الـ output time):
    //   1) cut.mp4 إن وُجد (نفس مصدر الرندر).
    //   2) وإلا ابنِ أول ثواني الـ output من المقاطع (concat) — متزامن.
    //   3) وإلا (لا مقاطع) الفيديو الأصلي كحل أخير.
    const cut = join(projectDir, "cut.mp4");
    let cutVideo = existsSync(cut) ? cut : null;
    if (!cutVideo) {
      const meta = await readJson(join(projectDir, "meta.json"));
      const inputPath = meta?.inputPath;
      const hookSrc = join(projectDir, "hook_source.mp4");
      // أعد استخدام مصدر الهوك المبنيّ سابقاً طالما لا يزال أحدث من الفيديو الأصلي
      // (تغيير الخلفية/الخط لا يعيد بناءه = أسرع بكثير).
      if (existsSync(hookSrc) && inputPath && existsSync(inputPath) &&
          statSync(hookSrc).mtimeMs >= statSync(inputPath).mtimeMs) {
        cutVideo = hookSrc;
      } else {
        const segData = await readJson(join(projectDir, "final_segments.json"));
        const segments = segData?.segments || (Array.isArray(segData) ? segData : null);
        if (segments && segments.length && inputPath && existsSync(inputPath)) {
          try {
            cutVideo = await buildHookSource(projectDir, inputPath, segments, durationSec, fps);
          } catch { /* fallback تحت */ }
        }
        if (!cutVideo && inputPath && existsSync(inputPath)) cutVideo = inputPath;
      }
    }
    if (!cutVideo) {
      return NextResponse.json({ error: "ما فيه فيديو مصدر (cut.mp4 أو input). ارندر الفيديو مرة أو أعد المعالجة." }, { status: 400 });
    }

    // الخلفية: إمّا مسار محلي جاهز، أو URL (Pexels) نحمّله لملف بالمشروع.
    let brollPath = body.brollPath;
    if (brollPath && !existsSync(brollPath)) {
      const local = join(projectDir, brollPath);
      brollPath = existsSync(local) ? local : null;
    }
    if (!brollPath && body.brollUrl) {
      brollPath = await downloadBroll(body.brollUrl, projectDir);
    }
    // لا B-roll جديد → أعد استخدام B-roll الموجود (مثلاً عند تفعيل الخط الأبيض فقط).
    if (!brollPath) {
      const prevMeta = await readJson(join(projectDir, "meta.json"));
      const prev = prevMeta?.hook5?.broll;
      if (prev) brollPath = existsSync(prev) ? prev : join(projectDir, prev);
    }
    if (!brollPath || !existsSync(brollPath)) {
      return NextResponse.json({ error: "ما فيه لقطة B-roll للخلفية (brollUrl أو brollPath)" }, { status: 400 });
    }

    const output = join(projectDir, "hook5.mp4");
    const cfg = {
      cutVideo,
      broll: brollPath,
      output,
      model: join(process.cwd(), "scripts", "selfie_multiclass.tflite"),
      ffmpeg: FFMPEG,
      startSec: num(body.startSec, 0),
      durationSec,
      fps,
      feather: body.feather != null ? num(body.feather, 0.8) : undefined,
      smooth: num(body.smooth, 0.6),
      outline: !!body.outline,
      outlineWidth: num(body.outlineWidth, 12),
      maskCache: join(projectDir, "hook5_masks"),
      reuseMasks: true,
    };
    // اترك feather للسكربت يقرّره (0.3 مع الخط، 0.8 بدونه) ما لم يُمرَّر صراحةً.
    if (cfg.feather === undefined) delete cfg.feather;

    const result = await runCutout(cfg);
    if (!result.ok) {
      return NextResponse.json({ error: result.error || "فشل بناء الهوك" }, { status: 500 });
    }

    // اكتب حالة الهوك في meta (نسبي للمشروع حتى المعاينة/الرندر يحلّونه).
    const metaPath = join(projectDir, "meta.json");
    const meta = (await readJson(metaPath)) || {};
    meta.hook5 = {
      video: "hook5.mp4",
      broll: brollPath.startsWith(projectDir) ? brollPath.slice(projectDir.length + 1) : brollPath,
      durationSec: cfg.durationSec,
      fps: cfg.fps,
      outline: cfg.outline,
      width: result.width,
      height: result.height,
      builtAt: Date.now(),
    };
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    return NextResponse.json({ success: true, ...meta.hook5, frames: result.frames });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

async function readJson(p) {
  try { return JSON.parse(await readFile(p, "utf-8")); } catch { return null; }
}

async function downloadBroll(url, projectDir) {
  const ext = /\.(mp4|mov|webm|jpg|jpeg|png)(\?|$)/i.exec(url)?.[1]?.toLowerCase() || "mp4";
  const dest = join(projectDir, `hook5_broll.${ext}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error("تعذّر تحميل الـ B-roll");
  await pipeline(res.body, createWriteStream(dest));
  return dest;
}

// يبني أول (durationSec + هامش) ثانية من الـ output المقصوص بدمج المقاطع المحفوظة،
// حتى يتزامن الشخص المعزول مع المعاينة (output time) بدل الفيديو الخام (فيه السكتات).
// بلا صوت (-an) — الصوت يأتي من #cut في المعاينة/الرندر. veryfast لأنها ثوانٍ قليلة.
async function buildHookSource(projectDir, inputPath, segments, durationSec, fps) {
  // طول ثابت (يكفي أي هوك) فيُكاش الملف ويُعاد استخدامه لأي مدة لاحقاً.
  const limit = Math.max(durationSec + 0.5, 8);
  const parts = [];
  let acc = 0;
  for (let i = 0; i < segments.length && acc < limit; i++) {
    const s = segments[i];
    const segDur = s.end - s.start;
    if (!(segDur > 0)) continue;
    const take = Math.min(segDur, limit - acc);
    const part = join(projectDir, `hook_src_${i}.mp4`);
    const preRoll = Math.max(0, s.start - 0.5).toFixed(3);
    const fineSeek = (s.start - parseFloat(preRoll)).toFixed(3);
    await execAsync(`"${FFMPEG}" -y -ss ${preRoll} -i "${inputPath}" -ss ${fineSeek} -t ${take.toFixed(3)} -map 0:v:0 -an -r ${fps} -vf "fps=${fps}" -c:v libx264 -preset ultrafast -crf 20 "${part}" -loglevel error`, { maxBuffer: 1 << 26 });
    parts.push(part);
    acc += take;
  }
  if (!parts.length) throw new Error("no segments for hook source");
  const listPath = join(projectDir, "hook_src_list.txt");
  await writeFile(listPath, parts.map((p) => `file '${p}'`).join("\n"));
  const out = join(projectDir, "hook_source.mp4");
  await execAsync(`"${FFMPEG}" -y -fflags +genpts -f concat -safe 0 -i "${listPath}" -r ${fps} -c:v libx264 -preset ultrafast -crf 20 -an "${out}" -loglevel error`, { maxBuffer: 1 << 26 });
  await Promise.all(parts.map((p) => unlink(p).catch(() => {})));
  await unlink(listPath).catch(() => {});
  return out;
}

function runCutout(cfg) {
  return new Promise((resolve) => {
    const script = join(process.cwd(), "scripts", "hook_cutout.py");
    const child = spawn(PY, [script, "-"], { cwd: process.cwd() });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ ok: false, error: e.message }));
    child.on("close", () => {
      try {
        const line = out.trim().split("\n").filter(Boolean).pop() || "{}";
        resolve(JSON.parse(line));
      } catch {
        resolve({ ok: false, error: (err || out || "خطأ غير معروف").slice(-400) });
      }
    });
    child.stdin.write(JSON.stringify(cfg));
    child.stdin.end();
  });
}
