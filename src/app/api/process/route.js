import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile, writeFile, stat, readdir } from "fs/promises";
import { join } from "path";
import { exec } from "child_process";
import { analyzeContextAndHeadlines, proposeMotion, proposeUniformOverlays, splitLongSplitProposals, generateMotionCode } from "./ai-helpers";
import { generateTopMotion } from "@/lib/topmotion";
import { getFontFamily, DEFAULT_FONT_ID } from "@/lib/fonts";
import { claudeChat, lightModel } from "@/lib/claude";
import { internalHeaders } from "@/lib/internal-key";
import { findUserById } from "@/lib/auth";
import { chargeVideo, canChargeVideo } from "@/lib/credits";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";
import { trimSegmentTails, syncDecisionsToSegments } from "@/lib/tail-trim";
import { getSessionUser } from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { withSttSlot, reportSttLimit, reportSttThrottled } from "@/lib/render-queue";
import { INTERNAL_HEADER, getInternalKey } from "@/lib/internal-key";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // 5 minutes max for render

// ───── حصة الفيديوهات: حجز عند البدء، خصم عند الاكتمال ─────
// قاعدة المنتج: **لا يُخصم فيديو إلا إذا اكتملت المعالجة ووصل المستخدم للمحرّر.**
// فشلت المعالجة بالنص = ما راح عليه شي من حصته.
//
// لكن «فحص فقط عند البدء» يفتح ثغرة: رفعتان بنفس اللحظة تمرّان الفحص معاً
// وتتجاوزان الحصة. فنحجز المشروع في meta (videoReserved) ونعدّ المحجوزات
// غير المكتملة ضمن الفحص. الحجز مجرّد علم على القرص — لا يمسّ رصيد أحد.
const RESERVE_TTL_MS = 2 * 3600_000; // محجوز أقدم من ساعتين = مهجور، لا يُحتسب

async function countReservedVideos(ownerId, excludeProjectId) {
  let n = 0;
  try {
    const entries = await readdir(PROJECTS_ROOT, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || e.name === excludeProjectId) continue;
      try {
        const m = JSON.parse(await readFile(join(PROJECTS_ROOT, e.name, "meta.json"), "utf-8"));
        if (m.ownerId !== ownerId || m.videoCharged || !m.videoReserved) continue;
        if (Date.now() - (m.reservedAt || 0) > RESERVE_TTL_MS) continue;
        n++;
      } catch {} // ليس مشروعاً (podcasts/lipsync) أو meta تالفة — تخطَّ
    }
  } catch {}
  return n;
}

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin:/Users/abdalrhmanjabry/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

function runCmd(cmd) {
  return new Promise((resolve, reject) => {
    exec(cmd, { maxBuffer: 50 * 1024 * 1024, env: ENV }, (err, stdout, stderr) => {
      resolve({ stdout, stderr, error: err });
    });
  });
}

