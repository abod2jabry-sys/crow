// generate-hook-track — محرّك "هوك 6" (تتبّع وجه المتحدث خلال الهوك).
//
// يقصّ نافذة الهوك (أول جملة) من cut.mp4 ويتتبّع وجه المتحدث (zoom+pan يبقي
// الراس مسنتر) عبر scripts/face_track_hook.py، وينتج hook6.mp4 (صامت) يُعرض
// مسبقاً فوق الفيديو خلال الهوك — نفس نمط hook5 ⇒ معاينة==رندر مضمونة.
//
// المدخل: { projectId, durationSec?, zoom? }
// المخرج: { success, video:"hook6.mp4", durationSec, frames, detect_rate }
// يحدّث meta.json: hook6 = { video, durationSec, fps, builtAt }.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { spawn } from "child_process";
import { promisify } from "util";
import { exec } from "child_process";
import { join } from "path";
import { existsSync } from "fs";
import { readFile, writeFile, unlink } from "fs/promises";
import { buildHookLines, mergeFirstSentence } from "@/lib/accum-hook";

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

    const meta0 = (await readJson(join(projectDir, "meta.json"))) || {};
    const inputPath = meta0?.inputPath;
    const segData = await readJson(join(projectDir, "final_segments.json"));
    const segments = segData?.segments || (Array.isArray(segData) ? segData : null);

    // مدة الهوك = نهاية أول جملة (من الكابشن الحالي) + هامش، بحدّ أدنى 3.5 وأعلى 8.
    const capRaw = await readJson(join(projectDir, "captions.json"));
    const captions = capRaw?.captions || (Array.isArray(capRaw) ? capRaw : []);
    let sentenceEnd = 3.5;
    try {
      const h = buildHookLines(mergeFirstSentence(captions));
      if (h && Number.isFinite(h.end)) sentenceEnd = h.end;
    } catch { /* fallback تحت */ }
    const durationSec = clamp(num(body.durationSec, sentenceEnd + 0.4), 1.5, 8);
    const zoom = num(body.zoom, 1.18);

    // توقيع محتوى نافذة الهوك = المقاطع المغطّية (مدى input) + المدة. أي قص/حذف
    // في البداية يغيّر التوقيع ⇒ يُعاد البناء على المحتوى الجديد (لا لقطة قديمة).
    let srcSig = null;
    if (segments && segments.length) {
      let acc = 0; const parts = [];
      for (const s of segments) {
        if (acc >= durationSec + 0.3) break;
        parts.push(`${s.start}:${s.end}`);
        acc += (s.end - s.start);
      }
      srcSig = `${durationSec.toFixed(3)}|${parts.join(",")}`;
    }

    const output = join(projectDir, "hook6.mp4");
    // إن لم يتغيّر المحتوى ولا force ⇒ أعد الموجود (لا إعادة بناء — سريع).
    if (!body.force && srcSig && meta0.hook6?.srcSig === srcSig && existsSync(output)) {
      return NextResponse.json({ success: true, ...meta0.hook6, cached: true });
    }

    // ١) ابنِ نافذة الهوك من المقاطع الحالية + input (طازج يعكس القص في البداية).
    //    fallback لو ما فيه مقاطع: cut.mp4 ثم input.
    const hookSrc = join(projectDir, "hook6_src.mp4");
    if (segments && segments.length && inputPath && existsSync(inputPath)) {
      await buildOutputWindow(projectDir, inputPath, segments, durationSec, 30);
    } else {
      const cut = join(projectDir, "cut.mp4");
      const fallback = existsSync(cut) ? cut : inputPath;
      if (!fallback || !existsSync(fallback)) {
        return NextResponse.json({ error: "ما فيه فيديو مصدر. أعد المعالجة." }, { status: 400 });
      }
      await execAsync(
        `"${FFMPEG}" -y -i "${fallback}" -t ${durationSec.toFixed(3)} -an -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p "${hookSrc}" -loglevel error`,
        { maxBuffer: 1 << 26 }
      );
    }

    // ٢) تتبّع الوجه → hook6.mp4 (صامت).
    const result = await runTrack([
      join(process.cwd(), "scripts", "face_track_hook.py"),
      hookSrc, output, "none", FFMPEG,
      String(zoom), "1.3", "0.9", "0.46", "30", "480",
    ]);
    if (!result.ok) {
      console.error("[hook6] فشل التتبّع:", result.error);
      return NextResponse.json({ error: "تعذّر بناء لقطة تتبّع الوجه. حاول مرة ثانية." }, { status: 500 });
    }

    // ٣) اكتب الحالة في meta.
    const metaPath = join(projectDir, "meta.json");
    const meta = (await readJson(metaPath)) || {};
    meta.hook6 = {
      video: "hook6.mp4",
      durationSec,
      fps: 30,
      width: result.W,
      height: result.H,
      srcSig,
      builtAt: Date.now(),
    };
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    return NextResponse.json({
      success: true, ...meta.hook6, frames: result.frames, detect_rate: result.detect_rate,
    });
  } catch (err) {
    console.error("[hook6] خطأ:", err);
    return NextResponse.json({ error: "صار خطأ أثناء بناء الهوك. حاول مرة ثانية." }, { status: 500 });
  }
}

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

