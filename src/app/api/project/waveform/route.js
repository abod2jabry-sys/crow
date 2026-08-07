import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile, stat as fsStat } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { exec } from "child_process";
import { activeInputPath } from "@/lib/enhanced-audio";

export const dynamic = "force-dynamic";

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

function runCmd(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { maxBuffer: 100 * 1024 * 1024, env: ENV }, (err, stdout, stderr) => {
      resolve({ stdout, stderr, error: err });
    });
  });
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  const samples = parseInt(searchParams.get("samples") || "800");

  if (!projectId) {
    return NextResponse.json({ error: "id required" }, { status: 400 });
  }

  const projectDir = join(PROJECTS_ROOT, projectId);
  const waveformPath = join(projectDir, "waveform.json");

  const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
  // ⚠️ ممنوع الاعتماد على meta.inputPath خاماً: هو **مسار مطلق** مخزَّن وقت
  // الرفع، فيبطل لو تغيّر اسم مستخدم النظام أو نُقل المجلد أو انتقلت المشاريع
  // لقرص مشترك — والنتيجة أن الموجة الصوتية تختفي من التايم لاين بلا سبب ظاهر
  // (حصل فعلاً: مشاريع محفوظة بمسار /Users/<اسم قديم>/…).
  // activeInputPath يحلّ المسار من مجلد المشروع ويحترم زر الصوت المحسّن.
  const inputPath = activeInputPath(projectDir, meta);

  if (!inputPath || !existsSync(inputPath)) {
    return NextResponse.json({ error: "Video file not found" }, { status: 404 });
  }

  // Cache invalidation by mtime: user reported "الصوت في التايم لاين مو
  // متماشي مع الفديو بدقة" — the waveform was rendered from a stale audio
  // sample (e.g., re-uploaded video, recut input). Compare the cached
  // waveform's mtime to the input file's mtime; if input is newer, drop
  // the cache and regenerate so the bars line up with the actual audio.
  if (existsSync(waveformPath)) {
    try {
      const cached = JSON.parse(await readFile(waveformPath, "utf-8"));
      const inputStat = await fsStat(inputPath);
      const cacheStat = await fsStat(waveformPath);
      // Cache hit needs THREE matches: file mtime AND stamped inputMtime
      // AND the sample count the caller asked for. Without the sample
      // check, an old 400-sample cache would be served forever to a
      // timeline that asks for 1200 — visually that's a low-resolution
      // waveform that drifts from the video clips.
      if (
        cacheStat.mtimeMs >= inputStat.mtimeMs
        && cached.inputMtime === inputStat.mtimeMs
        && (cached.samples === samples || cached.waveform?.length === samples)
      ) {
        return NextResponse.json(cached);
      }
    } catch { /* fall through to regenerate */ }
  }

  // Extract raw audio samples as 8-bit unsigned PCM
  // Use loudnorm + pick strongest channel (same logic as extractAudio)
  // to avoid silent waveform on single-channel stereo videos
  const rawPath = join(projectDir, "waveform_raw.pcm");

  // Detect channel imbalance
  let panFilter = "";
  try {
    const { stdout: chOut } = await runCmd(`ffprobe -v error -select_streams a:0 -show_entries stream=channels -of default=nw=1:nk=1 "${inputPath}"`);
    const channels = parseInt((chOut || "").trim(), 10) || 1;
    if (channels >= 2) {
      const levels = [];
      for (let c = 0; c < channels; c++) {
        const { stderr: volOut } = await runCmd(`ffmpeg -hide_banner -nostats -i "${inputPath}" -map 0:a:0 -af "pan=mono|c0=c${c},volumedetect" -vn -f null - 2>&1`);
        const m = (volOut || "").match(/mean_volume:\s*(-?[\d.]+)/);
        levels.push(m ? parseFloat(m[1]) : -99);
      }
      const maxLvl = Math.max(...levels);
      const minLvl = Math.min(...levels);
      if (maxLvl - minLvl > 10) {
        panFilter = `pan=mono|c0=c${levels.indexOf(maxLvl)},`;
      }
    }
  } catch(e) {}

  const cmd = `ffmpeg -y -i "${inputPath}" -af "${panFilter}loudnorm=I=-16:TP=-1.5:LRA=11" -ac 1 -ar 8000 -f u8 "${rawPath}"`;

  const { error } = await runCmd(cmd);
  if (error && !existsSync(rawPath)) {
    return NextResponse.json({ error: "Failed to extract audio" }, { status: 500 });
  }

  // Read raw PCM and downsample to desired number of samples
  const rawData = await readFile(rawPath);
  const totalSamples = rawData.length;
  const samplesPerBucket = Math.max(1, Math.floor(totalSamples / samples));

  const waveform = [];
  for (let i = 0; i < samples; i++) {
    const start = i * samplesPerBucket;
    const end = Math.min(start + samplesPerBucket, totalSamples);
    if (start >= totalSamples) break;

    let sum = 0;
    let max = 0;
    for (let j = start; j < end; j++) {
      const val = Math.abs(rawData[j] - 128); // center around 0
      sum += val;
      if (val > max) max = val;
    }
    const avg = sum / (end - start);
    // Normalize to 0-1
    waveform.push(Math.min(1, max / 128));
  }

  // Get actual duration from the PCM data we just extracted (8000 Hz = 8000 samples/sec)
  let duration = totalSamples / 8000;
  
  // Optionally, we can still fall back to video_info if something went very wrong,
  // but totalSamples is the most accurate reflection of the generated waveform.
  if (duration === 0) {
    try {
      const info = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8"));
      duration = info.duration || 0;
    } catch(e) {}
  }

  // Stamp the input mtime on the cache so a future request can compare and
  // regenerate when the source video has been re-uploaded or re-encoded.
  let inputMtime = 0;
  try { inputMtime = (await fsStat(inputPath)).mtimeMs; } catch {}
  const result = { waveform, duration, samples: waveform.length, inputMtime };

  // Cache
  await writeFile(waveformPath, JSON.stringify(result));

  // Cleanup raw
  try { const { unlink } = await import("fs/promises"); await unlink(rawPath); } catch(e) {}

  return NextResponse.json(result);
}