// Step 0: Analyze video — uses ffprobe for accurate dimensions (per SKILL specs)
async function analyzeVideo(projectDir, inputPath) {
  // Run all 4 ffprobe calls in parallel — was sequential, wasted 4× round-trips
  const [dimsOut, durOut, fpsOut, codecOut] = await Promise.all([
    runCmd(`ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "${inputPath}"`).then(r => r.stdout),
    runCmd(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${inputPath}"`).then(r => r.stdout),
    runCmd(`ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 "${inputPath}"`).then(r => r.stdout),
    runCmd(`ffprobe -v error -select_streams v:0 -show_entries stream=codec_name -of csv=p=0 "${inputPath}"`).then(r => r.stdout),
  ]);

  const dimParts = (dimsOut || "").trim().split(",");
  const width = parseInt(dimParts[0]) || 1080;
  const height = parseInt(dimParts[1]) || 1920;

  const duration = parseFloat((durOut || "").trim()) || 60;

  const fpsParts = (fpsOut || "30/1").trim().split("/");
  const fps = fpsParts.length === 2 ? Math.round(parseInt(fpsParts[0]) / parseInt(fpsParts[1])) : 30;

  const codec = (codecOut || "h264").trim();

  const info = {
    width, height,
    orientation: width < height ? "portrait" : width > height ? "landscape" : "square",
    duration, fps, codec,
  };

  await writeFile(join(projectDir, "video_info.json"), JSON.stringify(info, null, 2));
  return info;
}

// Step 1: Extract audio
async function extractAudio(projectDir, inputPath) {
  const audioPath = join(projectDir, "audio.wav");

  // Detect channel layout and pick the strongest channel.
  // Many phone/lavalier recordings have speech on ONE channel only; naive
  // `-ac 1` downmix averages with a silent channel, halving the volume and
  // causing STT to miss quiet sections. We pick the loudest channel instead.
  let panFilter = null;
  try {
    const { stdout: probeOut } = await runCmd(
      `ffprobe -v error -select_streams a:0 -show_entries stream=channels -of default=nw=1:nk=1 "${inputPath}"`
    );
    const channels = parseInt((probeOut || "").trim(), 10) || 1;
    if (channels >= 2) {
      // Measure mean volume of each channel — run all probes in parallel (was sequential)
      const levelProbes = Array.from({ length: channels }, (_, c) =>
        runCmd(`ffmpeg -hide_banner -nostats -i "${inputPath}" -map 0:a:0 -af "pan=mono|c0=c${c},volumedetect" -vn -f null - 2>&1`)
          .then(({ stderr }) => {
            const m = (stderr || "").match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
            return m ? parseFloat(m[1]) : -99;
          })
      );
      const levels = await Promise.all(levelProbes);
      const maxLevel = Math.max(...levels);
      const minLevel = Math.min(...levels);
      console.log(`[extractAudio] ${channels}ch levels:`, levels.map(l => l.toFixed(1)+"dB").join(", "));

      // If channels differ by more than 10dB, pick the loudest one.
      // Otherwise, use a proper balanced downmix that doesn't halve volume.
      if (maxLevel - minLevel > 10) {
        const bestCh = levels.indexOf(maxLevel);
        panFilter = `pan=mono|c0=c${bestCh}`;
        console.log(`[extractAudio] Imbalanced channels — picking c${bestCh} (${maxLevel.toFixed(1)}dB)`);
      } else {
        // Sum instead of average so we don't lose 3-6dB on balanced stereo
        panFilter = channels === 2 ? "pan=mono|c0=0.5*c0+0.5*c1" : `pan=mono|c0=${Array.from({length:channels},(_,i)=>`${(1/channels).toFixed(4)}*c${i}`).join("+")}`;
      }
    }
  } catch(e) {
    console.error("[extractAudio] Channel detection failed, falling back to -ac 1:", e.message);
  }

  // Build command. Add loudnorm so quiet speech isn't missed by STT services.
  const af = panFilter
    ? `-af "${panFilter},loudnorm=I=-16:TP=-1.5:LRA=11"`
    : `-ac 1 -af "loudnorm=I=-16:TP=-1.5:LRA=11"`;
  const cmd = `ffmpeg -y -i "${inputPath}" -vn ${af} -acodec pcm_s16le -ar 16000 "${audioPath}"`;
  await runCmd(cmd);
  return audioPath;
}

// Audio Enhancement — FFmpeg filters
// Goal (per user): voice averages around -5 dB (NOT LUFS — actual RMS),
// low frequencies cleaned, peaks safe, and if source is mono it gets
// duplicated to BOTH stereo channels so the speaker isn't heard from one
// side only.
async function enhanceAudio(projectDir, inputPath) {
  const enhancedPath = join(projectDir, "enhanced_audio.wav");
  // User reported the previous chain wasn't actually clearing the voice
  // ("ميزة تحسين الصوت حاسس انه مو فعاله"). The new chain is much more
  // aggressive on noise + sibilance + dynamic range:
  //   1. afftdn — frequency-domain denoiser (removes ambient hum, AC,
  //      keyboard noise) — MUCH stronger than highpass alone.
  //   2. anlmdn — non-local-means denoise as a second pass (catches
  //      stationary noise the FFT pass missed).
  //   3. highpass/lowpass — final low-end rumble + ultrasonic kill.
  //   4. firequalizer — gentle 4 kHz boost (intelligibility band) +
  //      tame 6.5 kHz sibilance (built-in de-essing without a side-chain).
  //   5. acompressor — ratio 4:1 at -22 dB so quiet syllables come up.
  //   6. loudnorm — broadcast-grade I=-14 LUFS (louder than -16, suits
  //      social media phone speakers) with two-pass disabled (one-pass
  //      is fast enough and the difference is inaudible for speech).
  //   7. alimiter — final ceiling at -1 dBFS so no clipping reaches the
  //      MP4 muxer.
  const filters = [
    "aformat=channel_layouts=stereo",
    "pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1",
    "afftdn=nr=20:nf=-30:tn=1",
    "anlmdn=s=0.0006:p=0.002:r=0.006",
    "highpass=f=85",
    "lowpass=f=14000",
    // de-ess + presence boost. firequalizer's gain function is in dB.
    "firequalizer=gain='if(lt(f,100),-6,if(lt(f,4500),0,if(lt(f,5500),3,if(lt(f,7000),-4,0))))'",
    "acompressor=threshold=-22dB:ratio=4:attack=5:release=120:makeup=4",
    "loudnorm=I=-14:TP=-1.5:LRA=9",
    "alimiter=limit=-1.0:attack=5:release=50",
  ].join(",");
  const cmd = `ffmpeg -y -i "${inputPath}" -af "${filters}" -ac 2 -c:a pcm_s16le "${enhancedPath}"`;
  try {
    await runCmd(cmd);
    return enhancedPath;
  } catch(e) {
    console.error("Audio enhancement failed, using original:", e.message);
    return null;
  }
}

// Build a video whose audio track is the enhanced version. Returns path to
// the new file (or the original if anything fails). Used by the render step
// only when the user has the "Audio Enhancement" toggle ON in Effects.
async function buildEnhancedInput(projectDir, inputPath) {
  // Helper: find a working original input file for this project.
  // Handles the case where `inputPath` itself is stale (e.g. points at a previously
  // enhanced file that was deleted). We probe the usual original file names.
  async function resolveOriginalInput() {
    const candidates = [];
    // current value (if it exists, prefer it)
    if (inputPath) candidates.push(inputPath);
    // common original names produced by the upload route
    for (const ext of ["mp4", "mov", "webm", "mkv", "m4v"]) {
      candidates.push(join(projectDir, `input.${ext}`));
    }
    for (const p of candidates) {
      try { await stat(p); return p; } catch {}
    }
    return null;
  }

  try {
    const realInput = await resolveOriginalInput();
    if (!realInput) {
      console.error("[buildEnhancedInput] no input video found in project dir, skipping enhance");
      return inputPath;
    }

    const enhancedAudio = join(projectDir, "enhanced_audio.wav");
    try {
      const audioStat = await stat(enhancedAudio);
      if (audioStat.size === 0) return realInput; // empty audio file = nothing to mux
    } catch { return realInput; } // no enhanced track → use original

    const outPath = join(projectDir, "input_enhanced.mp4");
    try {
      const origStat = await stat(realInput);
      const outStat = await stat(outPath).catch(() => null);
      // Skip re-muxing if enhanced mp4 is already newer than the original
      if (outStat && outStat.size > 0 && outStat.mtimeMs >= origStat.mtimeMs) return outPath;
    } catch {}

    // Copy video stream, replace audio with enhanced WAV, re-encode to AAC stereo
    const cmd = `ffmpeg -y -i "${realInput}" -i "${enhancedAudio}" -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -ac 2 -shortest "${outPath}"`;
    await runCmd(cmd);
    // Verify the output was actually produced and non-empty
    const outStat = await stat(outPath).catch(() => null);
    if (!outStat || outStat.size === 0) {
      console.error("[buildEnhancedInput] ffmpeg produced no output, falling back to original");
      return realInput;
    }
    return outPath;
  } catch (e) {
    console.error("[buildEnhancedInput] failed, falling back to original:", e.message);
    // Try to at least fall back to a real file, not the (possibly stale) inputPath
    try {
      const p = await resolveOriginalInput();
      if (p) return p;
    } catch {}
    return inputPath;
  }
}

// Step 2: Detect silences — threshold -32dB, minimum duration 0.4s.
// User complaint (May 2026): "السكتات ما عم تنمسح" — short pauses (e.g.
// 0.4-0.5s "umm" gaps) were sliding through the old -35dB / 0.6s window
// and staying inside kept segments. Tightened both knobs:
//   noise: -35dB → -32dB so quiet-but-non-zero ambient hum still counts
//                  as silence (mic preamp noise, room tone)
//   d:     0.6s  → 0.4s  so the typical short Arabic mid-sentence pause
//                  ("uhh", "yaani") gets cut.
// We deliberately stay above -25dB (the level that previously chopped
// real whispers); -32dB is the sweet spot found in production.
async function detectSilences(projectDir, inputPath) {
  const cmd = `ffmpeg -i "${inputPath}" -af silencedetect=noise=-32dB:d=0.4 -f null - 2>&1`;
  const { stdout, stderr } = await runCmd(cmd);
  const output = (stderr || "") + (stdout || "");

  const silences = [];
  const lines = output.split("\n");

  for (const line of lines) {
    if (line.includes("silence_start")) {
      const match = line.match(/silence_start:\s*([\d.]+)/);
      if (match) silences.push({ start: parseFloat(match[1]), end: null, duration: null });
    }
    if (line.includes("silence_end")) {
      const endMatch = line.match(/silence_end:\s*([\d.]+)/);
      const durMatch = line.match(/silence_duration:\s*([\d.]+)/);
      if (endMatch && silences.length > 0 && silences[silences.length - 1].end === null) {
        silences[silences.length - 1].end = parseFloat(endMatch[1]);
        silences[silences.length - 1].duration = durMatch ? parseFloat(durMatch[1]) : null;
      }
    }
  }

  const complete = silences.filter((s) => s.end !== null);
  await writeFile(join(projectDir, "silences.json"), JSON.stringify(complete, null, 2));
  return complete;
}

// Step 3: Transcription — ElevenLabs Scribe v2 (user spec).
// Bilingual (Arabic + English mixing), word-level timestamps.
// ⚠️ Scribe v2 يسقط مقاطع كبيرة من الملفات الطويلة (>~90ث) → نقطّع الصوت لمقاطع
// ~60ث ونفرّغ كل واحد ثم ندمج بإزاحة التوقيت، فيغطّي كل الفيديو (نفس المودل).
// We keep Speechmatics dual-pass as a fallback if ElevenLabs is missing.
async function transcribeAudio(projectDir) {
  const audioPath = join(projectDir, "audio.wav");
  const elevenLabsKey = process.env.ELEVENLABS_API_KEY;
  const speechmaticsKey = process.env.SPEECHMATICS_API_KEY;

  let words = null;

  // ── Primary: ElevenLabs Scribe v2 ─────────────────────────────────────
  // Model: `scribe_v2_experimental` — the newest model, best for
  // bilingual content (Arabic with English loan-words). Auto-detects
  // languages, returns word-level timestamps natively.
  if (elevenLabsKey) {
    try {
      // ⚠️ Scribe v2 يسقط مقاطع كبيرة من الملفات الطويلة (٤ دقائق → ~نص الكلام
      // فقط، فجوات ٣٠–٤٠ث). مثبت: نفس المقطع المعزول يُفرَّغ كاملاً. الحل: نقطّع
      // الصوت لمقاطع ~٩٠ث بتداخل ٣ث، نفرّغ كل واحد عبر Scribe v2، ثم ندمج بإزاحة
      // التوقيت — فيغطّي كل الفيديو مع بقاء نفس المودل.
      const durOut = await runCmd(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${audioPath}"`);
      const audioDur = parseFloat((durOut.stdout || "").trim()) || 0;
      // مقاطع أقصر = تغطية أكمل: Scribe v2 «يطوي» التكرار الفوري (التيكات المعادة)
      // ويُسقط ثوانيَ من الكلام على المقاطع الطويلة. 60s كان يُسقط تيكات كاملة
      // (مثبت: فجوة ١٣ث لثلاث إعادات للجملة الافتتاحية). 30s يلتقطها كلها.
      // قطع أصغر + توازٍ أعلى = زمن التفريغ يساوي زمن **قطعة واحدة** لا موجات.
      // القياس: فيديو ٨٣ث بـ(٣٠ث/٣ متزامنة) = ٣ قطع بموجة واحدة، الزمن ≈ ٣٠ث
      // (أبطأ قطعة). بـ(٢٠ث/٦) تصير ٥ قطع بموجة واحدة، الزمن ≈ ٢٠ث.
      // والفرق ينفجر مع الطويل: ٥ دقائق كانت ٤ موجات ⇒ صارت ٣ بقطع أقصر.
      // OVERLAP ثابت — هو ضمان عدم ضياع كلمة على حدّ القطع.
      // قابلة للضبط من البيئة: لو اشتكى ElevenLabs من المعدّل، خفّض STT_CONC
      // بلا تعديل كود.
      const CHUNK = Math.max(10, Number(process.env.STT_CHUNK_SEC) || 20);
      const OVERLAP = 3;
      // موازاة محدودة: التفريغ كان أبطأ خطوة بالبايبلاين (٤ دقائق فيديو ≈ ٢:٤٠)
      // لأن المقاطع كانت تُفرَّغ واحداً تلو الآخر مع مباعدة ٩٠٠ms لكل واحد. الآن
      // نطلق حتى STT_CONC طلبات متزامنة، لكن نُباعد **لحظات الإطلاق** فقط
      // (STT_GAP_MS) حتى لا نضرب حد المعدّل دفعة واحدة — مع بقاء retry/backoff
      // كشبكة أمان. النتيجة ~٣× أسرع بلا أي تغيير في جودة/تغطية التفريغ.
      // ٦ بدل ٣: مع قطع ٢٠ث تدخل معظم الفيديوهات في موجة واحدة.
      // والمباعدة نزلت لـ٢٥٠ms — بـ٤٠٠ms كان إطلاق ٦ طلبات يستهلك ٢.٤ث من
      // المكسب نفسه. retry/backoff في claudeChat/الطلب يبقى شبكة الأمان.
      const STT_CONC = Math.max(1, Number(process.env.STT_CONCURRENCY) || 6);
      const STT_GAP_MS = Math.max(0, Number(process.env.STT_GAP_MS) ?? 250) || 250;
      let _nextAt = 0;
      // بوابة إطلاق: تحجز لحظة بدء لكل طلب بفاصل ثابت عن سابقه (تسلسل البدء لا التنفيذ).
      const paceGate = async () => {
        const now = Date.now();
        const at = Math.max(now, _nextAt);
        _nextAt = at + STT_GAP_MS;
        if (at > now) await new Promise((r) => setTimeout(r, at - now));
      };
      // كل استدعاء يكتب ملفه المؤقت الخاص — الملف المشترك القديم (_stt_chunk.wav)
      // كان يمنع أي موازاة (الطلبات تدوس على بعضها).
      let _seq = 0;
      // retryLadder: تأخير كل محاولة. المقاطع الأساسية تستعمل السُلّم الكامل (فراغها
      // يعني فقدان كلام حقيقي). أما فجوات الصمت فتستعمل سُلّماً قصيراً: قياس فعلي
      // بيّن أن ١٠ فجوات صامتة كانت تستهلك ٤٠ استدعاء و٤٩ث لتُرجع ٥ كلمات فقط —
      // لأن كل فجوة صامتة تستنفد السُلّم كاملاً بلا فائدة. الفجوة تمريرة أمان
      // ثانية أصلاً (المقاطع غطّت الصوت مرة)، فمحاولتان تكفيان.
      // withSttSlot: سقف **عالمي** عبر كل المستخدمين. بدونه كان التوازي لكل طلب
      // فقط (٦)، فعشرة مستخدمين معاً = ٦٠ نداء ElevenLabs و٦٠ ffmpeg دفعة واحدة
      // ⇒ حدّ المعدّل عند المزوّد + إغراق المعالج. المستخدم الواحد يبقى سريعاً،
      // وتحت الضغط تتناقص حصّة الجميع بالتساوي بدل الانهيار.
      // نداء Scribe واحد. `preCut` = ملف قُصّ مسبقاً (الوضع الشائع) فلا نُطلق
      // ffmpeg هنا إطلاقاً؛ وإلا نقصّ عند الطلب (فجوات الصمت فقط، وهي قليلة).
      const elevenChunk = async (startSec, durSec, retryLadder = [0, 1800, 4000, 7000], preCut = null) => withSttSlot(async () => {
        const chunkPath = preCut || join(projectDir, `_stt_chunk_${_seq++}.wav`);
        try {
          await paceGate();
          if (!preCut) {
            await runCmd(`ffmpeg -y -ss ${startSec.toFixed(3)} -t ${durSec.toFixed(3)} -i "${audioPath}" -ac 1 -ar 16000 "${chunkPath}" -loglevel error`);
          }
          // fetch أصلي بدل إطلاق curl: النداء نفسه انتظار شبكة بلا ثقل، لكن
          // **إطلاق العملية** يكلّف ~٩ms ذاكرة وجدول عمليات لكل قطعة. بـ٣٠ قطعة
          // × ١٠ مستخدمين = ٣٠٠ عملية curl بلا داع. fetch = صفر عمليات.
          const callScribe = async () => {
            const form = new FormData();
            form.append("file", new Blob([await readFile(chunkPath)]), "chunk.wav");
            form.append("model_id", "scribe_v2");
            form.append("tag_audio_events", "false");
            form.append("diarize", "false");
            form.append("timestamps_granularity", "word");
            const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
              method: "POST",
              headers: { "xi-api-key": elevenLabsKey },
              body: form,
              signal: AbortSignal.timeout(120_000),
            });
            // المزوّد يعلن حدّه في الترويسات — نضبط السقف العالمي منه بدل تخمين رقم.
            reportSttLimit(r.headers.get("maximum-concurrent-requests"));
            if (r.status === 429) { reportSttThrottled(); return { error: "rate_limited" }; }
            return r.json().catch(() => ({}));
          };
          // retry بـbackoff أقوى: Scribe يرجع خطأ/فراغ عند حدّ المعدّل (نافذة ~دقيقة)
          // فتأخير ٢-٣ث لا يكفي. نعيد المحاولة بتأخير متصاعد (حتى ~١٣ث) قبل قبول الفراغ
          // (صمت فعلي). للمقاطع القصيرة جداً (<1.5ث) لا نطيل — غالباً صامتة.
          const DELAYS = retryLadder;
          let lastErr = null;
          for (let attempt = 0; attempt < DELAYS.length; attempt++) {
            if (DELAYS[attempt]) await new Promise((r) => setTimeout(r, DELAYS[attempt]));
            let resp;
            try { resp = await callScribe(); } catch { resp = {}; }
            if (resp.detail || resp.error) { lastErr = resp.detail || resp.error; continue; }
            const words = (resp.words || []).map((w) => (w.type === "word" && w.start != null)
              ? { ...w, start: w.start + startSec, end: (w.end ?? w.start) + startSec }
              : w);
            if (words.some((w) => w.type === "word") || durSec < 1.5 || attempt === DELAYS.length - 1) return words;
          }
          if (lastErr) throw new Error(String(lastErr));
          return [];
        } finally {
          // الملفات المقصوصة مسبقاً تُنظَّف دفعة واحدة بعد انتهاء كل المقاطع.
          if (!preCut) await runCmd(`rm -f "${chunkPath}"`).catch(() => {});
        }
      });
      // تنفيذ مهام بموازاة محدودة مع الحفاظ على ترتيب النتائج حسب الإدخال.
      const runPool = async (tasks, limit) => {
        const out = new Array(tasks.length);
        let idx = 0;
        await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, async () => {
          for (let i = idx++; i < tasks.length; i = idx++) out[i] = await tasks[i]();
        }));
        return out;
      };
      let rw;
      if (audioDur <= CHUNK + 8) {
        console.log(`[transcribe] ElevenLabs Scribe v2 (single, ${audioDur.toFixed(0)}s)...`);
        rw = await elevenChunk(0, audioDur || 3600);
      } else {
        const nChunks = Math.ceil(audioDur / CHUNK);
        console.log(`[transcribe] ElevenLabs Scribe v2 (chunked ${nChunks}×, ${audioDur.toFixed(0)}s, ${STT_CONC}× متوازي)...`);
        // المقاطع مستقلة تماماً (كل واحد يزيح توقيته بنفسه) → نفرّغها بالتوازي.
        // قصّ **كل** المقاطع بعملية ffmpeg **واحدة** (مخرجات متعددة، لكل واحد
        // ‎-ss/-t‎ خاصّ به). كان لكل مقطع عمليته: قياس فعلي على صوت ٢٠٠ث →
        // ١١ عملية = ٥٢١ms مقابل عملية واحدة = ٣٢ms (‎١٦×‎ أسرع)، والمخرجات
        // متطابقة بايت-ببايت. المكسب يتضاعف مع كل مستخدم متزامن.
        const cuts = [];
        for (let s = 0; s < audioDur; s += CHUNK) {
          const st = s === 0 ? 0 : s - OVERLAP;
          const d = Math.min(CHUNK + OVERLAP, audioDur - st);
          if (d < 0.5) break;
          cuts.push({ st, d, path: join(projectDir, `_stt_chunk_${_seq++}.wav`) });
        }
        const outArgs = cuts
          .map((c) => ` -ss ${c.st.toFixed(3)} -t ${c.d.toFixed(3)} -ac 1 -ar 16000 "${c.path}"`)
          .join("");
        await runCmd(`ffmpeg -y -i "${audioPath}"${outArgs} -loglevel error`);
        const jobs = cuts.map((c) => () => elevenChunk(c.st, c.d, undefined, c.path));
        const all = (await runPool(jobs, STT_CONC)).flatMap((r) => r || []);
        // تنظيف دفعة واحدة (أمر واحد بدل أمر لكل مقطع).
        await runCmd(`rm -f ${cuts.map((c) => `"${c.path}"`).join(" ")}`).catch(() => {});
        // رتّب زمنياً + أزِل تكرار مناطق التداخل (نفس النص يبدأ خلال 0.5ث من السابق).
        const wonly = all.filter((w) => w.type === "word" && w.start != null).sort((a, b) => a.start - b.start);
        rw = wonly.filter((w, i) => !(i > 0 && (wonly[i - 1].text || "").trim() === (w.text || "").trim() && Math.abs(wonly[i - 1].start - w.start) < 0.5));
      }

      // ── تمريرة ملء الفجوات ── Scribe يسقط كلمات حتى داخل المقاطع (مثبت: فجوة
      // فيها ٣-٤ كلمات تُفرَّغ كاملة معزولة، غير حتمي). فحص الصوت (mean/max) لا
      // يميّز الكلام الهادئ عن الصمت (وقفة فيها transient عالٍ)، فالطريقة الموثوقة
      // الوحيدة: نعيد تفريغ **كل** فجوة ≥4ث معزولة — الصامتة ترجع صفر بلا ضرر.
      {
        const wl = rw.filter((w) => w.type === "word" && w.start != null).sort((a, b) => a.start - b.start);
        // الفجوات مستقلة عن بعضها كذلك → بالتوازي (كانت تسلسلية، حتى ٨٠ استدعاء).
        const gapJobs = [];
        for (let i = 0; i < wl.length - 1 && gapJobs.length < 80; i++) {
          const gs = wl[i].end, ge = wl[i + 1].start;
          if (ge - gs < 4) continue;
          gapJobs.push(async () => {
            try {
              return (await elevenChunk(Math.max(0, gs - 0.3), (ge - gs) + 0.6, [0, 1800]))
                .filter((w) => w.type === "word" && w.start != null);
            } catch { return []; /* فشل فجوة واحدة لا يوقف الباقي */ }
          });
        }
        const fills = (await runPool(gapJobs, STT_CONC)).flatMap((r) => r || []);
        if (fills.length) {
          console.log(`[transcribe] ملء الفجوات: +${fills.length} كلمة`);
          const merged = [...wl, ...fills].sort((a, b) => a.start - b.start);
          rw = merged.filter((w, i) => !(i > 0 && (merged[i - 1].text || "").trim() === (w.text || "").trim() && Math.abs(merged[i - 1].start - w.start) < 0.5));
        }
      }
      // كل استدعاء ينظّف ملفه في finally؛ هذا مسح احتياطي لأي بقايا (فشل مفاجئ).
      await runCmd(`rm -f "${join(projectDir, "_stt_chunk_")}"*.wav`).catch(() => {});
      // ElevenLabs returns "word" and "spacing"/"audio_event" entries.
      // We want only `type === "word"` (skip spaces, music tags, etc).
      // ElevenLabs-specific hallucination filter:
      // The model frequently misreads breath sounds / short pauses as "la", "La",
      // "the", "a", "an", etc. when the surrounding speech is Arabic.
      // Strategy: drop any word whose Latin content is a known filler AND whose
      // neighbouring words are Arabic (not an intentional English term).
      const ELEVENLABS_FILLERS = new Set([
        "la", "la,", "la.", "laa", "lah",   // breath-sound mis-hear (very common)
        "the", "a", "an", "of", "and", "or", "but", "so", "mm", "hmm",
        "uh", "um", "oh", "ah", "eh",
      ]);
      // Known real English terms — keep even if they look like "la"
      const KEEP_LATIN = new Set([
        "b-roll", "broll", "motion", "ai", "api", "ui", "ux", "seo",
        "ok", "okay", "yes", "no", // might be genuine
      ]);
      const isArabicWord = (txt) => /[؀-ۿ]/.test(txt || "");
      const rawWords = rw
        .filter(w => w.type === "word" && (w.text || "").trim())
        .map(w => ({ start_time: w.start, end_time: w.end, content: (w.text || "").trim() }));

      let filteredCount = 0;
      words = rawWords.filter((w, i) => {
        const lower = w.content.toLowerCase().replace(/[.,،؟?!]/g, "");
        if (!ELEVENLABS_FILLERS.has(lower)) return true; // not a filler candidate
        if (KEEP_LATIN.has(lower)) return true;          // explicitly whitelisted
        // Duration guard. User reported important words getting cut. The
        // common case: ElevenLabs sometimes writes the user's actual
        // Arabic "لا" (no — content!) as Latin "la". The previous filter
        // dropped any "la" between Arabic words, deleting that "لا" too.
        // Real spoken "لا" / "آه" / "أه" / "أم" lasts 200-500ms; breath-sound
        // hallucinations are usually < 180ms with no actual phoneme. So we
        // only treat it as a hallucination when the duration is clearly
        // below speech length.
        const dur = (w.end_time || 0) - (w.start_time || 0);
        if (dur >= 0.18) return true; // long enough to be a real word
        const prevAr = i === 0 || isArabicWord(rawWords[i-1]?.content);
        const nextAr = i === rawWords.length-1 || isArabicWord(rawWords[i+1]?.content);
        if (prevAr || nextAr) {
          filteredCount++;
          console.log(`[transcribe] Dropped ElevenLabs filler "${w.content}" @${w.start_time.toFixed(2)}s (dur=${dur.toFixed(2)}s)`);
          return false;
        }
        return true;
      });
      console.log(`[transcribe] ElevenLabs Scribe v2: ${words.length} words (${filteredCount} fillers removed)`);
    } catch (e) {
      console.error("[transcribe] ElevenLabs failed:", e.message);
      words = null;
    }
  }

  // PRIMARY: Speechmatics — much more accurate for Arabic (no hallucinations, better timestamps)
  // USER BUG: English tech terms inside Arabic speech (AI, API, UI, app, Pro…)
  // were being dropped because `language: "ar"` tells Speechmatics to pick
  // Arabic only. Fix: enable translation/additional_vocab for common tech
  // loan-words so they survive transcription.
  // Bilingual vocabulary — English words Arabic content creators frequently
  // mix into their speech. Grouped by domain so it's easy to extend.
  const TECH_VOCAB = [
    // ——— AI & Tech
    "AI", "API", "UI", "UX", "SDK", "IDE", "OS", "iOS", "Android",
    "Mac", "MacBook", "Windows", "Linux", "PC", "CPU", "GPU", "RAM",
    "app", "apps", "software", "hardware", "web", "website", "site",
    "online", "offline", "cloud", "server", "database", "code", "coding",
    "bug", "debug", "update", "upgrade", "download", "upload", "install",
    "dark mode", "light mode", "pro", "premium", "free", "trial",
    "beta", "alpha", "plugin", "extension", "script",

    // ——— AI Tools & Models
    "ChatGPT", "GPT", "Claude", "Gemini", "Copilot", "Midjourney",
    "DALL-E", "Stable Diffusion", "Sora", "Runway", "OpenAI", "Anthropic",
    "prompt", "token", "model", "LLM", "chatbot",

    // ——— Social Media & Platforms
    "YouTube", "Shorts", "Instagram", "Reels", "Story", "Stories",
    "TikTok", "FYP", "Twitter", "X", "Facebook", "Snapchat", "Snap",
    "LinkedIn", "Telegram", "WhatsApp", "Discord", "Reddit", "Threads",
    "Pinterest", "Tumblr", "Twitch", "Clubhouse", "BeReal",
    "post", "posts", "reel", "feed", "timeline", "story", "live",
    "follower", "followers", "like", "likes", "share", "comment",
    "DM", "inbox", "hashtag", "trending", "viral", "algorithm",
    "content", "creator", "influencer", "vlog", "blog", "podcast",

    // ——— Browsers & Search
    "Google", "Chrome", "Safari", "Firefox", "Edge", "Opera", "Brave",

    // ——— Devices & Brands
    "iPhone", "iPad", "AirPods", "Apple", "Samsung", "Galaxy", "Pixel",
    "Huawei", "Xiaomi", "OnePlus", "Nokia", "Sony", "Dell", "HP",
    "Lenovo", "Asus", "Nintendo", "PlayStation", "PS5", "Xbox",
    "camera", "DSLR", "mirrorless", "lens", "tripod", "mic", "studio",

    // ——— Streaming & Entertainment
    "Netflix", "Disney", "HBO", "Amazon Prime", "Shahid", "Anghami",
    "Spotify", "SoundCloud", "Apple Music", "Deezer", "Audible",
    "stream", "streaming", "episode", "season", "trailer", "soundtrack",

    // ——— Business & Startups
    "CEO", "CTO", "CFO", "CMO", "COO", "HR", "PR", "VP", "founder",
    "startup", "business", "brand", "branding", "marketing", "SEO",
    "SEM", "ROI", "KPI", "B2B", "B2C", "SaaS", "MVP", "pitch",
    "investor", "VC", "funding", "exit", "IPO", "LLC",
    "manager", "team", "agency", "client", "customer", "user",

    // ——— Money & E-commerce
    "cash", "online payment", "PayPal", "Stripe", "Visa", "Mastercard",
    "STC Pay", "Apple Pay", "Google Pay", "e-commerce", "shopping",
    "Amazon", "Noon", "AliExpress", "Shein", "Temu", "eBay",
    "discount", "promo", "coupon", "sale", "Black Friday", "Cyber Monday",
    "delivery", "order", "checkout", "cart", "subscription",

    // ——— Productivity & Work
    "Zoom", "Teams", "Slack", "Notion", "Trello", "Asana", "Jira",
    "Figma", "Canva", "Photoshop", "Illustrator", "Premiere", "After Effects",
    "Final Cut", "DaVinci", "CapCut", "InShot", "VN",
    "Office", "Word", "Excel", "PowerPoint", "Google Docs", "Google Sheets",
    "Drive", "Dropbox", "OneDrive", "email", "meeting", "deadline",

    // ——— Fitness & Health
    "gym", "fitness", "workout", "cardio", "HIIT", "CrossFit", "yoga",
    "protein", "carbs", "fat", "calories", "cal", "keto", "vegan",
    "supplements", "vitamin", "omega", "diet", "weight", "kilo",

    // ——— Food & Drinks
    "coffee", "espresso", "latte", "cappuccino", "Americano", "matcha",
    "Starbucks", "McDonald", "KFC", "Burger King", "Subway", "Pizza Hut",
    "Domino", "pizza", "burger", "sandwich", "salad", "smoothie",

    // ——— Cars & Brands
    "BMW", "Mercedes", "Audi", "Tesla", "Toyota", "Honda", "Ford",
    "Chevrolet", "Hyundai", "Kia", "Nissan", "Lexus", "Porsche",
    "Ferrari", "Lamborghini", "Range Rover", "Jeep",

    // ——— Fashion & Luxury
    "Nike", "Adidas", "Puma", "Zara", "H&M", "Gucci", "Louis Vuitton",
    "Chanel", "Rolex", "outfit", "look", "style", "vibes",

    // ——— Travel
    "Airbnb", "Booking", "Uber", "Careem", "flight", "business class",
    "economy", "visa", "passport", "hotel", "resort", "vlog",

    // ——— Common Filler/Reaction Words
    "okay", "OK", "wow", "cool", "nice", "perfect", "amazing",
    "yes", "no", "sorry", "please", "hello", "hi", "bye",
    "mood", "vibe", "vibes", "level", "game changer", "must have",
    "trust me", "honestly", "literally", "basically", "exactly",
  ];
  // ── Helper: run one Speechmatics job and return words[] ──
  // Used twice: once for Arabic, once for English. No vocab, no hints —
  // Speechmatics's own model decides what each word is.
  async function runSpeechmatics(language) {
    const config = {
      type: "transcription",
      transcription_config: {
        language,
        operating_point: "enhanced",
      },
    };
    const submitCmd = `curl -s -X POST "https://asr.api.speechmatics.com/v2/jobs" \
      -H "Authorization: Bearer ${speechmaticsKey}" \
      -F data_file=@"${audioPath}" \
      -F 'config=${JSON.stringify(config).replace(/'/g, "'\\''")}'`;
    const { stdout: submitOut } = await runCmd(submitCmd);
    const submitRes = JSON.parse(submitOut);
    const jobId = submitRes.id;
    if (!jobId) throw new Error(`Speechmatics submit failed (${language}): ` + submitOut);
    console.log(`[transcribe] Speechmatics ${language} job:`, jobId);

    for (let attempt = 0; attempt < 24; attempt++) {
      await new Promise((r) => setTimeout(r, 5000));
      const statusCmd = `curl -s "https://asr.api.speechmatics.com/v2/jobs/${jobId}" -H "Authorization: Bearer ${speechmaticsKey}"`;
      const { stdout: statusOut } = await runCmd(statusCmd);
      const status = JSON.parse(statusOut).job?.status;
      if (status === "done") break;
      if (status === "rejected" || status === "deleted") throw new Error(`Job ${status} (${language})`);
    }
    const getCmd = `curl -s "https://asr.api.speechmatics.com/v2/jobs/${jobId}/transcript" -H "Authorization: Bearer ${speechmaticsKey}" -H "Accept: application/json"`;
    const { stdout: transcriptOut } = await runCmd(getCmd);
    const transcript = JSON.parse(transcriptOut);
    return (transcript.results || [])
      .filter(r => r.type === "word" && r.alternatives?.[0]?.content)
      .map(r => ({
        start_time: r.start_time,
        end_time: r.end_time,
        content: r.alternatives[0].content,
      }));
  }

  // FALLBACK: Speechmatics dual-pass (ar + en). Only runs if ElevenLabs
  // didn't return words (no key, network error, etc).
  if (!words && speechmaticsKey) {
    try {
      console.log("[transcribe] Speechmatics dual-pass (ar + en)...");
      let arWords = [], enWords = [];
      try { arWords = await runSpeechmatics("ar"); } catch (e) { console.error("[transcribe] AR pass failed:", e.message); }
      try { enWords = await runSpeechmatics("en"); } catch (e) { console.error("[transcribe] EN pass failed:", e.message); }
      console.log(`[transcribe] AR=${arWords.length} words, EN=${enWords.length} words`);

      // ── Merge: AR base + EN replaces/inserts where it's clearly a Latin word
      //
      // Two failure modes the merge has to handle:
      //   A) AR pass has a real Arabic word, EN pass hallucinated noise →
      //      keep AR, drop EN.
      //   B) AR pass mis-heard an English word as Arabic syllables (e.g. "AI"
      //      → "أيي"), EN pass got it right → REPLACE AR with EN, don't just
      //      drop EN.
      //
      // Strategy: walk the EN words. For each Latin EN word, find any AR
      // words that sit inside its time window (±50ms). If those AR words
      // are SHORT (1–4 Arabic chars) — a typical mis-hear of a 1–3 letter
      // English term — assume case (B) and replace them with the EN word.
      // Otherwise we have a real Arabic word: case (A), drop the EN.
      const HAS_LATIN = /[A-Za-z]/;
      const isShortArabic = (s) => {
        const arabicOnly = (s || "").replace(/[^؀-ۿ]/g, "");
        return arabicOnly.length > 0 && arabicOnly.length <= 4;
      };
      const arSet = new Set(arWords); // mutable: items removed when replaced
      const finalWords = new Set(arWords);
      let replacements = 0, inserts = 0;
      for (const ew of enWords) {
        if (!HAS_LATIN.test(ew.content)) continue;
        // AR words whose timestamp window touches this EN word
        const overlapping = [...arSet].filter(aw =>
          ew.start_time < aw.end_time + 0.05 && ew.end_time > aw.start_time - 0.05
        );
        if (overlapping.length === 0) {
          // Pure new English word in a gap — insert.
          finalWords.add(ew);
          inserts++;
          continue;
        }
        // Overlap exists. If every overlapping AR word is short (likely a
        // mis-hear of this English term) — replace them with the EN word.
        const allShortArabic = overlapping.every(aw => isShortArabic(aw.content));
        if (allShortArabic) {
          for (const aw of overlapping) {
            finalWords.delete(aw);
            arSet.delete(aw);
          }
          finalWords.add(ew);
          replacements++;
        }
        // else: AR has a real, long Arabic word here — drop EN (likely
        //       Whisper hallucination from the EN pass on Arabic audio).
      }
      words = [...finalWords].sort((a, b) => a.start_time - b.start_time);
      console.log(`[transcribe] Merged: ${words.length} words (replaced ${replacements} AR mis-hears, inserted ${inserts} new EN words)`);
    } catch (e) {
      console.error("[transcribe] Speechmatics dual-pass failed:", e.message);
      words = null;
    }
  }

  if (!words || words.length === 0) {
    throw new Error("Speechmatics returned 0 words (or both ar+en passes failed)");
  }

  // Build Speech Blocks using silencedetect boundaries (much more reliable than word gaps)
  // Whisper word timestamps often have 0 gaps even across real silences,
  // so we use FFmpeg silencedetect to find real pause points.
  {
  if (!words || words.length === 0) {
    throw new Error("Transcription failed — no words returned from ASR");
  }

  let silences = [];
  try {
    silences = JSON.parse(await readFile(join(projectDir, "silences.json"), "utf-8"));
  } catch(e) { console.log("[transcribe] No silences.json found, using word-gap fallback"); }

  // Build speech regions = gaps between silences (where someone is talking)
  // Each speech region becomes a block, then we assign words to it
  const blocks = [];

  if (silences.length > 0) {
    // Create speech regions from silence gaps
    const speechRegions = [];
    let regionStart = 0;
    for (const sil of silences.sort((a, b) => a.start - b.start)) {
      if (sil.start > regionStart + 0.2) {
        speechRegions.push({ start: regionStart, end: sil.start });
      }
      regionStart = sil.end;
    }
    // Last region after final silence
    const maxTime = words.length > 0 ? words[words.length - 1].end_time + 1 : regionStart + 10;
    if (regionStart < maxTime) {
      speechRegions.push({ start: regionStart, end: maxTime });
    }

    // Assign words to speech regions
    for (const region of speechRegions) {
      // Find words whose START falls within this region (with tolerance)
      const regionWords = words.filter(w =>
        w.start_time >= region.start - 0.3 && w.start_time <= region.end + 0.1
      );
      if (regionWords.length === 0) continue;

      // Fix inflated word timestamps: clamp each word to reasonable duration
      const fixedWords = regionWords.map((w, wi) => {
        let endTime = w.end_time;
        // If next word starts before this word "ends", clamp to next word's start
        if (wi < regionWords.length - 1) {
          endTime = Math.min(endTime, regionWords[wi + 1].start_time);
        }
        // Clamp to region end
        endTime = Math.min(endTime, region.end);
        // Max word duration = 1.5s (no word is spoken for longer than that)
        if (endTime - w.start_time > 1.5) {
          endTime = w.start_time + Math.min(endTime - w.start_time, 0.5);
        }
        return {
          start_time: Math.max(w.start_time, region.start),
          end_time: endTime,
          content: w.content,
        };
      });

      blocks.push({
        start: region.start,
        end: region.end,
        duration: region.end - region.start,
        text: fixedWords.map(w => w.content).join(' '),
        words: fixedWords,
      });
    }
    console.log(`[transcribe] Built ${blocks.length} blocks from ${speechRegions.length} speech regions (${silences.length} silences)`);
  } else {
    // Fallback: old method using word gaps
    let currentBlock = [];
    for (const word of words) {
      if (currentBlock.length > 0) {
        const lastWord = currentBlock[currentBlock.length - 1];
        const gap = word.start_time - lastWord.end_time;
        if (gap > 0.4) {
          blocks.push({
            start: currentBlock[0].start_time,
            end: lastWord.end_time,
            duration: lastWord.end_time - currentBlock[0].start_time,
            text: currentBlock.map(w => w.content).join(' '),
            words: currentBlock
          });
          currentBlock = [];
        }
      }
      currentBlock.push({ start_time: word.start_time, end_time: word.end_time, content: word.content });
    }
    if (currentBlock.length > 0) {
      blocks.push({
        start: currentBlock[0].start_time,
        end: currentBlock[currentBlock.length - 1].end_time,
        duration: currentBlock[currentBlock.length - 1].end_time - currentBlock[0].start_time,
        text: currentBlock.map(w => w.content).join(' '),
        words: currentBlock
      });
    }
    console.log(`[transcribe] Built ${blocks.length} blocks using word-gap fallback`);
  }

  // ——— MERGE FLOWING SPEECH ———
  // Speechmatics splits on tiny 0.4-1.0s pauses (breathing/emphasis), but these
  // are NOT real sentence boundaries. Merge adjacent blocks where the gap is
  // small enough to indicate continuous speech. This prevents tiny "قصير جداً"
  // fragments from being wrongly removed.
  //
  // Merge if: gap < 1.0s AND combined duration <= 8s (avoid building mega-blocks)
  const merged = [];
  for (const b of blocks) {
    const last = merged[merged.length - 1];
    if (!last) { merged.push({ ...b }); continue; }
    const gap = b.start - last.end;
    const combinedDur = (b.end - last.start);
    if (gap < 1.0 && combinedDur <= 8.0) {
      last.end = b.end;
      last.duration = last.end - last.start;
      last.text = (last.text + " " + b.text).trim();
      last.words = [...(last.words || []), ...(b.words || [])];
    } else {
      merged.push({ ...b });
    }
  }
  console.log(`[transcribe] Merged ${blocks.length} raw blocks → ${merged.length} flowing blocks`);

  // Save and return — shared by BOTH paths (silence-based and word-gap fallback)
  await writeFile(join(projectDir, "speech_blocks.json"), JSON.stringify(merged, null, 2));
  return merged;
  }
}