async function readJson(p) {
  try { return JSON.parse(await readFile(p, "utf-8")); } catch { return null; }
}

// يبني أول durationSec من الإخراج الحالي من input + المقاطع (نفس منطق concat
// الرندر: s.start/s.end مدى input). يعكس القص/الحذف في البداية مباشرة — بلا
// انتظار إعادة بناء cut.mp4 (الذي يُبنى عند التصدير فقط). صامت (-an).
async function buildOutputWindow(projectDir, inputPath, segments, durationSec, fps) {
  const limit = durationSec + 0.3;
  const parts = [];
  let acc = 0;
  for (let i = 0; i < segments.length && acc < limit; i++) {
    const s = segments[i];
    const segDur = s.end - s.start;
    if (!(segDur > 0)) continue;
    const take = Math.min(segDur, limit - acc);
    const part = join(projectDir, `hook6_part_${i}.mp4`);
    const preRoll = Math.max(0, s.start - 0.5).toFixed(3);
    const fineSeek = (s.start - parseFloat(preRoll)).toFixed(3);
    await execAsync(
      `"${FFMPEG}" -y -ss ${preRoll} -i "${inputPath}" -ss ${fineSeek} -t ${take.toFixed(3)} -map 0:v:0 -an -r ${fps} -vf "fps=${fps}" -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p "${part}" -loglevel error`,
      { maxBuffer: 1 << 26 }
    );
    parts.push(part);
    acc += take;
  }
  if (!parts.length) throw new Error("no segments for hook window");
  const out = join(projectDir, "hook6_src.mp4");
  if (parts.length === 1) {
    await execAsync(`"${FFMPEG}" -y -i "${parts[0]}" -c copy "${out}" -loglevel error`, { maxBuffer: 1 << 26 });
  } else {
    const listPath = join(projectDir, "hook6_src_list.txt");
    await writeFile(listPath, parts.map((p) => `file '${p}'`).join("\n"));
    await execAsync(
      `"${FFMPEG}" -y -fflags +genpts -f concat -safe 0 -i "${listPath}" -r ${fps} -c:v libx264 -preset veryfast -crf 18 -pix_fmt yuv420p -an "${out}" -loglevel error`,
      { maxBuffer: 1 << 26 }
    );
    await unlink(listPath).catch(() => {});
  }
  await Promise.all(parts.map((p) => unlink(p).catch(() => {})));
  return out;
}

function runTrack(args) {
  return new Promise((resolve) => {
    const child = spawn(PY, args, { cwd: process.cwd() });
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
  });
}