// Step 3.5: AI Text Correction — fix transcription errors before repetition detection
// Deterministic within-block restart trimmer. When the speaker restarts the
// opening sentence 1..N times inside ONE transcription block ("بنيت skill …
// بنيت skill … بنيت skill … فقط"), keep only the LAST clean take. Runs
// independently of the AI text-correction call so it works even when that call
// is skipped or fails (RC1). Validated to 100% precision across the project
// corpus. Returns the count of NEW markers set (0 = nothing changed).
const _WBR_FILLER = new Set(["يعني","و","بس","لا","اه","ام","ف","ثم","طيب","امم","ايه","اي","ها","وو","ووو","يه"]);
function _wbrNorm(w) {
  let t = (w || "").toLowerCase();
  t = t.replace(/[ً-ْٰ]/g, "");                       // diacritics
  t = t.replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه"); // unify
  t = t.replace(/[^؀-ۿa-z0-9\s]/g, "").trim();            // keep Arabic + Latin alnum
  return t.replace(/^(ال|ف|و|ب|ل)+/, "");                          // drop leading particles
}
function detectWithinBlockRestart(block) {
  const words = block.words;
  if (!Array.isArray(words) || words.length < 6) return -1;
  const sigs = words.map(x => _wbrNorm(x.content));

  // first real content word (skip leading filler/empties)
  let first = 0;
  while (first < sigs.length && (sigs[first].length < 2 || _WBR_FILLER.has(sigs[first]))) first++;
  if (first >= sigs.length - 3) return -1;

  // opening anchor: grow until >= 6 sig-chars AND >= 2 content words
  let a = first, anchorChars = 0, anchorWords = 0;
  while (a < sigs.length && (anchorChars < 6 || anchorWords < 2)) {
    if (sigs[a].length >= 2) { anchorChars += sigs[a].length; anchorWords++; }
    a++;
  }
  if (anchorWords < 2) return -1;
  const S = sigs.slice(first, a).join("");          // opening signature (no spaces → ASR-split tolerant)
  if (S.length < 6) return -1;

  // later positions where the opening signature recurs
  const positions = [];
  for (let j = a; j < sigs.length; j++) {
    if (sigs[j].length < 2) continue;
    let acc = "", k = j;
    while (k < sigs.length && acc.length < S.length) { acc += sigs[k]; k++; }
    if (acc.length < S.length) break;
    if (acc.slice(0, S.length) === S) positions.push(j);
  }
  if (positions.length === 0) return -1;
  const lastJ = positions[positions.length - 1];
  if (lastJ <= first) return -1;

  // kept (final) take must be substantial
  const keptContent = sigs.slice(lastJ).filter(s => s.length >= 2 && !_WBR_FILLER.has(s));
  if (keptContent.length < 3) return -1;

  // truncated last take guard: if the block ends mid-word the final restart is
  // incomplete — skip; block-dedup handles it. A trailing DASH ("بتقد–") is a
  // real ASR mid-word cutoff → always skip. A trailing ELLIPSIS ("تبعك...") is
  // usually cosmetic punctuation; only skip when the final take is itself short
  // (genuinely trailed off). Otherwise a complete sentence that ASR happened to
  // end with "..." would never get its restart trimmed (شكوى المستخدم: جملة
  // "من خلال بس فقط… من خلال فقط شات Claude…تبعك..." بقي تكرارها).
  const lastRaw = (words[words.length - 1].content || "").trim();
  if (/[-–—]$/.test(lastRaw)) return -1;
  if (/(\.\.\.|…)$/.test(lastRaw) && keptContent.length < 4) return -1;

  // unique-content guard: trimmed prefix must be ~subset of the kept take (pure
  // stutters). If the prefix carries distinct content not echoed later, it's a
  // list / real content → abort.
  //
  // الاستثناء (طلب المستخدم: تكرارات ملتصقة ما ينتبه لها): لو المرساة الغنية
  // تكررت والأذيال بينها **مكسورة** (تنتهي بـ ـ/-/–/...) فهي محاولات retake مو
  // قائمة، فالكلمات «الغريبة» مجرّد بقايا مكسورة → نرخّي الحارس ونقصّ للأخير.
  // مثال: "لا حتى من الدوبامين اللي بتاخدها مسـ. لا حتى من الدوبامين اللي عم
  // تاخده. لا حتى من الدوبامين اللي عم تاخذه من social media" → يبقى الأخير فقط.
  const _broken = (w) => {
    const t = (w || "").trim().replace(/[.،؟!]+$/u, "");
    return /[ـ\-–—]$/u.test(t) || /(\.\.\.|…)$/u.test((w || "").trim());
  };
  const prefixHasBroken = words.slice(first, lastJ).some((x) => _broken(x.content));
  const keptSet = new Set(keptContent);
  const prefixContent = sigs.slice(first, lastJ).filter(s => s.length >= 2 && !_WBR_FILLER.has(s));
  let stray = 0;
  for (const s of prefixContent) {
    const ok = keptSet.has(s) || [...keptSet].some(kk => kk.startsWith(s) || s.startsWith(kk));
    if (!ok) stray++;
  }
  if (stray > 1 && !prefixHasBroken) return -1;

  // ملاحظة: الحفاظ على النفي القيادي (فلا/لا/ما) قبل نقطة القص يتم موحّداً في
  // bakeWithinBlockTrims لكل المصادر (هذا الكاشف + AI [REPEAT_AT]).
  return lastJ;
}
function applyWithinBlockRestartTrim(blocks) {
  let count = 0;
  for (const b of blocks) {
    if (b.internal_repeat_at != null) continue; // AI [REPEAT_AT] already handled this one
    const lastJ = detectWithinBlockRestart(b);
    if (lastJ > 0 && b.words[lastJ]) {
      b.internal_repeat_at = b.words[lastJ].start_time;
      count++;
      console.log(`[InternalRepeat] Block @${b.start?.toFixed?.(1) || "?"}s: opening restarted, keeping last take from word ${lastJ} (${b.internal_repeat_at.toFixed(2)}s)`);
    }
  }
  return count;
}

async function correctTranscript(projectDir, speechBlocks) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey || speechBlocks.length === 0) return speechBlocks;

  const blockTexts = speechBlocks.map((b, i) =>
    `بلوك ${i}: "${b.text}"`
  ).join("\n");

  const prompt = `أنت مدقق لغوي عربي ذكي. هذي نصوص مستخرجة من فيديو لصانع محتوى عربي بالتعرف التلقائي على الكلام (ASR). فيها أخطاء شائعة.

**مهمتك:**
1. صحح الكلمات الخاطئة إملائياً (مثلاً: "مشان" → "عشان"، "هاي" → "هذي"، "اداه" → "أداة")
2. **لا تحذف أي كلمة** — فقط صحح الإملاء
3. **لا تدمج بلوكات**
4. **لا تضيف كلمات جديدة**
5. **حافظ على نفس عدد الكلمات بالضبط** في كل بلوك
6. إذا كلمة صحيحة لا تغيرها
7. **كلمات مُهلوَسة (hallucinated):** الـ ASR أحياناً يخترع كلمات عربية ما قالها المتكلم — إذا شفت كلمة غريبة ما تناسب السياق أبداً (مثل "نواجع أيها الصحايا" في فيديو عن الصحة، أو "إستكشفرة" كلمة مخترعة) → استبدلها بـ [---] عشان نعرف نمسحها
8. **⭐ كلمات إنجليزية مُحوَّلة للعربية خطأً (الأهم!):** صانع المحتوى العربي كثيراً ما يقول كلمات إنجليزية، لكن الـ ASR يكتبها بحروف عربية — **لازم ترجعها للإنجليزية الصحيحة**. أمثلة:
   - "إيه آي" / "أي آي" / "ايه اي" / "اي اي" / "اي آي" / "أي" (إذا السياق ذكاء اصطناعي) / "الـ AI" → **"AI"**
   - "الذكاء الاصطناعي" → اتركها عربية (هذا ليس خطأ ASR)
   - "أيه آي" / "إيه أي" → **"AI"**
   - "أي بي أي" / "ايه بي اي" → **"API"**
   - "يوتيوب" → **"YouTube"**
   - "تيك توك" → **"TikTok"** (أو اترك "تيك توك" إذا كان الاستخدام العربي شائع)
   - "انستا" / "انستقرام" → **"Instagram"** (أو إذا صانع المحتوى عربي نقي، اتركها "إنستقرام")
   - "واتساب" / "واتس اب" → **"WhatsApp"**
   - "تشات جي بي تي" / "شات جي بي تي" → **"ChatGPT"**
   - "كلود" → **"Claude"**
   - "جوجل" / "قوقل" → **"Google"**
   - "آيفون" / "ايفون" → **"iPhone"**
   - "ماك بوك" → **"MacBook"**
   - "بروتين" → **"protein"** (في سياق رياضة)
   - "بيزنس" → **"business"**
   - "سيو" / "اس اي او" → **"SEO"**
   - "سي ام اس" → **"CMS"**
   - "ستارت اب" → **"startup"**
   - "كوفي" / "كافي" → **"coffee"** (لو السياق قهوة واضح)
   - "أوكي" / "اوكيه" → **"okay"**
   - "ستوري" / "ستوريز" → **"Story" / "Stories"**
   - "ريلز" / "ريل" → **"Reels" / "Reel"**
   - "بوست" / "بوستات" → **"post" / "posts"**
   - "لايف" → **"live"**
   - "فلو" → **"flow"** (في سياق عمل)
   - **القاعدة:** إذا الكلمة العربية تبدو كنطق حرفي لكلمة إنجليزية مشهورة + السياق يدعم ذلك → **استبدلها بالإنجليزية الصحيحة**. إذا مش واضح، اتركها كما هي.
9. **كلمات أجنبية عشوائية حقيقية:** فقط إذا شفت حروف لاتينية/سيريلية مقطعة غير منطقية (مثل "prfc"، "Когда"، "ho") → استبدلها بـ [---]. **أما الكلمات الإنجليزية الصحيحة التي قالها المتكلم عمداً — اتركها كما هي دون تغيير** (AI, YouTube, Claude إلخ).
10. **تسميات ASR:** "موسيقى"، "ترجمة فلان"، "اشتركوا في القناة"، "شكرا" بنهاية الفيديو = هذي مو كلام المتكلم → استبدلها بـ [---]

**أيضاً:** إذا شفت داخل بلوك واحد تكرار **جملة كاملة** (المتكلم بدأ جملة وأعادها بنفس البلوك بدون سكتة):
- ضع علامة [REPEAT_AT:X] حيث X = رقم الكلمة (0-based) اللي يبدأ منها التكرار
- مثال: "الحل هو إنك تبدأ الحل هو إنك تبدأ من اليوم" → "الحل هو إنك تبدأ [REPEAT_AT:4] الحل هو إنك تبدأ من اليوم"
- التكرار يعني: **جملة كاملة (3+ كلمات متتالية)** أُعيدت من البداية
- **مهم جداً:** تكرار كلمة واحدة للتأكيد أو التعبير (مثل "خضار خضار خضار"، "يلا يلا"، "لا لا لا") هذا **مو تكرار** — هذا أسلوب بلاغي لا تحذفه

**أيضاً (مهم — إعادة الصياغة عبر البلوكات):** انظر لكل البلوكات معاً. إذا بلوك يقول **نفس الفكرة** اللي قالها المتكلم في بلوك **لاحق** بصيغة أوضح/أنظف (المتكلم تلعثم أو صاغها بشكل ركيك ثم أعاد قولها بشكل أفضل بعدها) — حتى لو الكلمات **مختلفة** (إعادة صياغة دلالية مو تطابق حرفي):
- ضع علامة \`[SUPERSEDED]\` في نهاية **البلوك الأقدم/الأضعف** (المسوّدة) — بنبقي الأداء الأخير الأنظف ونحذف الأقدم.
- مثال: بلوك 3 "يعني الفكرة هي إنك... اممم... تبدأ بسرعة" ثم بلوك 5 "المهم إنك تبدأ من اليوم بدون تأجيل" → بلوك 3 يأخذ \`[SUPERSEDED]\` (لأن 5 قالها أوضح).
- **شرط:** لازم تكون **نفس الفكرة فعلاً** أُعيد قولها أوضح لاحقاً — مو مجرد نفس الموضوع. لو مش متأكد، لا تعلّمها.

**أيضاً:** إذا شفت بلوك أوله كلام مفيد وآخره تردد/تفكير/محادثة جانبية (المتكلم ضاع أو تردد أو راح يتكلم مع الفريق):
- ضع علامة [TRIM_END:X] حيث X = رقم آخر كلمة مفيدة (0-based) — كل شي بعدها يتقص
- مثال: "أخشى أن ينتهي رمضان وما أفوز مع الفائزين لذلك قررت أصور هذا المقطع وأعطيكم هذه الرسالة لي أقولها لنفسي لا صح لا لا لا لا" → النص + [TRIM_END:10] (بعد "الفائزين")
- مثال: "الفيتامينات ضرورية جدا لصحتك أمممم إيش كنت بقول" → النص + [TRIM_END:4] (بعد "لصحتك")
- **قاعدة:** الجزء المفيد لازم يكون **جملة مكتملة المعنى** — لا تقص بنص جملة

البلوكات:
${blockTexts}

أرجع JSON array فقط — كل عنصر بهذا الشكل:
[
  { "index": 0, "corrected": "النص المصحح" },
  { "index": 1, "corrected": "النص المصحح مع [REPEAT_AT:5] أو [TRIM_END:8] إذا فيه تكرار/زبالة" }
]`;

  try {
    // تصحيح إملائي ميكانيكي بقواعد صريحة → الموديل الخفيف (Haiku) يكفي ويوفر ٦٦٪.
    const content = await claudeChat(prompt, { temperature: 0.1, max_tokens: 8000, model: lightModel() });
    const jsonMatch = (content || "").match(/\[[\s\S]*\]/);
    if (!jsonMatch) return speechBlocks;

    const corrections = JSON.parse(jsonMatch[0]);
    console.log("[TextCorrection] Got", corrections.length, "corrections");

    for (const corr of corrections) {
      const idx = corr.index;
      if (idx === undefined || idx < 0 || idx >= speechBlocks.length) continue;

      let correctedText = corr.corrected || "";

      // Handle within-block repetition markers — supports MULTIPLE per block.
      // When the speaker restarts a sentence several times ("فكرة... لا، فكرة...
      // اه فكرة هي…"), the AI may emit several [REPEAT_AT:N]. We keep only the
      // LAST restart, trimming everything before it, so only the final clean
      // take makes it into the timeline.
      const repeatMatches = [...correctedText.matchAll(/\[REPEAT_AT:(\d+)\]/g)];
      if (repeatMatches.length > 0) {
        correctedText = correctedText.replace(/\s*\[REPEAT_AT:\d+\]\s*/g, " ");
        // Pick the HIGHEST word index — the latest restart wins.
        const lastRepeatIdx = Math.max(...repeatMatches.map(m => parseInt(m[1])));
        const allWords = correctedText.trim().split(/\s+/);
        const beforeRepeat = allWords.slice(0, lastRepeatIdx);
        const afterRepeat = allWords.slice(lastRepeatIdx);
        const uniqueBefore = new Set(beforeRepeat.map(w => w.replace(/[؟?!.,،]/g, "")));
        const hasRealRepeat = uniqueBefore.size >= 3 && afterRepeat.length >= 3;

        if (hasRealRepeat && speechBlocks[idx].words && lastRepeatIdx < speechBlocks[idx].words.length) {
          const repeatWord = speechBlocks[idx].words[lastRepeatIdx];
          speechBlocks[idx].internal_repeat_at = repeatWord.start_time;
          console.log(`[TextCorrection] Block ${idx}: ${repeatMatches.length} restart(s), trimming to last at word ${lastRepeatIdx} (${repeatWord.start_time}s)`);
        } else {
          console.log(`[TextCorrection] Block ${idx}: ignoring REPEAT_AT:${lastRepeatIdx} — too few unique words (${uniqueBefore.size}), likely rhetorical repetition`);
        }
      }

      // Handle end-trim markers — block starts with good content but ends with garbage/hesitation
      const trimEndMatch = correctedText.match(/\[TRIM_END:(\d+)\]/);
      if (trimEndMatch) {
        const trimEndWordIdx = parseInt(trimEndMatch[1]);
        correctedText = correctedText.replace(/\s*\[TRIM_END:\d+\]\s*/, " ");

        // The trim index is the LAST good word (0-based). We cut everything after it.
        // Need at least 3 good words to keep
        if (trimEndWordIdx >= 2 && speechBlocks[idx].words && trimEndWordIdx < speechBlocks[idx].words.length) {
          const lastGoodWord = speechBlocks[idx].words[trimEndWordIdx];
          // Set trim_end_at = end time of last good word + small padding
          speechBlocks[idx].trim_end_at = (lastGoodWord.end_time || lastGoodWord.start_time) + 0.1;
          console.log(`[TextCorrection] Block ${idx}: trim end after word ${trimEndWordIdx} (${speechBlocks[idx].trim_end_at}s)`);
        } else {
          console.log(`[TextCorrection] Block ${idx}: ignoring TRIM_END:${trimEndWordIdx} — invalid index`);
        }
      }

      // ك٤: [SUPERSEDED] — هذا البلوك مسوّدة/محاولة أولى لفكرة أعاد المتكلم
      // قولها لاحقاً بصيغة أوضح (إعادة صياغة دلالية، مو تطابق حرفي). نعلّمه
      // للحذف لاحقاً (نبقي الأداء الأخير الأنظف).
      if (/\[SUPERSEDED\]/.test(correctedText)) {
        correctedText = correctedText.replace(/\s*\[SUPERSEDED\]\s*/g, " ").trim();
        speechBlocks[idx].internal_superseded = true;
        console.log(`[TextCorrection] Block ${idx}: marked SUPERSEDED (reworded restatement said better later)`);
      }

      // Clean up [---] markers (hallucinated/foreign words)
      correctedText = correctedText.replace(/\s*\[---\]\s*/g, " ").trim();

      // Update block text
      speechBlocks[idx].text = correctedText.trim();

      // If block is now empty or only whitespace, mark for removal
      if (!correctedText || correctedText.length < 2) {
        speechBlocks[idx].text = "";
        speechBlocks[idx]._empty = true;
      }

      // Update individual word contents if word count matches
      const newWords = correctedText.trim().split(/\s+/);
      if (speechBlocks[idx].words && newWords.length === speechBlocks[idx].words.length) {
        for (let w = 0; w < newWords.length; w++) {
          speechBlocks[idx].words[w].content = newWords[w];
        }
      }
    }

    // Remove blocks that became empty after [---] cleanup
    const beforeCount = speechBlocks.length;
    const cleanedBlocks = speechBlocks.filter(b => !b._empty);
    if (cleanedBlocks.length < beforeCount) {
      console.log(`[TextCorrection] Removed ${beforeCount - cleanedBlocks.length} empty blocks after [---] cleanup`);
    }

    // Deterministic safety net for in-block restarts the AI may have missed
    // (opening-phrase, ASR-split tolerant, Latin-preserving). See
    // detectWithinBlockRestart above.
    applyWithinBlockRestartTrim(cleanedBlocks);

    // Save corrected version
    await writeFile(join(projectDir, "speech_blocks.json"), JSON.stringify(cleanedBlocks, null, 2));
    return cleanedBlocks;
  } catch (err) {
    console.error("Text correction error:", err);
    return speechBlocks;
  }
}

// ========== MULTI-PASS AI DEDUP SYSTEM ==========


// تيك «مكسور»: المتكلم قطع الجملة في النص (ASR ينهيها بشرطة/تطويل/نقاط). نتجنّب
// إبقاءه بدل تيك كامل لنفس الفكرة.
function endsBrokenTake(txt) {
  const t = (txt || "").trim();
  return /[ـ\-–—]\s*[.،]?\s*$/u.test(t) || /(\.\.\.|…)\s*$/u.test(t);
}

// Safe programmatic pre-filter: exact duplicates + contained duplicates + tiny fragments
function programmaticDedup(blocks) {
  const results = blocks.map(b => ({ status: "keep", reason: "", word_trim: null }));
  // \u0643\u0664: \u0627\u062D\u0630\u0641 \u0627\u0644\u0628\u0644\u0648\u0643\u0627\u062A \u0627\u0644\u0644\u064A \u0639\u0644\u0651\u0645\u0647\u0627 \u0627\u0644\u0640 AI \u0643\u0640 SUPERSEDED (\u0645\u0633\u0648\u0651\u062F\u0629 \u0623\u064F\u0639\u064A\u062F\u062A \u0623\u0648\u0636\u062D
  // \u0644\u0627\u062D\u0642\u0627\u064B) \u2014 \u0643\u0634\u0641 \u062F\u0644\u0627\u0644\u064A \u064A\u0643\u0645\u0651\u0644 \u0643\u0634\u0641 \u0627\u0644\u062A\u0637\u0627\u0628\u0642 \u0627\u0644\u062D\u0631\u0641\u064A.
  blocks.forEach((b, i) => {
    if (b.internal_superseded) {
      results[i] = { status: "remove", reason: "\u0625\u0639\u0627\u062F\u0629 \u0635\u064A\u0627\u063A\u0629 \u2014 \u0627\u0644\u0625\u0628\u0642\u0627\u0621 \u0639\u0644\u0649 \u0627\u0644\u0623\u062F\u0627\u0621 \u0627\u0644\u0623\u0648\u0636\u062D \u0644\u0627\u062D\u0642\u0627\u064B" };
    }
  });
  const norm = (t) => t.replace(/[^\u0600-\u06FF\s]/g, "").trim().split(/\s+/).filter(Boolean);

  // Structural zones — wider CTA zone to protect closing content
  const total = blocks.length;
  const introEnd = Math.min(5, Math.floor(total * 0.15));
  const ctaStart = Math.max(total - 6, Math.floor(total * 0.80));
  const getZone = (i) => i <= introEnd ? "intro" : i >= ctaStart ? "cta" : "body";

  // Pass 1: Exact duplicate text — keep later version
  const seen = new Map();
  for (let i = 0; i < blocks.length; i++) {
    const key = norm(blocks[i].text).join(" ");
    if (key.length < 3) continue;
    if (seen.has(key)) {
      const prev = seen.get(key);
      if (results[prev].status === "keep") {
        results[prev] = { status: "remove", reason: `تكرار حرفي — بلوك ${i}` };
      }
    }
    seen.set(key, i);
  }

  // Pass 2: Contained/overlapping duplicates.
  //
  // Goal: catch the "restart problem" — the speaker tried a sentence, gave up
  // mid-way, paused a few seconds, then said it again more cleanly. The
  // broken attempt is still in the transcript and needs to go.
  //
  // Strategy changes from v1:
  //   (a) FUZZY normalization — strip Arabic particle prefixes (ف و ب ل ال),
  //       diacritics, and unify ة/ه · ى/ي. "ففعليا" and "فعليا" now match.
  //   (b) Expand the time gap from 10s → 45s — retakes with long pauses count.
  //   (c) Word-set overlap (Jaccard) instead of strict substring, so partial
  //       re-orderings or ASR spelling drift still count as redundant.
  //   (d) Prefer keeping the LONGER/more-complete block.
  const arabicNormToken = (s) => {
    let t = (s || "").toLowerCase();
    t = t.replace(/[\u064B-\u0652\u0670]/g, "");
    t = t.replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
    // KEEP Latin letters and digits — the previous regex stripped them, which
    // made "B-roll" and "motion" both reduce to "" and falsely match each
    // other as duplicates. Preserve a-z/0-9 so distinct English terms (B-roll,
    // motion, AI, API, brand names, prices) act as differentiators.
    // Replace punctuation with space so "B-roll" → "b roll" (two tokens),
    // not "broll" jammed onto the next word.
    t = t.replace(/[^\u0600-\u06FFa-z0-9\s]/g, " ").trim();
    t = t.replace(/\s+/g, " ");
    t = t.replace(/^(ف|و|ب|ل|ال)+/, "");
    return t;
  };
  // After normalization, a single source token may yield multiple tokens
  // (e.g. "B-roll" → "b roll"). flatMap + split keeps each English word as
  // its own token so the dedup heuristics see "b" and "roll" distinctly.
  const fuzzyTokens = (text) => (text || "")
    .split(/\s+/)
    .flatMap(t => arabicNormToken(t).split(/\s+/))
    .filter(Boolean);
  const jaccard = (a, b) => {
    if (a.size === 0 || b.size === 0) return 0;
    let inter = 0;
    for (const x of a) if (b.has(x)) inter++;
    const union = a.size + b.size - inter;
    return union === 0 ? 0 : inter / union;
  };

  for (let i = 0; i < blocks.length; i++) {
    if (results[i].status !== "keep") continue;
    const tokensI = fuzzyTokens(blocks[i].text);
    if (tokensI.length < 3) continue;
    const setI = new Set(tokensI);

    for (let j = i + 1; j < blocks.length; j++) {
      if (results[j].status !== "keep") continue;
      const tokensJ = fuzzyTokens(blocks[j].text);
      if (tokensJ.length < 3) continue;
      const setJ = new Set(tokensJ);

      const timeGap = Math.abs(blocks[j].start - blocks[i].end);
      if (timeGap > 45) continue;

      // Substring check on the normalized form
      const strI = tokensI.join(" ");
      const strJ = tokensJ.join(" ");
      const iInJ = strJ.includes(strI);
      const jInI = strI.includes(strJ);
      // Jaccard overlap — how similar the word-sets are
      const overlap = jaccard(setI, setJ);
      // Smaller block's coverage — what fraction of its tokens appear in the other
      const coverI = [...setI].filter(t => setJ.has(t)).length / setI.size;
      const coverJ = [...setJ].filter(t => setI.has(t)).length / setJ.size;

      // "Keep the last take" rule (user preference): when two blocks say the
      // same thing, ALWAYS remove the earlier one (i, because the outer loop
      // guarantees i < j chronologically). The later attempt is assumed to
      // be the one the speaker wants to keep.
      //
      // User reported "كلام مهم يتنقص" — the previous thresholds (Jaccard
      // 0.5, short-cover 0.7) were too eager and flagged blocks that just
      // shared topic vocabulary as duplicates. Tighter thresholds now:
      //   - Jaccard ≥ 0.75 (was 0.5) — needs much heavier word overlap
      //   - short-cover ≥ 0.85 (was 0.7) — short fragment must be almost
      //     entirely contained in the larger
      //   - substring iInJ also requires the smaller block to be ≤ 60%
      //     of the larger so we don't delete a meaningful summary that
      //     happens to be a phrase inside a longer block.
      const isShortI = tokensI.length <= 8;
      const sizeRatio = tokensI.length / Math.max(1, tokensJ.length);
      const iRedundant =
        (iInJ && sizeRatio <= 0.6)
        || (isShortI && coverI >= 0.85)
        || overlap >= 0.75;
      if (iRedundant) {
        results[i] = { status: "remove", reason: `كرر محتوى بلوك ${j} — الإبقاء على الأداء الأخير` };
        break;
      }
    }
  }

  // Pass 2.3: Broken-restart detector — a block is "broken" when the speaker
  // kept restarting the same phrase inside it. These should yield to a nearby
  // CLEANER block that says the same thing without the stuttering.
  //
  // Heuristic:
  //   (a) This block's token-uniqueness ≤ 0.75 (≥25% of words repeat).
  //   (b) A nearby block (±45s) covers ≥60% of this block's *unique* tokens
  //       AND has HIGHER per-token uniqueness (i.e. a more fluent version).
  //   (c) Size compared by UNIQUE tokens, not total — a 28-word stutter and a
  //       14-word clean take both convey the same unique word-set.
  for (let i = 0; i < blocks.length; i++) {
    if (results[i].status !== "keep") continue;
    const tokensI = fuzzyTokens(blocks[i].text);
    if (tokensI.length < 4) continue;
    const setI = new Set(tokensI);
    const uniquenessI = setI.size / tokensI.length;
    // Tightened from 0.75 → 0.55. A block needs to be GENUINELY broken
    // (≥45% repeated tokens) before we even consider it for "broken
    // restart" removal. Topical sentences with one repeated word were
    // previously qualifying — the user reported important content
    // getting deleted as a side-effect.
    if (uniquenessI > 0.55) continue;

    // Prefer a LATER block that shares this one's ideas — the last take wins.
    // Fall back to a cleaner earlier block only if no qualifying later match exists.
    let laterMatch = -1, laterCover = 0;
    let earlierMatch = -1, earlierCover = 0;
    for (let j = 0; j < blocks.length; j++) {
      if (j === i || results[j].status !== "keep") continue;
      const tokensJ = fuzzyTokens(blocks[j].text);
      if (tokensJ.length < 3) continue;
      const timeGap = Math.abs(blocks[j].start - blocks[i].end);
      if (timeGap > 45) continue;
      const setJ = new Set(tokensJ);
      const uniquenessJ = setJ.size / tokensJ.length;
      // Cleaner version must be MEANINGFULLY cleaner (≥0.20 gap) rather
      // than the previous 0.05 noise-level gap.
      if (uniquenessJ <= uniquenessI + 0.20) continue;
      const shared = [...setI].filter(t => setJ.has(t)).length;
      const cover = shared / setI.size;
      if (shared < 3) continue;
      const isLater = blocks[j].start > blocks[i].start;
      if (isLater) {
        if (cover > laterCover) { laterCover = cover; laterMatch = j; }
      } else {
        if (cover > earlierCover) { earlierCover = cover; earlierMatch = j; }
      }
    }
    // Cover threshold tightened 0.5 → 0.75 — only call something a
    // restart when ¾ of its words show up in the cleaner take.
    const bestMatch = laterMatch >= 0 && laterCover >= 0.75 ? laterMatch : (earlierMatch >= 0 && earlierCover >= 0.75 ? earlierMatch : -1);
    const bestCover = laterMatch >= 0 && laterCover >= 0.75 ? laterCover : earlierCover;
    if (bestMatch >= 0) {
      const tag = bestMatch === laterMatch ? "أداء لاحق" : "النسخة الأوضح";
      results[i] = { status: "remove", reason: `محاولة مكسورة — ${tag} في بلوك ${bestMatch}` };
      console.log(`[Pass2.3] Removed B${i} (${tokensI.length}w, uniq=${uniquenessI.toFixed(2)}, cover=${bestCover.toFixed(2)}) ← B${bestMatch} (${tag})`);
    }
  }

  // Pass 2.5: Foreign/garbage text filter
  // Two checks: (A) obvious garbage patterns, (B) high Latin ratio
  const garbagePatterns = [
    /[a]{3,}/i,           // "aaa", "aaaa" — Whisper noise
    /\b[a-z]{2,}\s+[a-z]{2,}\s+[a-z]{2,}/i, // 3+ consecutive Latin words = garbage
    /domain|windows|collapses|ourselves|guarantees/i, // random English words from Whisper
    /suaê|prfc|Essor|haholén/i, // known garbage tokens
    /[а-яА-ЯёЁ]{2,}/,    // Cyrillic words
    /Ra'v|πο|kale/,       // specific garbage seen
  ];
  for (let i = 0; i < blocks.length; i++) {
    if (results[i].status !== "keep") continue;
    const text = blocks[i].text || "";

    // (A) Pattern-based: any garbage pattern = remove
    for (const pat of garbagePatterns) {
      if (pat.test(text)) {
        results[i] = { status: "remove", reason: "نص أجنبي/خطأ ASR" };
        break;
      }
    }
    if (results[i].status !== "keep") continue;

    // (B) Ratio-based: >25% Latin chars (excluding known Arabic-ified terms)
    // Strip known terms before counting.
    // Arabic-ified loanwords + common English tech terms that Arabic creators
    // say mid-sentence (B-roll, motion, AI …). Without this, a sentence like
    // "وبيضيف لقطات B-roll" gets falsely removed because 5 Latin chars out of
    // 18 total pushes the ratio above 25%.
    const stripped = text
      .replace(/سوشال|ميديا|دوبامين|ابستين|فيتامين|بروتين|يوتيوب|انستقرام|تويتر|واتساب|بودكاست|كونتنت|ريلز|بزنس/g, "")
      .replace(/\b(b-?roll|motion|ai|api|seo|cms|ui|ux|saas|startup|content|reels?|stories?|posts?|live|flow|okay|ok|yeah|no|and|the|of|in|for|with|to|a|claude|chatgpt|gpt|openai|skill|skills|notion|figma|canva|capcut|premiere|photoshop|midjourney|gemini|copilot|app|apps|prompt|prompts|workflow|template|templates)\b/gi, "");
    const arabicChars = (stripped.match(/[\u0600-\u06FF\u0750-\u077F]/g) || []).length;
    const latinChars = (stripped.match(/[a-zA-Zа-яА-ЯёЁ]/g) || []).length;
    // ك٤: الجملة العربية الطويلة (≥4 كلمات عربية) فيها كلمات إنجليزية شرعية
    // (skill, Claude, AI…) = محتوى صحيح مو خطأ ASR. نحذف فقط لو اللاتيني مهيمن
    // (>45%) والكلام قصير (نمط خطأ ASR الحقيقي: شظايا مكسورة). شخّصنا:
    // "بنيت skill ... Claude" كان يُحذف غلط بعتبة 25%.
    const arabicWordCount = (stripped.match(/[؀-ۿ]{2,}/g) || []).length;
    if (latinChars > 2 && arabicChars > 0 && arabicWordCount < 4 &&
        latinChars / (arabicChars + latinChars) > 0.45) {
      results[i] = { status: "remove", reason: "نص أجنبي/خطأ ASR" };
    }
  }

  // Pass 3: Tiny fragments + stutter detection
  const ctaStartWide = Math.max(total - 6, Math.floor(total * 0.80));
  for (let i = 0; i < blocks.length; i++) {
    if (results[i].status !== "keep") continue;
    const words = norm(blocks[i].text);
    const isProtected = i <= introEnd || i >= ctaStartWide;

    // 3b — stutter detection. User feedback: rhetorical repetition
    // ("لا لا لا", "خلاص خلاص خلاص", "خضار خضار خضار") is intentional
    // emphasis, NOT stutter, and must be preserved. Two guards:
    //   (1) If the entire block is the SAME word repeated (uniqueSize===1),
    //       that's an emphatic chant — keep it.
    //   (2) Otherwise still treat 3+ words with ≤2 unique as stutter
    //       (e.g. "يعني يعني الموضوع" — fragment, no payload).
    const uniqueWords = new Set(words);
    if (words.length >= 3 && uniqueWords.size === 1) {
      // pure emphatic repetition — keep
    } else if (words.length >= 3 && uniqueWords.size <= 2) {
      results[i] = { status: "remove", reason: "تأتأة / تكرار كلمة" };
      continue;
    }

    // Single words — remove ONLY if it's a filler/hesitation word.
    // Content words (nouns, numbers, verbs) that the speaker emphasized alone → KEEP.
    // Example: speaker says "الملينات." as standalone emphasis → must stay.
    if (words.length <= 1) {
      const w = (words[0] || "").replace(/[؟?!.,،]/g, "");
      const fillerWords = /^(آ+|أ+|ا+|ه+|أه|اه|ام|امم|آم|يعني|طيب|اوك|اوكي|اوكيه|okay|ok|um|uh|eh|mm|اه+|اها|ايه|إيه|هاه|والله|طبعا|عادي|بس|كذا|حلو|ماشي|تمام|كويس)$/i;
      if (fillerWords.test(w) || w.length <= 1) {
        results[i] = { status: "remove", reason: "كلمة حشو وحيدة" };
        continue;
      }
      // Meaningful single word — keep it
    }

    // Everything else only applies to body zone
    if (isProtected) continue;

    // 3a: Tiny fragments — ONLY remove if truly isolated (big gap before AND after).
    // After block merging, isolated tiny blocks are genuinely incomplete utterances.
    // But if surrounded by continuous speech, they're part of the flow — keep them.
    if (words.length <= 2) {
      const prevBlock = blocks[i - 1];
      const nextBlock = blocks[i + 1];
      const gapBefore = prevBlock ? (blocks[i].start - prevBlock.end) : 999;
      const gapAfter = nextBlock ? (nextBlock.start - blocks[i].end) : 999;
      const isIsolated = gapBefore > 2.0 && gapAfter > 2.0;
      // Also require that it's a filler/hesitation word to remove it
      const firstWord = (words[0] || "").replace(/[؟?!.,،]/g, "");
      const isFiller = /^(آ+|أ+|ا+|ه+|أه|اه|ام|امم|آم|يعني|طيب|اوك|اوكي|um|uh|eh|mm|اها|ايه|هاه|والله|طبعا|عادي|كذا)$/i.test(firstWord);
      if (isIsolated && isFiller) {
        results[i] = { status: "remove", reason: "جزء معزول قصير" };
        continue;
      }
      // Otherwise keep — it's likely part of flowing speech
    }

    // 3c: Incomplete sentence — DISABLED.
    // Trailing prepositions like "عشان" or "من" are often valid connectors
    // to the next block in flowing speech. Removing them breaks sentences.
  }

  // Pass 3.5: Side-talk pattern detection — common Arabic filming side-talk phrases
  // These are patterns that indicate the speaker is talking to crew/self, not to the audience
  const sideTalkPatterns = [
    /^إيش الكلمة/,        // "إيش الكلمة..." = thinking about wording
    /^طيب أنا كنت/,       // "طيب أنا كنت كذا" = side comment
    /^خلنا نعيد/,         // "خلنا نعيد" = asking to redo
    /^ممكن إيه عادي/,     // "ممكن إيه عادي" = talking to crew
    /^أعيد أم لا/,        // "أعيد أم لا" = asking crew
    /^وديها$/,            // "وديها" = telling crew
    /تنفع\??$/,            // ends with "تنفع؟" = asking crew if take is good
    /صورتش/,              // "صورتش" = asking if filming
    /^إيش قلت/,           // "إيش قلت..." = forgot what to say
    /هيك أنت بس/,         // talking to someone behind camera
    /أعطيهم فعلا/,        // talking about crew
    /^نسيت\s/,            // "نسيت..." = speaker forgot something (side talk)
    /^أمممم/,             // "أمممم" = thinking out loud
    /^كيف أقولها/,        // thinking about wording
    /^لحظة$/,             // "لحظة" = pause request
    /^بسم الله.{0,5}$/,   // very short "بسم الله" alone = restart marker
    /^يلا\s*$/,           // "يلا" alone = transition
    /صح كذا/,             // asking crew for confirmation
    /^وش كنت/,            // "وش كنت بقول" = forgot line
    /ترجمة\s/,            // "ترجمة فلان" = subtitle credits from ASR
    /اشتركوا?\s*(في|بال)/,// "اشتركوا في القناة" = subscribe CTA
    /^موسيقى$/,           // ASR picking up music label
    /نانسي قنقر/,         // specific subtitle credit
  ];
  // Patterns that should be removed EVERYWHERE (even intro/cta)
  const universalPatterns = [
    /اشتركوا?\s*(في|بال)/,  // subscribe CTA
    /ترجمة\s/,              // credits
    /نانسي قنقر/,           // specific credit
    /^موسيقى$/,             // music label
  ];
  for (let i = 0; i < blocks.length; i++) {
    if (results[i].status !== "keep") continue;
    const text = blocks[i].text.trim();
    // Universal patterns — no zone protection
    for (const pattern of universalPatterns) {
      if (pattern.test(text)) {
        results[i] = { status: "remove", reason: "تسمية ASR / محادثة جانبية" };
        break;
      }
    }
    if (results[i].status !== "keep") continue;
    // Other side-talk — only in body zone
    if (i <= introEnd || i >= ctaStart) continue;
    for (const pattern of sideTalkPatterns) {
      if (pattern.test(text)) {
        results[i] = { status: "remove", reason: "محادثة جانبية (نمط معروف)" };
        break;
      }
    }
  }

  // Pass 4: High overlap detection — remove earlier retakes, keep later versions
  // For ADJACENT blocks (≤2 apart): use higher threshold (85%) — might be continuation
  // For FAR blocks (>2 apart): use standard threshold (65%) — likely retakes
  for (let i = 0; i < blocks.length; i++) {
    if (results[i].status !== "keep") continue;
    const wordsI = new Set(norm(blocks[i].text));
    if (wordsI.size < 3) continue;

    for (let j = i + 1; j < blocks.length; j++) {
      if (results[j].status !== "keep") continue;
      const wordsJSet = new Set(norm(blocks[j].text));
      if (wordsJSet.size < 3) continue;
      // Count overlap using Sets (unique words only)
      let overlap = 0;
      for (const w of wordsJSet) {
        if (wordsI.has(w)) overlap++;
      }
      const overlapPct = overlap / Math.min(wordsI.size, wordsJSet.size);
      const distance = Math.abs(j - i);
      // Adjacent blocks need very high overlap to be flagged (avoid cutting continuations)
      // Far blocks need lower overlap (they're clearly retakes)
      const threshold = distance <= 2 ? 0.80 : 0.65;
      if (overlapPct >= threshold) {
        // لا تُبقِ تيكاً **مكسوراً** بدل تيك كامل (شكوى المستخدم: التيك المعاد
        // الكامل انحذف وبقي فراغمنت مكسور). لو الأحدث j مكسور وi كامل → احذف j
        // وأبقِ i (الأكمل)، وإلا الافتراضي: احذف الأقدم i وأبقِ الأحدث.
        if (endsBrokenTake(blocks[j].text) && !endsBrokenTake(blocks[i].text)) {
          results[j] = { status: "remove", reason: `تيك مكسور — أبقينا الأكمل بلوك ${i}` };
          continue;
        }
        results[i] = { status: "remove", reason: `تكرار ${Math.round(overlapPct*100)}% مع بلوك ${j}` };
        break;
      }
    }
  }

  // Pass 5: Group-based retake detection
  // When blocks are small (2-5 words each), retakes span multiple consecutive blocks.
  // Group consecutive kept blocks into "phrases" and compare phrases for overlap.
  const buildPhrases = () => {
    const phrases = []; // { indices: [i, i+1, ...], text: "combined text" }
    let current = null;
    for (let i = 0; i < blocks.length; i++) {
      if (results[i].status !== "keep") {
        if (current) { phrases.push(current); current = null; }
        continue;
      }
      if (!current) {
        current = { indices: [i], words: [...norm(blocks[i].text)] };
      } else {
        // Check if blocks are close in time (< 3s gap = same phrase)
        const gap = blocks[i].start - blocks[current.indices[current.indices.length - 1]].end;
        if (gap < 3) {
          current.indices.push(i);
          current.words.push(...norm(blocks[i].text));
        } else {
          phrases.push(current);
          current = { indices: [i], words: [...norm(blocks[i].text)] };
        }
      }
    }
    if (current) phrases.push(current);
    return phrases;
  };

  const phrases = buildPhrases();
  // Compare phrases: if two phrases have 60%+ word overlap, remove the earlier one
  for (let pi = 0; pi < phrases.length; pi++) {
    const pI = phrases[pi];
    if (pI.words.length < 3) continue;
    const wordsI = new Set(pI.words);

    for (let pj = pi + 1; pj < phrases.length; pj++) {
      const pJ = phrases[pj];
      if (pJ.words.length < 3) continue;
      const wordsJ = new Set(pJ.words);

      let overlap = 0;
      for (const w of wordsJ) { if (wordsI.has(w)) overlap++; }
      const pct = overlap / Math.min(wordsI.size, wordsJ.size);

      if (pct >= 0.80) {
        // Remove all blocks in the EARLIER phrase (keep later = better take)
        for (const idx of pI.indices) {
          if (results[idx].status === "keep") {
            results[idx] = { status: "remove", reason: `تكرار مجموعة ${Math.round(pct*100)}% مع [${pJ.indices.join(",")}]` };
          }
        }
        break;
      }
    }
  }

  // Pass 6: Anchor-based retake-cluster collapse (AI-INDEPENDENT safety net).
  //
  // Why this exists: when the speaker hammers the SAME sentence many times
  // (disfluent retakes), the ASR transcribes the hard word differently each
  // time ("يأسسلك" / "يؤصص" / "يأصيصلك") + spelling drift (السكتات/السكات,
  // دقائق/دقايق). Pairwise text-similarity (Pass 2/4/5) then measures only
  // 0.06–0.60 between TRUE duplicates and lets all of them survive — the user
  // sees the same line 9× in the final cut. The robust signal is NOT pairwise:
  // it's a recurring multi-token ANCHOR shared across ≥3 time-contiguous blocks.
  //
  // This is a safety net that works even when the AI cut-passes are unavailable
  // (rate-limit/overload/no-credit), so the SaaS never ships a cut full of
  // repeats. Tuned SAFE-FIRST: aggressive only on unmistakable hammering
  // (≥5 members on one anchor); conservative on small clusters (3-4) — there it
  // removes only broken fragments + near-identical completes, so a worked
  // example / list that merely reuses vocabulary (different numbers, points)
  // is preserved.
  const STOP_TOK = new Set("يعني ممكن طبعا بس هو هي اللي الي وش ايش انا انت احنا هذا هاي هاد هيك كذا عشان علي في من مع كل لك لكم عم".split(/\s+/));
  const contentTokens = (text) => {
    const out = new Set();
    for (const t of fuzzyTokens(text)) if (t.length >= 3 && !STOP_TOK.has(t)) out.add(t);
    return out;
  };
  const isFrag = (text) => {
    const t = (text || "").trim();
    return /[–—…]\s*$|…/.test(t) || /[–—-]$/.test(t) || fuzzyTokens(t).length <= 4;
  };
  {
    const GAP = 10;        // max seconds between successive cluster members
    const MIN_MEMBERS = 3; // need ≥3 takes to call it a retake cluster
    const keptIdx = blocks.map((_, i) => i).filter(i => results[i].status === "keep");
    const done = new Set();
    for (let a = 0; a < keptIdx.length; a++) {
      const i = keptIdx[a];
      if (done.has(i) || results[i].status !== "keep") continue;
      if (contentTokens(blocks[i].text).size < 2) continue;
      // grow a time-contiguous run of still-kept blocks
      const run = [i];
      let lastEnd = blocks[i].end;
      for (let b = a + 1; b < keptIdx.length; b++) {
        const j = keptIdx[b];
        if (done.has(j) || results[j].status !== "keep") continue;
        if (blocks[j].start - lastEnd > GAP) break;
        run.push(j);
        lastEnd = blocks[j].end;
      }
      if (run.length < MIN_MEMBERS) continue;
      // recurring anchor = content tokens present in ≥ max(3, 50%) of members
      const freq = new Map();
      for (const m of run) for (const t of contentTokens(blocks[m].text)) freq.set(t, (freq.get(t) || 0) + 1);
      const need = Math.max(3, Math.ceil(run.length * 0.5));
      const anchor = new Set([...freq.entries()].filter(([, c]) => c >= need).map(([t]) => t));
      if (anchor.size < 2) continue;
      // members: ≥2 anchor tokens, OR broken fragment with ≥1 anchor token
      const members = run.filter(m => {
        const cm = contentTokens(blocks[m].text);
        const hit = [...cm].filter(t => anchor.has(t)).length;
        return hit >= 2 || (isFrag(blocks[m].text) && hit >= 1);
      });
      if (members.length < MIN_MEMBERS) continue;
      // keep = LAST complete (non-fragment) member (last-take rule); else last
      const complete = members.filter(m => !isFrag(blocks[m].text));
      const pool = complete.length ? complete : members;
      const keep = pool[pool.length - 1];
      const keepTokens = contentTokens(blocks[keep].text);
      const BIG = members.length >= 5; // unmistakable hammering
      for (const m of members) {
        done.add(m);
        if (m === keep || results[m].status !== "keep") continue;
        let drop = false;
        if (isFrag(blocks[m].text)) drop = true;            // broken fragment — no payload
        else if (BIG) drop = true;                          // big cluster — collapse all
        else {
          const cm = contentTokens(blocks[m].text);
          const cover = cm.size ? [...cm].filter(t => keepTokens.has(t)).length / cm.size : 0;
          drop = cover >= 0.7;                              // small cluster — only near-identical
        }
        if (drop) results[m] = { status: "remove", reason: `عنقود تيكات — الإبقاء على الأداء الأكمل (بلوك ${keep})` };
      }
      done.add(keep);
    }
  }

  return results;
}

// Helper: call Claude once (migrated from OpenRouter → direct Anthropic).
// The apiKey arg is kept for backward compatibility with existing callers but
// is ignored — claudeChat reads ANTHROPIC_API_KEY from env.
async function callAI(_apiKey, prompt) {
  try {
    return await claudeChat(prompt, { temperature: 0.1, max_tokens: 8000 });
  } catch (e) {
    console.error("callAI failed:", e.message);
    return "{}";
  }
}

// Step 4: Detect repetitions — Multi-Pass AI System
// ─────────────────────────────────────────────────────────────────────────────
// كلام الإنتاج: باس تصنيف **مستقل ومُجبِر**.
//
// لماذا باس منفصل بدل قاعدة داخل pass1؟ قياس فعلي على تسجيل خام (28 دقيقة،
// 254 بلوكاً): حين كانت القاعدة بنداً داخل pass1 الذي يستقبل ~250 بلوكاً دفعة
// واحدة، طبّقها النموذج على **بلوك واحد من أصل 157 حذفاً** — والباقي كله
// تكرارات. السبب أن الحكم على «لمن يتكلم؟» اختياري في تلك الصيغة، فيتشبّث
// النموذج بالمعيار الميكانيكي السهل (تشابه النص) ويسقط الحكمي. ونتج عن ذلك
// تذبذب شديد: نفس المدخل أعطى 163ث و48ث و31ث في تشغيلات مختلفة.
//
// هنا العكس: دفعات صغيرة + **حكم إلزامي لكل بلوك** (viewer|room) — لا يمكن
// تخطّي أي بلوك، فيختفي السقوط ويقلّ التذبذب. ويعمل **قبل** منطق التكرارات
// فيدخل الديدوب على محتوى نظيف أصلاً.
const PRODUCTION_BATCH = 40;

async function classifyProductionTalk(apiKey, speechBlocks, preDedup, topicHint) {
  // المرشّحون = ما نجا من الديدوب البرمجي فقط (لا نضيّع نداءات على محذوف).
  const idx = speechBlocks.map((_, i) => i).filter((i) => preDedup[i]?.status !== "remove");
  const room = new Set();
  const reasons = {};

  for (let s = 0; s < idx.length; s += PRODUCTION_BATCH) {
    const batch = idx.slice(s, s + PRODUCTION_BATCH);
    const list = batch.map((i) => `[${i}] "${(speechBlocks[i].text || "").trim().slice(0, 220)}"`).join("\n");
    const prompt = `أنت تصنّف مقاطع من **تسجيل خام** لفيديو موضوعه: ${topicHint || "غير محدد"}

لكل بلوك أدناه، جاوب سؤالاً واحداً فقط: **لمن يتكلم المتكلم؟**

• "viewer" = موجّه **للمشاهد**: يشرح أو يقنع أو يحكي عن الموضوع. هذا يدخل الفيديو النهائي.
• "room"   = موجّه **لشخص داخل الغرفة** (مصوّر/طاقم/نفسه)، أو موضوعه **عملية التصوير**.

أمثلة على "room" (طبّق التعريف لا القائمة):
- سؤال أو توجيه للطاقم: "صح كذا؟"، "من هنا؟"، "اثنين صح؟"، "خليك سكوت"، "صورت؟"
- المعدّات والإعداد: كاميرا، آيباد، زوايا، إضاءة، مايك، شاشة، "ولازم يتحرك"
- إدارة الأداء: "أعيد؟"، "نعيدها"، "مرة ثانية كمان"، "نفس النبرة"، "بدون حركات"
- نقاش الصياغة/النطق مع أحد: "كيف تنطقها؟"، "أنا قريتها على أساس إن النطق..."
- تعليق المتكلم على نفسه أثناء التصوير: "عندي حركات يد"، "أنا حافظها من البيت"
- تفكير بصوت عالٍ في الصياغة: "طيب إيش أقول؟"، "هذي طويلة"

⚠️ لا تحكم بالطول: جملة قصيرة قد تكون viewer، وجملة طويلة قد تكون room.
⚠️ الجملة الناقصة التي تُكمل فكرة عن الموضوع = viewer.
⚠️ **إلزامي: صنّف كل بلوك في القائمة — بلا استثناء ولا تخطّي.**

## البلوكات:
${list}

أرجع JSON فقط، مفتاح لكل رقم بلوك:
{"${batch[0]}": {"a": "viewer|room", "why": "٣ كلمات"}, ...}`;

    try {
      const raw = await callAI(apiKey, prompt);
      const mm = raw.match(/\{[\s\S]*\}/);
      if (!mm) continue;
      const obj = JSON.parse(mm[0]);
      let seen = 0;
      for (const i of batch) {
        const v = obj[String(i)];
        if (!v) continue;              // لم يُصنَّف ⇒ نُبقيه (الأمان أولاً)
        seen++;
        if (String(v.a || v).toLowerCase() === "room") {
          room.add(i);
          reasons[i] = `كلام إنتاج — ${(v.why || "موجّه للطاقم").toString().slice(0, 40)}`;
        }
      }
      console.log(`[ProdTalk] دفعة ${s / PRODUCTION_BATCH}: صُنّف ${seen}/${batch.length}، room=${[...room].length}`);
    } catch (e) {
      console.error("[ProdTalk] فشلت دفعة — تُترك كما هي:", e?.message);
    }
  }
  return { room, reasons };
}

async function detectRepetitions(projectDir, speechBlocks) {
  const apiKey = process.env.OPENROUTER_API_KEY;

  // قصّ الإعادة الداخلية (المتكلم يبدأ الجملة ويعيدها داخل نفس البلوك) — يُحسب
  // هنا أيضاً (idempotent: يتخطّى ما له internal_repeat_at) عشان يُطبَّق عند أي
  // إعادة قص، مو فقط في خطوة التفريغ. هكذا إصلاح حارس الـ"..." يسري على الجميع.
  applyWithinBlockRestartTrim(speechBlocks);

  // === STEP A: Safe programmatic dedup (exact duplicates only) ===
  const preDedup = programmaticDedup(speechBlocks);
  const preKept = preDedup.filter(d => d.status === "keep").length;
  const preRemoved = preDedup.filter(d => d.status === "remove").length;
  console.log(`[Step4] Programmatic: kept ${preKept}, removed ${preRemoved} of ${speechBlocks.length}`);
  await writeFile(join(projectDir, "pre_dedup.json"), JSON.stringify(preDedup, null, 2));

  // === STEP A2: كلام الإنتاج (باس مُجبِر، قبل منطق التكرارات) ===
  // الموضوع الحقيقي من meta.videoContext لا من أول المقاطع: في التسجيل الخام
  // تكون البداية كواليس («آه الأيباد»)، فاشتقاق الموضوع منها يضلّل التصنيف.
  let prodTopic = "";
  try {
    const meta0 = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
    const vc = meta0?.videoContext || {};
    prodTopic = [vc.topic, vc.domain].filter(Boolean).join(" — ");
  } catch {}
  try {
    const { room, reasons } = await classifyProductionTalk(apiKey, speechBlocks, preDedup, prodTopic);
    let applied = 0;
    for (const i of room) {
      if (preDedup[i] && preDedup[i].status !== "remove") {
        preDedup[i].status = "remove";
        preDedup[i].reason = reasons[i] || "كلام إنتاج";
        applied++;
      }
    }
    console.log(`[ProdTalk] حُذف ${applied} بلوك كلام إنتاج (من ${speechBlocks.length})`);
    await writeFile(join(projectDir, "production_talk.json"),
      JSON.stringify({ removed: [...room], reasons, applied, topic: prodTopic }, null, 2));
  } catch (e) {
    console.error("[ProdTalk] تخطّي الباس:", e?.message); // فشله لا يوقف القص
  }

  let segments = speechBlocks.map((b, i) => ({
    start: b.start,
    end: b.end,
    text: b.text,
    status: preDedup[i].status,
    reason: preDedup[i].reason,
    word_trim: null,
    internal_repeat_at: b.internal_repeat_at || null,
    trim_end_at: b.trim_end_at || null,
  }));

  if (!apiKey) {
    await removeDistantBlocks(projectDir, segments);
    bakeWithinBlockTrims(segments, speechBlocks);
    await writeFile(join(projectDir, "segments_decision.json"), JSON.stringify(segments, null, 2));
    return segments;
  }

  // === AI PASS 1: تحديد التكرارات والمحادثات الجانبية ===
  const total = segments.length;
  const introEnd = Math.min(5, Math.floor(total * 0.15));
  const ctaStart = Math.max(total - 4, Math.floor(total * 0.85));
  const topicHint = segments.slice(0, 5).map(s => s.text).join(" ").substring(0, 200);
  const allList = segments.map((s, i) => {
    const zone = i <= introEnd ? "🎬مقدمة" : i >= ctaStart ? "📢خاتمة" : "";
    return `[${i}] ${preDedup[i].status === "remove" ? "⛔" : "✅"} ${zone} "${s.text}"`;
  }).join("\n");

  // Build a simplified view: group consecutive kept blocks into takes
  const takesView = [];
  let currentTake = null;
  for (let i = 0; i < segments.length; i++) {
    if (preDedup[i].status === "remove") {
      if (currentTake) { takesView.push(currentTake); currentTake = null; }
      continue;
    }
    if (!currentTake) {
      currentTake = { indices: [i], texts: [segments[i].text] };
    } else {
      const gap = segments[i].start - segments[currentTake.indices[currentTake.indices.length-1]].end;
      if (gap < 3) {
        currentTake.indices.push(i);
        currentTake.texts.push(segments[i].text);
      } else {
        takesView.push(currentTake);
        currentTake = { indices: [i], texts: [segments[i].text] };
      }
    }
  }
  if (currentTake) takesView.push(currentTake);

  const takesDisplay = takesView.map((t, ti) =>
    `تيك ${ti}: [${t.indices.join(",")}] "${t.texts.join(" ")}"`
  ).join("\n");

  const pass1Prompt = `أنت محرر فيديو. هذا فيديو متكلم (talking head) — **المتكلم يعيد كل جملة عدة مرات** (retakes) وآخر مرة هي الأفضل.

## البلوكات المبقاة (مجمّعة كتيكات):
${takesDisplay}

## موضوع الفيديو: ${topicHint}

## 🎯 مهمتك البسيطة:
اقرأ التيكات من الأول للآخر. إذا شفت **نفس الفكرة/الجملة تتكرر أكثر من مرة** → ابقِ **آخر نسخة فقط** (الرقم الأكبر) واحذف كل النسخ السابقة.

### احذف أي تيك فيه **فقط** هذي الحالات الواضحة:
1. **retake مكرر حرفياً** — نفس الجملة بالضبط متقالة مرتين → ابقِ الأحدث
2. **تسميات ASR** — "اشتركوا في القناة"، "موسيقى"، "ترجمة فلان" فقط
3. **كلام الإنتاج — احذفه مهما كان قصيراً أو واضح المعنى.**
   القاعدة الحاسمة هي سؤال واحد: **لمن يتكلم؟**
   • موجَّه **للمشاهد** (يشرح/يقنع/يحكي عن الموضوع) → أبقِ
   • موجَّه **لشخص داخل الغرفة**، أو موضوعه **عملية التصوير نفسها** → احذف
   يدخل تحته (أمثلة لا حصر — طبّق التعريف لا القائمة):
   - سؤال/توجيه للطاقم: "صح كذا؟"، "من هنا؟"، "خليك سكوت"، "صورت ولا لا؟"، "اثنين صح؟"
   - المعدّات والإعداد: كاميرا، آيباد، زوايا، إضاءة، مايك، شاشة، "لازم يتحرك"
   - إدارة الأداء: "أعيد؟"، "مرة ثانية كمان"، "نفس النبرة"، "أعطني زاوية كذا"
   - نقاش الصياغة/النطق مع أحد: "كيف تنطقها؟"، "أنا قريتها على أساس إن النطق..."
   - تعليق المتكلم على نفسه أثناء التصوير: "عندي حركات يد"، "أنا كذا لما أتكلم"
   **الاختبار:** لو سمعها المشاهد في الفيديو النهائي، بيحس إنه يشوف كواليس بدل المحتوى → احذف.

### 🚫 ممنوع تحذف:
- كلام قصير بس واضح المعنى **وموجَّه للمشاهد** — حتى لو كلمة أو كلمتين
  (القصر وحده لا يحمي: "من هنا صح؟" قصيرة وواضحة لكنها كلام إنتاج ⇒ تُحذف)
- جمل ناقصة — ممكن تكون جزء من جملة أطول بالبلوك اللي بعدها
- كلمات ما فهمتها — ممكن تكون مصطلح أو اسم
- تكرار فكرة بكلمات مختلفة — المتكلم يشرح
- أي شك **في المحتوى** → ابقِ البلوك
  (لكن كلام الإنتاج ليس محل شك: إذا تبيّن أنه موجّه لأحد داخل الغرفة → احذفه)

### ⚠️ قواعد:
- **الأصل إبقاء كل محتوى موجّه للمشاهد** — ما تحذف محتوى إلا إذا متأكد 100%.
  هذا الأصل **لا يشمل كلام الإنتاج**: ذاك يُحذف بمجرد وضوح أنه مُوجَّه للطاقم
  أو عن عملية التصوير (وإلا امتلأ الفيديو النهائي بالكواليس).
- **دائماً ابقِ آخر نسخة** من retake واضح
- أرجع **أرقام البلوكات** (اللي بين []) مو أرقام التيكات
- إذا تيك فيه عدة بلوكات [5,6,7] واحذفته → أرجع كل الأرقام: 5, 6, 7

أرجع JSON:
{"remove": [5, 11, 14], "reasons": {"5": "retake لتيك 8", "11": "هراء ASR", "14": "مكرر مع تيك لاحق"}}
إذا كلشي تمام: {"remove": [], "reasons": {}}`;

  let pass1Removes = [];
  try {
    const content1 = await callAI(apiKey, pass1Prompt);
    console.log("[Pass1] Response:", content1.substring(0, 300));
    const match1 = content1.match(/\{[\s\S]*\}/);
    if (match1) {
      const r1 = JSON.parse(match1[0]);
      pass1Removes = r1.remove || [];
      await writeFile(join(projectDir, "ai_pass1.json"), JSON.stringify(r1, null, 2));
      console.log(`[Pass1] AI wants to remove: ${pass1Removes.join(", ")}`);
    }
  } catch(e) { console.error("[Pass1] Error:", e.message); }

  // Apply pass 1 removals — trust the AI, only protect blocks > 15 words without clear reason
  const normText = (t) => (t || "").replace(/[^\u0600-\u06FF\s]/g, "").trim().split(/\s+/).filter(Boolean);
  let aiReasons = {};
  try {
    const p1Data = JSON.parse(await readFile(join(projectDir, "ai_pass1.json"), "utf-8"));
    aiReasons = p1Data.reasons || {};
  } catch(e) {}

  for (const idx of pass1Removes) {
    if (idx >= 0 && idx < segments.length && segments[idx].status === "keep") {
      const wordCount = normText(segments[idx].text).length;
      // Only protect very long blocks (>15 words) that have no reason given
      const reason = aiReasons[idx] || aiReasons[String(idx)] || "";
      if (wordCount > 15 && !reason) {
        console.log(`[Pass1] PROTECTED B${idx} (${wordCount} words, no reason given)`);
        continue;
      }
      segments[idx].status = "remove";
      segments[idx].reason = reason || "AI Pass 1";
      console.log(`[Pass1] Removed B${idx}: ${reason || "AI decision"}`);
    }
  }

  // === AI PASS 2: مراجعة شاملة (مدمجة مع التحقق النهائي) ===
  const removedList = segments
    .map((s, i) => s.status === "remove" ? `[${i}] "${s.text}" — ${s.reason}` : null)
    .filter(Boolean).join("\n");
  const keptListP2 = segments
    .map((s, i) => s.status === "keep" ? `[${i}] "${s.text}"` : null)
    .filter(Boolean).join("\n");

  const pass2Prompt = `أنت مراجع جودة دقيق. عندك مهمتين: تنظيف التكرارات بين المبقاة + إرجاع محتوى مهم محذوف.

## موضوع الفيديو: ${topicHint}
## هيكل الفيديو: المقدمة [0-${introEnd}]، الخاتمة [${ctaStart}-${total-1}]

## النصوص المبقاة (ستظهر بالفيديو):
${keptListP2}

## النصوص المحذوفة:
${removedList}

## ⚠️ المهمة الأولى (الأهم): نظّف المبقاة من أي شي ما يصلح يكون بالفيديو النهائي!
اقرأ النصوص المبقاة بالترتيب كأنك تشاهد الفيديو — واحذف:

### تكرارات:
- إذا فيه بلوكين مبقاتين يقولون **نفس المعنى** → احذف الأقدم (الرقم الأصغر)
- أي بلوك ≤3 كلمات بين بلوكين كبار = غالباً بقايا retake → احذف
- إذا بلوكين متتاليين يكررون نفس الفكرة → ابقِ الأطول/الأوضح

### نهايات كاذبة:
- إذا المتكلم يسلّم أو يختم ("السلام عليكم"، "نعود بخير") ثم يرجع يتكلم بعدها = **نهاية كاذبة** → احذفها
- الخاتمة الحقيقية = آخر سلام/ختام بالفيديو

### محادثة جانبية فاتت:
- المتكلم يفكر بالصياغة ("إيش الكلمة الأفضل..."، "كيف أقولها...")
- كلام انتقالي ("طيب أنا كنت كذا"، "أمممم")
- تعليقات عن التصوير ("صح كذا؟"، "تنفع؟")

## المهمة الثانية: أرجع محتوى مهم محذوف
- أرجع أي جملة فيها معلومة جديدة عن الموضوع (مو موجودة بالمبقاة)
- لا ترجع retakes أو بقايا محاولات
- **⛔ لا تحذف بلوك من المقدمة أو الخاتمة**

## المهمة الثالثة (مهمة جداً): تحقق إن الفيديو متماسك
- اقرأ المبقاة كأنها الفيديو النهائي — هل فيه فكرة **ناقصة** أو **قفزة غير منطقية**؟
- إذا فيه جملة محذوفة تكمّل فكرة مبقاة (مثلاً "وصلوا لمرحلة" + "قالوا إنما نحن مصلحون" = جملة واحدة) → أرجعها
- **القاعدة:** كل فكرة لازم يكون لها نسخة واحدة كاملة على الأقل بالفيديو

أرجع JSON:
{"restore": [], "remove": [], "reasons": {}, "note": "ملاحظة"}
إذا كلشي تمام: {"restore": [], "remove": [], "reasons": {}, "note": "تمام"}`;

  try {
    const content2 = await callAI(apiKey, pass2Prompt);
    console.log("[Pass2] Response:", content2.substring(0, 300));
    const match2 = content2.match(/\{[\s\S]*\}/);
    if (match2) {
      const r2 = JSON.parse(match2[0]);
      await writeFile(join(projectDir, "ai_pass2.json"), JSON.stringify(r2, null, 2));

      for (const idx of (r2.restore || [])) {
        if (idx >= 0 && idx < segments.length && segments[idx].status === "remove") {
          segments[idx].status = "keep";
          segments[idx].reason = "أُرجع بمراجعة: " + (r2.reasons?.[idx] || "");
          console.log(`[Pass2] Restored B${idx}`);
        }
      }

      for (const idx of (r2.remove || [])) {
        if (idx >= 0 && idx < segments.length && segments[idx].status === "keep") {
          const wc2 = normText(segments[idx].text).length;
          const reason2 = r2.reasons?.[idx] || r2.reasons?.[String(idx)] || "";
          // Only protect very long blocks with no reason
          if (wc2 > 15 && !reason2) { console.log(`[Pass2] PROTECTED B${idx} (${wc2} words, no reason)`); continue; }
          segments[idx].status = "remove";
          segments[idx].reason = "AI مراجعة: " + reason2;
          console.log(`[Pass2] Removed B${idx}: ${reason2}`);
        }
      }
    }
  } catch(e) { console.error("[Pass2] Error:", e.message); }

  // === مراجعة شاملة نهائية (ك٤): «مخرج AI» يقرأ القص ككل في السياق الكامل ===
  segments = await holisticCutReview(projectDir, segments);

  // حذف الأصوات البعيدة/الخافتة (طلب المستخدم): كلمة بلا معنى صوتها بعيد عن
  // المايك (مثل "صفة واووا") — حتمي بقياس ذروة الصوت من audio.wav.
  await removeDistantBlocks(projectDir, segments);

  const finalKeptCount = segments.filter(s => s.status === "keep").length;
  const finalRemovedCount = segments.filter(s => s.status === "remove").length;
  console.log(`[Step4] Final: kept ${finalKeptCount}, removed ${finalRemovedCount}`);

  // Bake within-block trims so editor (timeline/transcript) == render.
  bakeWithinBlockTrims(segments, speechBlocks);

  await writeFile(join(projectDir, "segments_decision.json"), JSON.stringify(segments, null, 2));
  return segments;
}

// ك٤: «مخرج AI» — مراجعة شاملة نهائية. ترى كل القرارات (مُبقى + محذوف مع
// الأسباب) + السكربت الناتج الكامل، وتصحّح في الاتجاهين:
//   • تحذف تكراراً/استطراداً نجا من الباسّات السابقة.
//   • ترجّع جملة مهمة/وصل اتحذفت غلط (مثل "بنيت skill … Claude").
// بحراسة صارمة: ثقة ≥0.7، سقف ربع البلوكات، حماية الافتتاحية، عدم تجاوز 60%
// حذف. إن فشل الاستدعاء → نرجّع القرارات كما هي (غير قاتل).
// حذف البلوكات «بعيدة الصوت»: المتكلم يقول كلمة/كلمتين بصوت خافت بعيد عن المايك
// (تمتمة/تردد) — معناها مفقود وصوتها يطلع أخفض بكثير من ذروة كلامه الطبيعي.
// حتمي: نقيس ذروة الصوت (max_volume عبر ffmpeg volumedetect) للملف كله كمرجع،
// ثم لكل بلوك مُبقى قصير (≤4 كلمات محتوى) نقيس ذروته؛ لو أخفض بـ≥8dB من المرجع
// → خارج المايك → حذف. الحد على «القصير» فقط يضمن ألا نحذف كلاماً حقيقياً هادئاً.
async function measurePeakDb(audioPath, ss, to) {
  const r = await runCmd(`ffmpeg -hide_banner -nostats ${ss != null ? `-ss ${ss}` : ""} ${to != null ? `-to ${to}` : ""} -i "${audioPath}" -af volumedetect -vn -f null - 2>&1`);
  const m = (r.stdout + r.stderr).match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  return m ? parseFloat(m[1]) : null;
}
async function removeDistantBlocks(projectDir, segments) {
  try {
    const audioPath = join(projectDir, "audio.wav");
    try { await stat(audioPath); } catch { return; } // no audio → skip
    const refPeak = await measurePeakDb(audioPath); // whole-file loudest moment = normal speech peak
    if (refPeak == null) return;
    const DELTA = 8;            // dB below the reference peak to count as "distant"
    const MAX_WORDS = 4;        // only short fragments are candidates (protect real quiet speech)
    const wordCount = (t) => (t || "").replace(/[^؀-ۿ\sa-zA-Z]/g, " ").trim().split(/\s+/).filter(w => w.length >= 2).length;
    for (const s of segments) {
      if (s.status !== "keep") continue;
      if (wordCount(s.text) > MAX_WORDS) continue;
      if (!(s.end > s.start)) continue;
      const peak = await measurePeakDb(audioPath, s.start, s.end);
      if (peak == null) continue;
      if (peak <= refPeak - DELTA) {
        s.status = "remove";
        s.reason = `صوت بعيد/خافت خارج المايك (ذروة ${peak.toFixed(1)}dB مقابل ${refPeak.toFixed(1)}dB)`;
        console.log(`[DistantAudio] removed @${s.start?.toFixed?.(1)}s "${(s.text||'').slice(0,30)}" peak=${peak.toFixed(1)}dB ref=${refPeak.toFixed(1)}dB`);
      }
    }
  } catch (e) { console.error("[DistantAudio] error:", e.message); }
}

async function holisticCutReview(projectDir, segments) {
  try {
    const total = segments.length;
    if (total < 4) return segments;
    const fullView = segments.map((s, i) =>
      `[${i}] ${s.status === "keep" ? "✅مُبقى" : "❌محذوف"}${s.reason ? ` (${s.reason})` : ""} "${(s.text || "").slice(0, 120)}"`
    ).join("\n");
    const keptScript = segments.filter(s => s.status === "keep").map(s => s.text).join(" ").slice(0, 3000);

    const prompt = `أنت المحرّر النهائي لفيديو متكلم (talking head). عندك التفريغ كامل مع قرار كل بلوك (مُبقى/محذوف + السبب)، والسكربت الناتج (المبقى فقط بالترتيب). راجع القص **ككل** وتأكد من **السياق الكامل** وتدفّق الكلام.

## التفريغ كامل مع القرارات الحالية:
${fullView}

## السكربت الناتج (اللي بيسمعه المشاهد بالترتيب):
"${keptScript}"

## مهمتك الأساسية = **استرجاع** المحذوف المهم وإصلاح الترابط. الحذف نادر ومتحفّظ جداً.

1. **محذوف مهم غلط (الأهم):** بلوك محذوف لكنه يقدّم **فكرة/معلومة فريدة** ما تنقال بمكان ثاني (اسم أداة/منتج، خطوة، فكرة مفتاحية) أو **ضروري لترابط** الكلام → رجّعه keep. **هذا أولويتك.**
2. **فجوة ترابط:** السكربت يقفز بشكل غريب لأن جملة وصل اتحذفت → رجّعها.
3. **حذف (نادر جداً — فقط بثقة عالية):** احذف بلوك مُبقى **فقط** لو **نفس فكرته بالضبط موجودة في بلوك مُبقى آخر** (تكرار حقيقي عبر البلوكات) → احذف الأضعف. أو ثرثرة/محادثة جانبية واضحة 100%.

## 🚫 قواعد حذف صارمة جداً (الخطأ الأكبر = حذف محتوى مهم):
- ⛔ **ممنوع تحذف بلوك يقدّم فكرة فريدة** غير موجودة في أي بلوك مُبقى آخر — مهما كان "فوضوي".
- ⛔ **التلعثم/التكرار داخل البلوك نفسه** (المتكلم بدأ الجملة وأعادها داخل نفس البلوك) **ليس سبباً للحذف** — هذا يُقصّ تلقائياً ويبقى المحتوى. لا تحذف البلوك بسببه.
- ⛔ **انتبه: بلوكان قد يتكلمان عن نفس الموضوع بأفكار مختلفة** (مثل: بلوك يصف المشكلة، وبلوك يصف الحل) — هذي **مو تكرار**، كلاهما مهم.
- ⛔ الجملة العربية فيها كلمات إنجليزية (skill, Claude, AI) = محتوى صحيح.

## قواعد عامة:
- أرجع **فقط** البلوكات اللي تبي تقلب قرارها، مع \`confidence\` من 0 لـ 1.
- استرجاع (to=keep): ثقة ≥ 0.7. **حذف (to=remove): ثقة ≥ 0.85** (متأكد إن نفس الفكرة في بلوك مُبقى آخر).
- **لا تحذف البلوك [0]** (الافتتاحية) أبداً.
- لا تقلب أكثر من ربع البلوكات. أي شك = اترك القرار.

أرجع JSON فقط:
{"flips": [{"index": 5, "to": "remove", "reason": "...", "confidence": 0.9}, {"index": 12, "to": "keep", "reason": "...", "confidence": 0.85}]}
لو كله تمام: {"flips": []}`;

    const content = await claudeChat(prompt, { temperature: 0.2, max_tokens: 2500 });
    const m = (content || "").match(/\{[\s\S]*\}/);
    if (!m) return segments;
    const parsed = JSON.parse(m[0]);
    const flips = Array.isArray(parsed.flips) ? parsed.flips : [];

    const maxFlips = Math.max(2, Math.floor(total * 0.25));
    let applied = 0;
    for (const f of flips) {
      if (applied >= maxFlips) break;
      const i = Number(f.index);
      if (!Number.isInteger(i) || i < 0 || i >= total) continue;
      const conf = f.confidence ?? 0;
      // الاسترجاع أأمن (≥0.7)؛ الحذف خطر فنطلب ثقة أعلى (≥0.85).
      const needed = f.to === "remove" ? 0.85 : 0.7;
      if (conf < needed) continue;
      if (f.to === "remove") {
        if (i === 0) continue; // حماية الافتتاحية
        if (segments[i].status === "keep") {
          segments[i].status = "remove";
          segments[i].reason = "مراجعة شاملة: " + (f.reason || "تكرار/استطراد");
          applied++;
        }
      } else if (f.to === "keep") {
        if (segments[i].status === "remove") {
          segments[i].status = "keep";
          segments[i].reason = "مراجعة شاملة: استرجاع — " + (f.reason || "محتوى مهم");
          applied++;
        }
      }
    }
    const removedRatio = segments.filter(s => s.status === "remove").length / total;
    console.log(`[HolisticReview] applied ${applied}/${flips.length} flips, removed ratio ${(removedRatio * 100).toFixed(0)}%`);
    await writeFile(join(projectDir, "holistic_review.json"), JSON.stringify({ flips, applied }, null, 2)).catch(() => {});
  } catch (e) {
    console.error("[HolisticReview] error:", e.message);
  }
  return segments;
}

// Step 4.5: Coherence — now handled by Pass 2 & 3 in detectRepetitions
async function verifyCoherence(projectDir, segments) {
  return segments; // Multi-pass AI already handles this
}

// Step 5: Build final segments — word-validated, SKILL-compliant cutting.
// Rules from SKILL.md:
//   - Padding: 0.05s before first word + 0.15s after last word (prevent word clipping)
//   - badge=keep → guaranteed continuous speech. Only split if BOTH silencedetect
//     AND word timestamps agree there's a real gap > 0.5s (not VAD artifacts).
//   - Use word timestamps for precise boundaries (not raw block start/end).
// Bake within-block trims (internal_repeat_at / trim_end_at) into the decision
// start/end + text BEFORE persisting segments_decision.json. The editor timeline,
// transcript panel, update-timeline (editor export), and buildFinalSegments ALL
// key off decision.start/end — only buildFinalSegments honoured internal_repeat_at,
// so the editor showed the full (repeated) block while the render trimmed it, and
// an editor-side export rebuilt final_segments from the untrimmed bounds (repeat
// came back). Baking unifies every consumer. Uses the SAME 0.72 ratio guard as
// buildFinalSegments; idempotent there (start already == internal_repeat_at → skip).
function bakeWithinBlockTrims(decisions, speechBlocks) {
  // نص الكلمات داخل مدى زمني — لعرض الجزء المقصوص كنص سقمنت remove.
  const textInRange = (s, e) => {
    const kept = [];
    for (const b of (speechBlocks || [])) {
      for (const w of (b.words || [])) {
        if (w.start_time >= s - 0.02 && w.end_time <= e + 0.05) kept.push(w.content);
      }
    }
    return kept.join(" ").trim();
  };
  // الأجزاء المقصوصة تُجمع كسقمنتات remove **ظاهرة** على التايم لاين (طلب المستخدم:
  // كل الكلام لازم يكون عليه سقمنت — التكرار المقصوص يظهر أحمر لا يختفي بصمت).
  const removed = [];
  for (const d of decisions) {
    if (d.status !== "keep") continue;
    let changed = false;
    if (d.internal_repeat_at && d.internal_repeat_at > d.start) {
      let rep = d.internal_repeat_at;
      // احفظ النفي القيادي (فلا/لا/ما…) الواقع مباشرة قبل نقطة القص — وإلا ينعكس
      // المعنى ("فلا نستغرب" → "نستغرب"). يعالج كل المصادر (الكاشف + AI [REPEAT_AT]).
      const blk = (speechBlocks || []).find((b) => (b.words || []).some((w) => Math.abs((w.start_time ?? -9) - rep) < 0.06));
      if (blk) {
        const ws = blk.words;
        const idx = ws.findIndex((w) => Math.abs((w.start_time ?? -9) - rep) < 0.06);
        if (idx > 0) {
          const prev = (ws[idx - 1].content || "").trim().replace(/[.،؟!]+$/u, "");
          if (/^(لا|فلا|ولا|ما|مو|مش|لن|لم|ليس)$/u.test(prev)) rep = ws[idx - 1].start_time;
        }
      }
      const blockDur = d.end - d.start;
      const cut = rep - d.start;
      if (blockDur > 0 && cut / blockDur <= 0.72) {
        removed.push({
          start: d.start, end: rep,
          text: textInRange(d.start, rep),
          status: "remove",
          reason: "retake: إعادة داخل البلوك — أُبقي آخر أداء",
          word_trim: null, internal_repeat_at: null, trim_end_at: null,
        });
        d.start = rep; changed = true;
      }
    }
    if (d.trim_end_at && d.trim_end_at < d.end) {
      removed.push({
        start: d.trim_end_at, end: d.end,
        text: textInRange(d.trim_end_at, d.end),
        status: "remove",
        reason: "قص ذيل — زبالة/تكرار بعد نهاية الجملة",
        word_trim: null, internal_repeat_at: null, trim_end_at: null,
      });
      d.end = d.trim_end_at; changed = true;
    }
    if (changed) {
      // Re-derive the displayed text from the words actually inside the trimmed
      // range (tight bounds — no leading-word leak from getWordsInRange's tolerance).
      const kept = [];
      for (const b of (speechBlocks || [])) {
        for (const w of (b.words || [])) {
          if (w.start_time >= d.start - 0.02 && w.end_time <= d.end + 0.05) kept.push(w.content);
        }
      }
      const t = kept.join(" ").trim();
      if (t) d.text = t;
    }
  }
  // أدرج الأجزاء المقصوصة كسقمنتات remove (نص غير فارغ فقط) ورتّب زمنياً —
  // فيظهر التكرار أحمر على التايم لاين وخانة التفريغ بدل أن يختفي.
  if (removed.length) {
    for (const r of removed) {
      if (r.text && r.end - r.start > 0.15) decisions.push(r);
    }
    decisions.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  }
  return decisions;
}

function buildFinalSegments(decisions, silences, speechBlocks) {
  const keepBlocks = decisions.filter((d) => d.status === "keep");
  const segments = [];

  for (const block of keepBlocks) {
    let segStart = block.word_trim?.trim_start_until || block.start;
    let segEnd = block.end;

    // Handle within-block repetitions: trim the first part (keep the later version)
    // USER BUG: the repeat detector was over-aggressive — a comparative
    // sentence like "سعر الأداة كان سابقاً ب 100 ريال، الأداة سعرها 50 ريال"
    // triggered a false positive on the word "الأداة" and the first half got
    // cut. Safety net: never trim more than 30% of the block from the start.
    // If the proposed cut exceeds that, ignore it — the sentence is almost
    // certainly NOT a repeat, and losing 30%+ of speech is a worse error
    // than leaving a rare real repeat in.
    if (block.internal_repeat_at && block.internal_repeat_at > segStart) {
      const blockDur = block.end - block.start;
      const cutAmount = block.internal_repeat_at - block.start;
      // ك٤: رُفِع من 0.30 → 0.55 — إعادة الجملة كاملة (المتكلم يقول الجملة ثم
      // يعيدها) تكون ~50% من البلوك، فالحارس القديم كان يرفض تقليمها ويبقي
      // التكرار ظاهراً (شكوى المستخدم: "من خلال بس فقط... من خلال فقط شات").
      // ثم رُفِع 0.55 → 0.72: المتكلم يعيد الجملة الافتتاحية ٣ مرات ("بنيت skill
      // … بنيت skill … بنيت skill فقط") = الإبقاء على آخر تيك يقص ~57-67%. الكاشف
      // الجديد (detectWithinBlockRestart) عنده حارس subset قوي فالنِسَب العالية
      // موثوقة. تحقّق على الـ corpus: 0.72 يفعّل فقط الإعادات الثلاثية الصحيحة.
      const MAX_TRIM_RATIO = 0.72;
      if (blockDur > 0 && cutAmount / blockDur > MAX_TRIM_RATIO) {
        console.log(`[BuildSeg] IGNORING internal_repeat_at=${block.internal_repeat_at.toFixed(2)}s on block @${block.start.toFixed(2)}s — would cut ${(cutAmount / blockDur * 100).toFixed(0)}% of block (> ${MAX_TRIM_RATIO * 100}%). Likely a false-positive repeat.`);
      } else {
        segStart = block.internal_repeat_at;
        console.log(`[BuildSeg] Trimming block start at ${block.internal_repeat_at}s (internal repeat)`);
      }
    }

    // Handle end-trim: cut garbage/hesitation from end of block
    if (block.trim_end_at && block.trim_end_at < segEnd) {
      segEnd = block.trim_end_at;
      console.log(`[BuildSeg] Trimming block end at ${block.trim_end_at}s (trailing garbage)`);
    }

    // Snap start to silence boundary if it falls inside a silence
    for (const silence of silences) {
      if (segStart >= silence.start && segStart <= silence.end) {
        segStart = silence.end;
      }
    }

    if (segStart >= segEnd) {
      console.log(`[BuildSeg] Skipping invalid segment: start=${segStart.toFixed(2)} >= end=${segEnd.toFixed(2)}`);
      continue;
    }

    // Find the matching speech block's words for this decision
    const blockWords = [];
    if (speechBlocks) {
      for (const sb of speechBlocks) {
        if (sb.words) {
          for (const w of sb.words) {
            if (w.start_time >= segStart - 0.3 && w.end_time <= segEnd + 0.3) {
              blockWords.push(w);
            }
          }
        }
      }
    }

    // Split on internal silences — ONLY real pauses, not breathing gaps.
    // silencedetect picks up breathing gaps (0.6-1.0s) which are natural speech rhythm.
    // Real "cut-worthy" silences are 1.5s+ (speaker stopped/thinking/retaking).
    // For very long segments (> 20s), lower threshold to 1.2s to break up huge clips.
    const segDuration = segEnd - segStart;
    const silenceThreshold = segDuration > 20 ? 1.2 : 1.5;

    const realSplitPoints = [];
    const internalSilences = silences.filter(
      s => s.start > segStart + 0.2 && s.end < segEnd - 0.2 && (s.end - s.start) >= silenceThreshold
    );
    for (const sil of internalSilences) {
      realSplitPoints.push(sil);
      console.log(`[BuildSeg] Split at silence ${sil.start.toFixed(2)}-${sil.end.toFixed(2)} (${(sil.end-sil.start).toFixed(2)}s, threshold=${silenceThreshold}s)`);
    }

    if (realSplitPoints.length > 0) {
      let currentStart = segStart;
      for (const sil of realSplitPoints.sort((a, b) => a.start - b.start)) {
        const clipEnd = sil.start;
        if (clipEnd - currentStart > 0.5) {
          const clipText = getWordsInRange(speechBlocks, currentStart, clipEnd);
          segments.push({
            start: Math.max(0, currentStart - 0.05),
            end: clipEnd + 0.15,
            text: clipText || block.text,
          });
        }
        currentStart = sil.end;
      }
      // Last clip after final split
      if (segEnd - currentStart > 0.5) {
        const clipText = getWordsInRange(speechBlocks, currentStart, segEnd);
        segments.push({
          start: Math.max(0, currentStart - 0.05),
          end: segEnd + 0.15,
          text: clipText || block.text,
        });
      }
    } else {
      // No valid split points — output as single segment with SKILL padding
      segments.push({
        start: Math.max(0, segStart - 0.05),
        end: segEnd + 0.10,
        text: block.text,
      });
    }
  }

  return segments;
}

// Helper: get words text within a time range from speech blocks
function getWordsInRange(speechBlocks, rangeStart, rangeEnd) {
  if (!speechBlocks) return "";
  const words = [];
  for (const block of speechBlocks) {
    if (block.words) {
      for (const w of block.words) {
        if (w.start_time >= rangeStart - 0.15 && w.end_time <= rangeEnd + 0.15) {
          words.push(w.content);
        }
      }
    }
  }
  return words.join(" ");
}

// Step 6: Build segment metadata with timeline remapping
// Adds a 0.05s silence gap between each cut for natural breathing room
const CUT_GAP = 0.10; // seconds of silence between cuts (breathing room)

function buildSegmentMeta(segments, fps) {
  let outputFrame = 0;
  const gapFrames = Math.round(CUT_GAP * fps);
  return segments.map((seg, idx) => {
    // Add gap before every segment except the first
    if (idx > 0) outputFrame += gapFrames;
    const duration = seg.end - seg.start;
    const durationFrames = Math.ceil(duration * fps);
    const fromFrame = outputFrame;
    const outputStart = fromFrame / fps;
    outputFrame += durationFrames;

    return {
      ...seg,
      duration,
      durationFrames,
      fromFrame,
      outputStart,
      outputEnd: outputStart + duration,
    };
  });
}

// Helper: Convert original time to output time — with fallback to nearest segment
function originalToOutput(origTime, segmentMeta) {
  // Exact match first
  for (const seg of segmentMeta) {
    if (origTime >= seg.start && origTime <= seg.end) {
      return seg.outputStart + (origTime - seg.start);
    }
  }
  // Fallback: find nearest segment within 0.3s
  let bestDist = 0.3;
  let bestResult = null;
  for (const seg of segmentMeta) {
    if (origTime < seg.start && seg.start - origTime < bestDist) {
      bestDist = seg.start - origTime;
      bestResult = seg.outputStart;
    }
    if (origTime > seg.end && origTime - seg.end < bestDist) {
      bestDist = origTime - seg.end;
      bestResult = seg.outputEnd;
    }
  }
  return bestResult;
}

// Step 7: Build captions with word-level timestamps — IMPROVED
async function buildCaptionsStep(projectDir, decisions, speechBlocks, segmentMeta) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const keepSegs = decisions.filter(s => s.status === "keep");

  // Words to always strip from captions — ElevenLabs hallucinations that survived
  // the post-transcription filter (e.g. arrived via Speechmatics fallback or
  // correctTranscript didn't catch them).
  const CAPTION_STRIP_WORDS = new Set(["la", "laa", "lah", "the", "mm", "hmm", "uh", "um"]);
  const shouldStripWord = (txt) => {
    const lower = (txt || "").toLowerCase().replace(/[.,،؟?!]/g, "").trim();
    return CAPTION_STRIP_WORDS.has(lower);
  };

  // Gather all words from kept segments with their OUTPUT times
  const allKeptWords = [];
  const seenWordTimes = new Set();
  for (const seg of keepSegs) {
    for (const block of speechBlocks) {
      if (block.words) {
        for (const w of block.words) {
          if (w.start_time >= seg.start - 0.3 && w.end_time <= seg.end + 0.3) {
            // Skip hallucinated filler words
            if (shouldStripWord(w.content)) {
              console.log(`[Captions] Stripped filler word "${w.content}" @${w.start_time.toFixed(2)}s`);
              continue;
            }
            // Deduplicate: avoid adding same word twice if blocks overlap
            const wordKey = `${w.start_time.toFixed(3)}-${w.end_time.toFixed(3)}`;
            if (seenWordTimes.has(wordKey)) continue;
            seenWordTimes.add(wordKey);
            const outStart = originalToOutput(w.start_time, segmentMeta);
            const outEnd = originalToOutput(w.end_time, segmentMeta);
            if (outStart !== null && outEnd !== null) {
              allKeptWords.push({
                content: w.content,
                originalStart: w.start_time,
                originalEnd: w.end_time,
                globalStart: outStart,
                globalEnd: outEnd,
              });
            }
          }
        }
      }
    }
  }

  // Sync: update decisions text with actual mapped words (so website matches video)
  try {
    const decPath = join(projectDir, "segments_decision.json");
    const decisions2 = JSON.parse(await readFile(decPath, "utf-8"));
    for (const seg of keepSegs) {
      if (seg.status === "remove") continue;
      const segWords = allKeptWords.filter(w => w.originalStart >= seg.start - 0.3 && w.originalEnd <= seg.end + 0.3);
      if (segWords.length > 0) {
        const idx = decisions2.findIndex(d => Math.abs(d.start - seg.start) < 0.05 && Math.abs(d.end - seg.end) < 0.05);
        if (idx >= 0) decisions2[idx].text = segWords.map(w => w.content).join(" ");
      }
    }
    await writeFile(decPath, JSON.stringify(decisions2, null, 2));
    console.log("[CaptionSync] Updated decisions text with mapped words");
  } catch(e) { console.error("[CaptionSync] Error:", e.message); }

  // Build text for Claude to split into lines
  const fullText = allKeptWords.map(w => w.content).join(" ");

  // Use Claude to intelligently split into caption lines — max 4 words per line
  const prompt = `قسّم النص التالي لأسطر كابشن. كل سطر **2 إلى 4 كلمات فقط — لا يتجاوز 4 أبداً**.

القواعد الصارمة:
- **أقصى عدد كلمات بالسطر: 4** — لا استثناء مطلقاً
- المثالي 2 إلى 3 كلمات بالسطر
- كل سطر لازم يكون **جملة مفهومة** لو شخص قرأها بدون صوت
- لا تقطع وسط عبارة دينية أو دعاء أو اسم مركب أو فعل وفاعل
- لا تفصل بين الفعل والمفعول به أو بين الصفة والموصوف
- لا تخلي سطر ينتهي بحرف جر أو عطف وحده (في، على، و، أو)
- إذا الجملة طويلة: قسّمها لعدة أسطر (كل واحد 2-4 كلمات) بشكل منطقي
- كل سطر لازم يكون قابل للقراءة بشكل مستقل ومفهوم

النص: ${fullText}

أرجع JSON array فقط بهذا الشكل (wordIndices = مواقع الكلمات بالنص بالترتيب من 0):
[
  { "wordIndices": [0, 1, 2] },
  { "wordIndices": [3, 4, 5, 6] }
]`;

  try {
    const content = await claudeChat(prompt, { temperature: 0.2, max_tokens: 8000 });
    const jsonMatch = (content || "").match(/\[[\s\S]*\]/);
    let lineGroups = jsonMatch ? JSON.parse(jsonMatch[0]) : [];

    // ENFORCE max 4 words per line — split any group that exceeds
    const enforcedGroups = [];
    for (const group of lineGroups) {
      const indices = group.wordIndices || [];
      if (indices.length <= 4) {
        enforcedGroups.push(group);
      } else {
        // Split into chunks of 3-4
        for (let j = 0; j < indices.length; j += 3) {
          const chunk = indices.slice(j, Math.min(j + 4, indices.length));
          // Don't leave a lonely last word — merge with previous
          if (chunk.length === 1 && enforcedGroups.length > 0) {
            const prev = enforcedGroups[enforcedGroups.length - 1];
            if (prev.wordIndices.length < 4) {
              prev.wordIndices.push(chunk[0]);
              continue;
            }
          }
          enforcedGroups.push({ wordIndices: chunk });
        }
      }
    }
    lineGroups = enforcedGroups;

    const captions = lineGroups.map(group => {
      const indices = group.wordIndices || [];
      const words = indices.map(i => allKeptWords[i]).filter(Boolean);
      if (words.length === 0) return null;

      return {
        text: words.map(w => w.content).join(" "),
        startTime: words[0].globalStart,
        endTime: words[words.length - 1].globalEnd,
        words: words.map(w => ({
          text: w.content,
          globalStart: w.globalStart,
          globalEnd: w.globalEnd,
          originalStart: w.originalStart,
          originalEnd: w.originalEnd,
        })),
      };
    }).filter(Boolean);

    // FINAL SAFETY: split any caption still > 4 words into 3-word chunks
    const safeCaptions = [];
    for (const cap of captions) {
      const words = cap.words || [];
      if (words.length <= 4) {
        safeCaptions.push(cap);
      } else {
        // Split into 3-word chunks using word timestamps
        let wi = 0;
        while (wi < words.length) {
          const remaining = words.length - wi;
          let chunkSize = 3;
          if (remaining <= 4) chunkSize = remaining;
          else if (remaining === 5) chunkSize = 3;
          const chunk = words.slice(wi, wi + chunkSize);
          safeCaptions.push({
            text: chunk.map(w => w.text).join(" "),
            startTime: chunk[0].globalStart,
            endTime: chunk[chunk.length - 1].globalEnd,
            words: chunk,
          });
          wi += chunkSize;
        }
      }
    }

    // Gap filling
    for (let i = 0; i < safeCaptions.length - 1; i++) {
      const gap = safeCaptions[i + 1].startTime - safeCaptions[i].endTime;
      if (gap < 0.5 && gap > 0) safeCaptions[i].endTime = safeCaptions[i + 1].startTime;
    }

    console.log(`[Captions] Generated ${safeCaptions.length} caption lines (from ${captions.length} AI groups)`);
    await writeFile(join(projectDir, "captions.json"), JSON.stringify(safeCaptions, null, 2));
    return safeCaptions;
  } catch (err) {
    console.error("Caption build error:", err);
    // Smart fallback: chunk by 3-4 words, respecting natural breaks
    const captions = [];
    const breakChars = [".", "،", "؟", "!", "؛"]; // Arabic punctuation
    let i = 0;
    while (i < allKeptWords.length) {
      // Default chunk size 3, but allow 4 if no natural break
      let chunkSize = 3;
      // Check if word at position i+2 ends with punctuation → take 3
      if (i + 2 < allKeptWords.length) {
        const w2 = allKeptWords[i + 2].content;
        if (breakChars.some(c => w2.endsWith(c))) {
          chunkSize = 3;
        } else if (i + 3 < allKeptWords.length) {
          chunkSize = 4; // extend to 4 if no break at 3
        }
      }
      // Don't leave a single trailing word
      if (i + chunkSize >= allKeptWords.length - 1 && allKeptWords.length - i <= 4) {
        chunkSize = allKeptWords.length - i;
      }
      const chunk = allKeptWords.slice(i, i + chunkSize);
      if (chunk.length > 0) {
        captions.push({
          text: chunk.map(w => w.content).join(" "),
          startTime: chunk[0].globalStart,
          endTime: chunk[chunk.length - 1].globalEnd,
          words: chunk.map(w => ({ text: w.content, globalStart: w.globalStart, globalEnd: w.globalEnd })),
        });
      }
      i += chunkSize;
    }
    // Gap filling
    for (let j = 0; j < captions.length - 1; j++) {
      const gap = captions[j + 1].startTime - captions[j].endTime;
      if (gap < 0.5 && gap > 0) captions[j].endTime = captions[j + 1].startTime;
    }
    await writeFile(join(projectDir, "captions.json"), JSON.stringify(captions, null, 2));
    return captions;
  }
}

// ───── حدّ معدّل على أغلى مسار في الموقع ─────
// /api/process هو البوابة الوحيدة للمعالجة والتصدير (خطوة ٧ تنادي الرندر
// داخلياً). بلا حدّ يقدر مستخدم واحد — أو سكربت — يطلق عشرات المعالجات
// بالثانية فيغرق طابور الرندر ويحرق رصيده، حتى لو ما انهار الخادم.
//
// حدّان منفصلان لأن الكلفة مختلفة جذرياً:
//   خطوات ٠–٥ (البايبلاين): ٦ نداءات لكل مشروع + إعادات محاولة ⇒ سقف سخيّ
//   خطوات ٦–٧ (التصدير):    الأغلى (كروم بلا واجهة) ⇒ سقف أضيق
// المفتاح = معرّف المستخدم لا الـIP، فشبكة مكتب كاملة ما تتعاقب بسبب واحد.
const PIPELINE_LIMIT = { max: 60, windowMs: 10 * 60_000 };
const EXPORT_LIMIT = { max: 30, windowMs: 10 * 60_000 };

// Main processing endpoint
export async function POST(request) {
  try {
    const { projectId, step, captionStyle, captionTick, captionYPosition, captionScale, captionBlend, hlText, hlBg, hookStyle, skipMotion, headlineYPosition, headlineXPosition, headlineScale, headlineStyle, fontId, logoUrl, logoPosition, colorSettings, effectsSettings, backgroundOverlay, engine } = await request.json();

    // الاستدعاء الداخلي (سيرفر → سيرفر) معفى: البايبلاين نفسه ينادي هذا المسار،
    // وتحديده يعني كسر المعالجة لا حمايتها.
    const isInternal = request.headers.get(INTERNAL_HEADER) === getInternalKey();
    if (!isInternal) {
      const rlUser = getSessionUser(request);
      // الأدمن معفى (اختبار داخلي). بلا جلسة نرجع للـIP كاحتياط.
      if (!rlUser || rlUser.role !== "admin") {
        const who = rlUser?.id || "ip:" + clientIp(request);
        const isExport = step === 6 || step === 7;
        const allowed = rateLimit(
          "process:" + (isExport ? "export" : "pipe") + ":" + who,
          isExport ? EXPORT_LIMIT : PIPELINE_LIMIT,
        );
        if (!allowed) {
          return NextResponse.json(
            { error: isExport
                ? "صدّرت فيديوهات كثيرة بوقت قصير — استريح شوي وجرّب بعد ١٠ دقائق."
                : "طلبات كثيرة بوقت قصير — استريح شوي وجرّب بعد ١٠ دقائق." },
            { status: 429 },
          );
        }
      }
    }
    const projectDir = join(/*turbopackIgnore: true*/ PROJECTS_ROOT, projectId);
    const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
    const inputPath = meta.inputPath;

    let result = {};

    switch (step) {
      case 0: {
        // Step 0: Analyze video + extract audio + detect silences — ALL IN PARALLEL
        const [videoInfo, _audio, silences] = await Promise.all([
          analyzeVideo(projectDir, inputPath),
          extractAudio(projectDir, inputPath),
          detectSilences(projectDir, inputPath),
        ]);
        // حصة الفيديوهات — **حجز فقط، بلا خصم** (بعد ffprobe حتى نفحص حد المدة).
        // الخصم الفعلي عند اكتمال step 5. الأدمن بلا حصة، والمشروع القديم بلا مالك
        // ما يُفحص.
        //
        // ⚠️ القفل + إعادة قراءة meta من القرص + الحفظ الفوري إلزامية: بدونها
        // نداءان متزامنان لـstep 0 (StrictMode بالتطوير، أو ضغطتان / تبويبان /
        // تحديث الصفحة) يقرآن العلم "false" معاً — وهذا بالضبط ما جعل مستخدماً
        // جديداً يشوف «خلّصت فيديوهات الشهر» على **أول فيديو** له.
        const reserve = await withProjectLock(`charge:${projectId}`, async () => {
          const metaPath = join(projectDir, "meta.json");
          const fresh = JSON.parse(await readFile(metaPath, "utf-8"));
          if (fresh.videoCharged || fresh.videoReserved || !fresh.ownerId) return { ok: true };
          const owner = findUserById(fresh.ownerId);
          if (owner && owner.role !== "admin") {
            const inFlight = await countReservedVideos(fresh.ownerId, projectId);
            const chk = canChargeVideo(fresh.ownerId, videoInfo?.duration || 0, inFlight);
            if (!chk.ok) return { ok: false, error: chk.error };
          }
          fresh.videoReserved = true;
          fresh.reservedAt = Date.now();
          await writeJsonAtomic(metaPath, fresh); // الحجز دائم قبل أي نداء ثانٍ
          return { ok: true };
        });
        if (!reserve.ok) {
          return NextResponse.json({ error: reserve.error }, { status: 402 });
        }
        meta.videoReserved = true;
        meta.reservedAt = meta.reservedAt || Date.now();
        meta.videoInfo = videoInfo;
        meta.silences = silences;
        meta.currentStep = 1;
        result = { videoInfo, silencesCount: silences.length };
        // Enhance audio in background (non-blocking)
        enhanceAudio(projectDir, inputPath).then(path => {
          if (path) console.log("Audio enhanced:", path);
        }).catch(() => {});
        break;
      }
      case 1: {
        // Step 1: Transcription + AI text correction
        let speechBlocks = await transcribeAudio(projectDir);
        speechBlocks = await correctTranscript(projectDir, speechBlocks);
        // RC1: guarantee the deterministic within-block restart trim runs even
        // if correctTranscript bailed early (no OPENROUTER key) or the AI call
        // failed/returned junk. Idempotent — skips blocks already marked.
        if (applyWithinBlockRestartTrim(speechBlocks) > 0) {
          await writeFile(join(projectDir, "speech_blocks.json"), JSON.stringify(speechBlocks, null, 2));
        }
        meta.currentStep = 2;
        result = { speechBlocks, count: speechBlocks.length };
        break;
      }
      case 2: {
        // Step 2: Detect repetitions + coherence check (depends on transcription)
        const speechBlocks = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8"));
        let decisions = await detectRepetitions(projectDir, speechBlocks);
        decisions = await verifyCoherence(projectDir, decisions);

        // Auto-rebuild final_segments after AI cleanup (so step 5 has correct data)
        try {
          const silences2 = JSON.parse(await readFile(join(projectDir, "silences.json"), "utf-8"));
          const videoInfo2 = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8"));
          let sb2 = [];
          try { sb2 = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8")); } catch(e) {}
          const fs2 = buildFinalSegments(decisions, silences2, sb2);
          try {
            await trimSegmentTails(join(projectDir, "audio.wav"), fs2);
            await syncDecisionsToSegments(projectDir, fs2);
          } catch (e) { console.error("[TailTrim] تخطّي:", e?.message); }
          const sm2 = buildSegmentMeta(fs2, videoInfo2.fps);
          // Use last outputEnd (accounts for inter-segment gaps) — see Step 3 note.
          const dur2 = sm2.length > 0 ? sm2[sm2.length - 1].outputEnd : 0;
          await writeFile(join(projectDir, "final_segments.json"), JSON.stringify({
            segments: sm2, totalDuration: dur2,
            originalDuration: Math.max(videoInfo2.duration, ...decisions.map(d => d.end || 0)),
            removedCount: { total: decisions.filter(d => d.status === "remove").length, kept: decisions.filter(d => d.status === "keep").length }
          }, null, 2));
          console.log("[Step2] Auto-rebuilt final_segments:", sm2.length, "segs,", dur2.toFixed(1)+"s");
        } catch(e) { console.error("[Step2] Auto-rebuild error:", e.message); }

        meta.currentStep = 3;
        result = { decisions };
        break;
      }
      case 3: {
        // Step 3: Build segments (depends on decisions + silences + speechBlocks for text)
        const decisions = JSON.parse(await readFile(join(projectDir, "segments_decision.json"), "utf-8"));
        const silences = JSON.parse(await readFile(join(projectDir, "silences.json"), "utf-8"));
        const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8"));
        let speechBlocks3 = [];
        try { speechBlocks3 = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8")); } catch(e) {}
        const finalSegments = buildFinalSegments(decisions, silences, speechBlocks3);
        // تشذيب الذيول بالطاقة النسبية — silencedetect عاجز عن البيئات الصاخبة.
        try {
          await trimSegmentTails(join(projectDir, "audio.wav"), finalSegments);
          // المصدران يجب أن يتطابقا وإلا انزاح الكابشن عن الصوت تراكمياً.
          await syncDecisionsToSegments(projectDir, finalSegments);
        } catch (e) { console.error("[TailTrim] تخطّي:", e?.message); }
        const segmentMeta = buildSegmentMeta(finalSegments, videoInfo.fps);
        // totalDuration must match the true output end (includes 0.1s gaps between segments)
        // Old code summed only `s.duration` — ignored gaps, so totalDuration < last outputEnd,
        // causing composition to cut the last overlay short.
        const totalNewDuration = segmentMeta.length > 0
          ? segmentMeta[segmentMeta.length - 1].outputEnd
          : 0;
        const segmentData = {
          segments: segmentMeta,
          totalDuration: totalNewDuration,
          originalDuration: Math.max(videoInfo.duration, ...decisions.map(d => d.end || 0), ...silences.map(s => s.end || 0)),
          removedCount: {
            total: decisions.filter((d) => d.status === "remove").length,
            kept: decisions.filter((d) => d.status === "keep").length,
          },
        };
        await writeFile(join(projectDir, "final_segments.json"), JSON.stringify(segmentData, null, 2));
        meta.currentStep = 4;
        result = segmentData;
        break;
      }
      case 4: {
        // Step 4: Build captions only (preview happens in browser via segment-skip)
        const decisions4 = JSON.parse(await readFile(join(projectDir, "segments_decision.json"), "utf-8"));
        const speechBlocks4 = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8"));
        const segData4 = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));

        const captions = await buildCaptionsStep(projectDir, decisions4, speechBlocks4, segData4.segments);

        meta.currentStep = 5;
        result = { captions, count: captions.length, previewReady: true };
        break;
      }
      case 5: {
        // Step 5: Headlines + Motion proposals + Generate motion code — ALL TOGETHER
        const segData5 = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));

        // نمط المشروع يحدّد طريقة الإنتاج:
        //   "ai" (الافتراضي): هوك + توزيع موشن/بيرول/سبلت ذكي (السلوك الحالي).
        //   "split-broll": كل الفيديو سبلت، بدون هوك ولا موشن جرافكس.
        //   "broll-only": كل الفيديو بيرول، بدون هوك ولا موشن جرافكس.
        const mode = meta.mode || "ai";
        let headlines = [];
        let motionProposals = [];
        if (mode === "split-motion") {
          // نمط «سبلت موشن»: لا هوك ولا لقطات — المتكلم بالنصف السفلي طوال
          // الفيديو، والنصف العلوي composition موشن متواصل يتولّد بكود مخصص
          // لكل مشهد (جملة) في src/lib/topmotion.js. لا motion_codes هنا.
          motionProposals = [];
          try {
            const tm = await generateTopMotion(projectDir, projectId);
            meta.topMotion = tm;
            console.log(`[Step5] topmotion: ${tm.scenes} مشهد (${tm.aiScenes} AI) على ${tm.durationSec.toFixed(1)}ث`);
          } catch (e) {
            // لا نكسر البايبلاين — المعاينة تعيد المحاولة تلقائياً عبر
            // /api/project/generate-topmotion عند فتح المحرر.
            console.error("[Step5] topmotion generation failed:", e?.message || e);
            meta.topMotion = { error: e?.message || String(e), failedAt: Date.now() };
          }
        } else if (mode === "split-broll" || mode === "broll-only") {
          // النمطان الجديدان: لا هوك (headlines فارغة)، overlay موحّد لكل segment.
          motionProposals = await proposeUniformOverlays(
            projectId, segData5.segments, mode === "split-broll" ? "split" : "broll"
          );
          // قاعدة المستخدم: لقطة السبلت بالكثير ~3ث. قسّم المقاطع الطويلة لشرائح،
          // كل شريحة لقطة جديدة بوقت صريح → preview==render من computeOverlayPlan.
          if (mode === "split-broll") {
            const capsForChunk = await readFile(join(projectDir, "captions.json"), "utf-8")
              .then(JSON.parse).catch(() => []);
            motionProposals = await splitLongSplitProposals(
              projectId, segData5.segments, motionProposals, capsForChunk
            );
            meta.motionProposals = motionProposals;
          }
        } else {
          // النمط ai: استدعاء مدموج واحد (سياق + هدلاينات) بدل استدعاءين —
          // أرخص وأسرع (round trip واحد). proposeMotion بعده يلتقط السياق
          // من meta.videoContext (حارس analyzeVideoContext) بلا استدعاء إضافي.
          const merged = await analyzeContextAndHeadlines(projectId, segData5.segments);
          headlines = merged.headlines;
          motionProposals = await proposeMotion(projectId, segData5.segments);
        }
        meta.headlines = headlines;
        meta.motionProposals = motionProposals;

        // Filter: remove proposals pointing to segments that don't exist
        let validProposals = motionProposals.filter(p => {
          if (p.segmentIndex >= 0 && p.segmentIndex < segData5.segments.length) return true;
          console.log(`[Step5] Skipping proposal seg=${p.segmentIndex} — out of range`);
          return false;
        });

        // Rule (user spec): never suggest a split/broll on the same segment
        // as another overlay. AI sometimes proposes both — the first one wins
        // (priority: motion > broll > split, then by arrival order).
        // This guarantees the timeline and the render never see stacked clips.
        // EXCEPTION: split-broll chunks deliberately place MULTIPLE splits inside
        // one long segment (each a distinct ~3s window via customStartTime). They
        // must NOT collide with each other, so the dedup key includes the chunk's
        // start time — chunks of the same segment are kept, real stacking is not.
        {
          const proposalPriority = (p) => (p.type === "motion" ? 0 : p.type === "broll" ? 1 : 2);
          const dedupKey = (p) => p.chunkCount > 1
            ? `${p.segmentIndex}|c${p.chunkIndex}`
            : p.customStartTime != null
              ? `${p.segmentIndex}|t${p.customStartTime}`   // توقيت صريح (فيديو أحادي الكتلة): كل وقت مفتاح مستقل
              : String(p.segmentIndex);
          const ordered = [...validProposals]
            .map((p, idx) => ({ p, idx }))
            .sort((a, b) => proposalPriority(a.p) - proposalPriority(b.p) || a.idx - b.idx);
          const taken = new Set();
          const kept = new Set();
          for (const { p, idx } of ordered) {
            const key = dedupKey(p);
            if (taken.has(key)) {
              console.log(`[Step5] Dropping duplicate overlay on seg ${p.segmentIndex} (type=${p.type}) — already has a higher-priority clip`);
              continue;
            }
            taken.add(key);
            kept.add(idx);
          }
          validProposals = validProposals.filter((_, idx) => kept.has(idx));
        }

        // Rule (user spec): price/discount/guarantee/offer segments must NEVER
        // get a motion — they're highlighted by the DiscountBanner + large
        // caption instead. AI sometimes slips a counter/kinetic here anyway.
        // Keep broll/split (a relevant visual can still help), but strip motion.
        {
          const PRICE_WORDS = [
            "سعر", "السعر", "ريال", "ريالاً", "درهم", "دولار", "دينار", "يورو",
            "خصم", "الخصم", "تخفيض", "حسم", "عرض", "عروض", "العرض",
            "ضمان", "الضمان", "مجاناً", "مجانا", "مجانية", "ببلاش",
            "free", "discount", "offer", "guarantee", "price",
          ];
          // فيديو أحادي الكتلة: الموشن يحمل srcText = نص جملته الفعلية. نفحصه بدل
          // نص المقطع الكامل (segments[0] يحوي كل الكلام بما فيه جمل الضمان، فيشيل
          // كل موشن خطأً). الفيديو العادي: srcText=undefined → يرجع لنص المقطع.
          const isPriceProposal = (p) => {
            const txt = p.srcText != null ? p.srcText : (segData5.segments[p.segmentIndex]?.text || "");
            return PRICE_WORDS.some(w => (txt || "").toLowerCase().includes(w));
          };
          const before = validProposals.length;
          validProposals = validProposals.filter(p => {
            if (p.type === "motion" && isPriceProposal(p)) {
              console.log(`[Step5] Stripping motion at t=${p.customStartTime ?? p.segmentIndex} — price/guarantee sentence (DiscountBanner handles it)`);
              return false;
            }
            return true;
          });
          if (before !== validProposals.length) {
            console.log(`[Step5] Price-segment filter: ${before} → ${validProposals.length} proposals`);
          }
        }

        // Rule (user spec): removed motion types — drop them outright.
        {
          const REMOVED = new Set(["before_after", "glass_card"]);
          const before = validProposals.length;
          validProposals = validProposals.filter(p => {
            if (p.type === "motion" && REMOVED.has(p.motionType)) {
              console.log(`[Step5] Dropping removed motionType="${p.motionType}" on seg ${p.segmentIndex}`);
              return false;
            }
            return true;
          });
          if (before !== validProposals.length) {
            console.log(`[Step5] Removed-types filter: ${before} → ${validProposals.length}`);
          }
        }

        // Rule (user spec): big_word / quote / badge / warning require an
        // image (imageUrl or imageSearch). If the AI forgot to attach one,
        // drop the proposal rather than render a bare text-only version.
        {
          const NEEDS_IMAGE = new Set(["big_word", "quote", "badge", "warning"]);
          const before = validProposals.length;
          validProposals = validProposals.filter(p => {
            if (p.type !== "motion") return true;
            if (!NEEDS_IMAGE.has(p.motionType)) return true;
            const hasImage = !!(p.imageUrl || p.imageSearch || p.props?.imageUrl || p.props?.imageSearch);
            if (!hasImage) {
              console.log(`[Step5] Dropping ${p.motionType} on seg ${p.segmentIndex} — no image provided`);
              return false;
            }
            return true;
          });
          if (before !== validProposals.length) {
            console.log(`[Step5] Image-required filter: ${before} → ${validProposals.length}`);
          }
        }

        // Rule (user spec): never use the same motionType twice in one video.
        // AI sometimes repeats big_word/kinetic/counter. First occurrence wins;
        // later duplicates are dropped (the segment stays, just without motion).
        {
          const seenTypes = new Set();
          const before = validProposals.length;
          validProposals = validProposals.filter(p => {
            if (p.type !== "motion") return true;
            const mt = p.motionType || p.props?.motionType || "";
            if (!mt) return true;
            if (seenTypes.has(mt)) {
              console.log(`[Step5] Dropping duplicate motionType="${mt}" on seg ${p.segmentIndex}`);
              return false;
            }
            seenTypes.add(mt);
            return true;
          });
          if (before !== validProposals.length) {
            console.log(`[Step5] Motion-type dedup: ${before} → ${validProposals.length} proposals`);
          }
        }

        // Rule (user spec): and *also* never use the same visual SHAPE twice.
        // 25 motionType names map down to ~11 real shapes (e.g. counter/gauge/
        // progress_bar all render the same big-number circle). Without this
        // rule the user sees two motions that "look the same but with a
        // different background". Map each type to its underlying shape and
        // dedupe.
        {
          const SHAPE_OF = {
            // 11 distinct visual shapes
            pattern_top_focal: "top_focal",
            pattern_centered_focal: "centered_focal",
            quote: "centered_focal", warning: "centered_focal",
            pattern_highlighted: "highlighted",
            big_word: "highlighted", badge: "highlighted",
            pattern_big_number: "big_number",
            counter: "big_number", gauge: "big_number", progress_bar: "big_number",
            pattern_stacked_lines: "stacked_lines",
            list: "stacked_lines", kinetic: "stacked_lines",
            timeline: "stacked_lines", reveal_text: "stacked_lines",
            pattern_split_focus: "split_focus",
            comparison: "split_focus", scale_compare: "split_focus",
            critical_moment: "critical", phase: "critical",
            typewriter: "typewriter",
            media: "media",
            quran: "sacred", hadith: "sacred",
          };
          const seenShapes = new Set();
          const before = validProposals.length;
          validProposals = validProposals.filter(p => {
            if (p.type !== "motion") return true;
            const mt = p.motionType || p.props?.motionType || "";
            const shape = SHAPE_OF[mt];
            if (!shape) return true;
            if (seenShapes.has(shape)) {
              console.log(`[Step5] Dropping "${mt}" on seg ${p.segmentIndex} — visual shape "${shape}" already used`);
              return false;
            }
            seenShapes.add(shape);
            return true;
          });
          if (before !== validProposals.length) {
            console.log(`[Step5] Shape dedup: ${before} → ${validProposals.length} proposals`);
          }
        }

        // Rule (user spec): diversify bgSeed across motions so we don't see
        // three motions on the same background tone. Assign unique bgSeeds
        // from the 7 available (0..6) in the order proposals arrive. If AI
        // already picked one, honor it; otherwise auto-assign the next free.
        {
          const POOL = [0, 1, 2, 3, 4, 5, 6];
          const used = new Set();
          validProposals.forEach(p => {
            if (p.type !== "motion") return;
            const requested = p.bgSeed ?? p.props?.bgSeed;
            if (typeof requested === "number" && !used.has(requested)) {
              used.add(requested);
              return;
            }
            const free = POOL.find(n => !used.has(n));
            const assigned = free != null ? free : (p.segmentIndex % 7);
            if (p.props) p.props.bgSeed = assigned; else p.bgSeed = assigned;
            used.add(assigned);
            console.log(`[Step5] Auto-assigned bgSeed=${assigned} to ${p.motionType} on seg ${p.segmentIndex}`);
          });
        }

        // Then: generate motion code from proposals (depends on proposals)
        let motionCodes = await generateMotionCode(projectId, validProposals);

        // Defense-in-depth: after code generation, the final motion object may
        // have a motionType that wasn't in the proposal (if generateMotionCode
        // picked one). Re-run the same "no duplicate motionType" dedup on the
        // final codes so the render is guaranteed to have unique types.
        {
          const seen = new Set();
          const before = motionCodes.length;
          motionCodes = motionCodes.filter(mc => {
            if (mc.type !== "motion") return true;
            const mt = mc.props?.motionType || mc.motionType || "";
            if (!mt) return true;
            if (seen.has(mt)) {
              console.log(`[Step5] Post-codegen: dropping duplicate motionType="${mt}" on seg ${mc.segmentIndex}`);
              return false;
            }
            seen.add(mt);
            return true;
          });
          if (before !== motionCodes.length) {
            console.log(`[Step5] Post-codegen dedup: ${before} → ${motionCodes.length} codes`);
            // Persist cleaned codes so render reads the deduped list.
            await writeFile(join(projectDir, "motion_codes.json"), JSON.stringify(motionCodes, null, 2));
          }
        }

        // ⭐ توليد motion HTML داخل المعالجة (server-side). الموشن HTML كان يتولّد
        // فقط عند فتح المحرر (auto-trigger client-side)؛ فلو رُندِر المشروع قبل فتحه
        // — أو تغيّرت props — يقرأ الرندر HTML قديماً/مفقوداً فيطلع الموشن غائباً في
        // الفيديو النهائي. نولّده هنا لكل موشن فيتطابق "التايم لاين == الرندر" دائماً.
        try {
          const reqUrlM = new URL(request.url);
          const fwdBaseM = `${reqUrlM.protocol}//${reqUrlM.host}`;
          let mGen = 0;
          for (let mi = 0; mi < motionCodes.length; mi++) {
            if (motionCodes[mi]?.type !== "motion") continue;
            try {
              // القوالب الحتمية أولاً (نفس مسار المحرّر m14): موشن من قوالب المستخدم
              // الجاهزة + يُختم بـ template/templateProps فيُعدَّل نصه جراحياً. الـ AI
              // (generate-motion-html) فقط fallback لو فشل القالب — لا يُخترع موشن حرّ.
              let r = await fetch(`${fwdBaseM}/api/project/build-motion-template`, {
                method: "POST",
                headers: internalHeaders({ "Content-Type": "application/json" }),
                body: JSON.stringify({ projectId, motionIndex: mi }),
              });
              if (!r.ok) {
                r = await fetch(`${fwdBaseM}/api/project/generate-motion-html`, {
                  method: "POST",
                  headers: internalHeaders({ "Content-Type": "application/json" }),
                  body: JSON.stringify({ projectId, motionIndex: mi }),
                });
              }
              if (r.ok) mGen++;
            } catch (e) { console.error(`[Step5] motion build failed @${mi}:`, e.message); }
          }
          console.log(`[Step5] Generated ${mGen} motion HTML server-side (render == preview).`);
          // أعد قراءة motion_codes (generate-motion-html كتب htmlPath لكل موشن)
          try {
            motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8"));
          } catch {}
          // حارس: أسقط أي موشن فشل توليد الـ HTML له (وإلا يظهر كليب موشن بلا أي
          // حركة بالتايم لاين). نُبقي فقط ما له htmlPath + props فعليين.
          {
            const beforeM = motionCodes.length;
            // الموشن صالح لو له htmlPath (سواء قالب templateProps أو AI props). بدونه
            // فشل التوليد → كليب فاضي يُسقَط.
            motionCodes = motionCodes.filter((mc) => mc.type !== "motion" || mc.htmlPath);
            if (motionCodes.length !== beforeM) {
              console.log(`[Step5] Dropped ${beforeM - motionCodes.length} empty motion(s) without HTML.`);
              await writeFile(join(projectDir, "motion_codes.json"), JSON.stringify(motionCodes, null, 2));
            }
          }
        } catch (e) { console.error("[Step5] motion HTML pass failed:", e.message); }

        meta.motionCodes = motionCodes;
        meta.currentStep = 6;
        meta.status = "ready";
        result = { headlines, motionCodesGenerated: motionCodes.length };

        // ───── نقطة الخصم الوحيدة: المعالجة اكتملت والمستخدم يفتح المحرّر ─────
        // فشلت المعالجة قبل هنا (تفريغ / قص / موشن) ⇒ ما انخصم شي من حصته،
        // ولو أعاد المحاولة وكمّلت يُخصم مرّة واحدة (videoCharged يحرسها).
        // فشل الخصم نفسه (باقة انتهت بين البدء والنهاية) لا يحجب المحرّر —
        // الشغل تمّ فعلاً، فنسجّله بالكونسول ولا نعاقب المستخدم.
        const charged = await withProjectLock(`charge:${projectId}`, async () => {
          const metaPath = join(projectDir, "meta.json");
          let fresh;
          try { fresh = JSON.parse(await readFile(metaPath, "utf-8")); } catch { return false; }
          if (fresh.videoCharged || !fresh.ownerId) return false;
          const owner = findUserById(fresh.ownerId);
          if (owner && owner.role !== "admin") {
            // المدة صفر: حدّها فُحص أصلاً عند الحجز في step 0.
            const ch = chargeVideo(fresh.ownerId, 0, projectId);
            if (!ch.ok) {
              console.error("[credits] تعذّر خصم الفيديو بعد اكتمال المعالجة:", ch.error);
              return false;
            }
          }
          fresh.videoCharged = true;
          await writeJsonAtomic(metaPath, fresh);
          return true;
        });
        if (charged) meta.videoCharged = true;

        // Phase 3 follow-up: lay down auto-SFX cues now that motions +
        // b-rolls are placed. Heuristic only (no Claude call) — drops a
        // riser under the hook, a whoosh before each overlay, a hit on
        // each motion impact, and a shutter at the end. The user can edit
        // / remove them from the Effects panel; this just ensures every
        // exported video has a baseline soundscape automatically.
        try {
          const reqUrl = new URL(request.url);
          const fwdBase = `${reqUrl.protocol}//${reqUrl.host}`;
          fetch(`${fwdBase}/api/project/auto-sfx`, {
            method: "POST",
            // internalHeaders إلزامي — بدونه يرفضه الـ auth middleware ("سجّل دخولك")
            // ويُبتلع الخطأ في .catch فما تتولّد الأصوات (الرايزر مو ينضاف).
            headers: internalHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ projectId }),
          }).catch(() => {});
        } catch {}
        break;
      }
      case 6: // Allow both 6 and 7 for backwards compat
      case 7: {
        // Phase 3 final: render via HyperFrames CLI. Remotion has been
        // fully removed — there is no fallback path. The dedicated
        // /api/project/render-hyperframes endpoint owns concat+master
        // generation+CLI invocation; we just forward.
        // Forward fontId so the render uses the user-selected font instead
        // of falling back to the IBM Plex hardcode (a previous bug).
        const reqUrl = new URL(request.url);
        const fwdBase = `${reqUrl.protocol}//${reqUrl.host}`;
        // بناء الموشنات ذات الفيديو المدموج مسبقاً قبل الرندر. مع البصمة يكون
        // هذا مجانياً حين لا شيء تغيّر (يرجع cached فوراً)، ويضمن أن التصدير لا
        // يخرج أبداً بإطارات سوداء حتى لو لم يسبقه بناء بالخلفية.
        try {
          await fetch(`${fwdBase}/api/project/prebuild-motion-video`, {
            method: "POST",
            headers: internalHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ projectId }),
          }).then(r => r.json());
        } catch (e) { console.error("prebuild-motion-video skipped:", e?.message); }

        const r = await fetch(`${fwdBase}/api/project/render-hyperframes`, {
          method: "POST",
          headers: internalHeaders({ "Content-Type": "application/json" }),
          // إصلاح فجوة الرندر: اللوقو + الألوان + الإفكتات كانت تصل هنا من
          // العميل ثم تُسقَط — نمررها للرندر حتى تظهر بالفيديو النهائي
          // مثل المعاينة (القاعدة الذهبية: المعاينة == الرندر).
          body: JSON.stringify({ projectId, captionStyle, captionTick, captionYPosition, captionScale, captionBlend, hlText, hlBg, hookStyle, headlineStyle, fontId, headlineYPosition, headlineXPosition, headlineScale, logoUrl, logoPosition, colorSettings, effectsSettings, backgroundOverlay }),
        }).then(r => r.json()).catch(e => ({ error: e.message }));
        if (r?.error) {
          return NextResponse.json({ error: "فشل التصدير: " + r.error }, { status: 500 });
        }
        return NextResponse.json({ step: 7, rendering: true, engine: "hyperframes", message: "الرندر بدأ في الخلفية" });
      }
      default:
        return NextResponse.json({ error: "خطوة غير معروفة" }, { status: 400 });
    }

    // videoContext قد يكون كُتب على القرص أثناء الخطوة (analyzeVideoContext) —
    // أعد دمجه كي لا تطغى كتابة meta النهائية على نسخة الذاكرة الأقدم.
    try {
      const diskMeta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      if (diskMeta.videoContext && !meta.videoContext) meta.videoContext = diskMeta.videoContext;
    } catch {}
    await writeFile(join(projectDir, "meta.json"), JSON.stringify(meta, null, 2));
    return NextResponse.json({ step, ...result });
  } catch (err) {
    console.error("Process error:", err);
    return serverError("process", err);
  }
}
