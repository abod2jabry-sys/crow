import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile, writeFile, mkdir, unlink } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { exec as execCb } from "child_process";
import { promisify } from "util";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";
import { claudeChat, claudeVision, lightModel } from "@/lib/claude";

// ⚠️ ممنوع `import ffmpegStatic from "ffmpeg-static"` — Next يبندل الحزمة
// فيصير المسار `/ROOT/node_modules/...` وينفجر ENOENT وقت التشغيل
// (مطبّ موثّق في ARCHITECTURE §12 بند ٨). نبنيه من process.cwd().
const FFMPEG_BIN = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");

const exec = promisify(execCb);
const runCmd = (cmd) => exec(cmd, { maxBuffer: 50 * 1024 * 1024 });

export const dynamic = "force-dynamic";
export const maxDuration = 120; // vision calls can take a bit

// Analyzes every user-uploaded B-roll (vision AI reads 3 frames from each),
// then asks a second AI to map clips → caption segments. The mapping is written
// into motion_codes.json so the Remotion pipeline picks the clips up automatically.

// وصف الفريمات مهمة بسيطة (جملة وصفية واحدة) → الموديل الخفيف Haiku عبر
// claudeVision مباشرة (كان OpenRouter GPT-4o-mini — مزود ثانٍ بلا داعٍ).
const MATCH_MODEL = "anthropic/claude-sonnet-4-6";

// ffmpeg/ffprobe binaries from ffmpeg-static
const FFMPEG = FFMPEG_BIN;

async function extractFramesAsBase64(videoPath, duration, outDir, clipId) {
  // Beginning / middle / end — cap the middle/end at duration - 0.1s to avoid EOF frames.
  const ts = [0.1, Math.max(0.2, duration / 2), Math.max(0.3, duration - 0.15)];
  const frames = [];
  for (let i = 0; i < ts.length; i++) {
    const outPath = join(outDir, `${clipId}_frame_${i}.jpg`);
    const cmd = `"${FFMPEG}" -y -ss ${ts[i].toFixed(2)} -i "${videoPath}" -frames:v 1 -q:v 5 -vf "scale=512:-1" "${outPath}"`;
    try {
      await runCmd(cmd);
      const buf = await readFile(outPath);
      frames.push(`data:image/jpeg;base64,${buf.toString("base64")}`);
      // Keep disk usage low — drop the frame file once encoded
      await unlink(outPath).catch(() => {});
    } catch (e) {
      console.warn(`[analyze] frame extract failed ${outPath}:`, e.message);
    }
  }
  return frames;
}

async function describeClipWithVision(frames) {
  if (frames.length === 0) return null;
  try {
    const text = await claudeVision({
      prompt:
        "You're labeling a short video clip for auto-placement in an Arabic explainer video. " +
        "Look at these 3 frames (start / middle / end). In 8-14 English words describe:\n" +
        "- The subject or object (what is shown)\n" +
        "- The action (what's happening, if any)\n" +
        "- The setting (indoor/outdoor, lighting, mood)\n" +
        "Reply with ONLY the description — no preamble, no bullets, no quotes.",
      imageUrls: frames, // data:image/jpeg;base64,... — claudeVision يحولها base64 source
      max_tokens: 80,
      temperature: 0.2,
      model: lightModel(),
    });
    return (text || "").trim();
  } catch (e) {
    console.error("[analyze] vision failed:", e.message);
    return null;
  }
}

async function matchClipsToSegments(clipsDescribed, captions) {
  // Ask the AI to MATCH each user clip to the best caption/segment OR skip it.
  // The user ask: "if the clip isn't suitable, don't add it". We make that rule explicit
  // and require the AI to attach a 0-1 confidence score. We only place if confidence ≥ 0.7.
  const captionsText = captions.slice(0, 60).map((c, i) =>
    `[${i}] t=${(c.startTime || 0).toFixed(1)}s — "${c.text || ""}"`
  ).join("\n");
  const clipsText = clipsDescribed.map((c, i) =>
    `CLIP_${i} (id=${c.id}, dur=${c.duration.toFixed(1)}s): ${c.description}`
  ).join("\n");

  const prompt = `أنت محرر فيديو. المستخدم **رفع هذه اللقطات عمداً ليستعملها في الفيديو** — فمهمتك إيجاد **أفضل لحظة** لكل لقطة، لا رفضها. الأصل أن كل لقطة تُستعمل.

النص الكامل للفيديو:
${captionsText}

اللقطات المرفوعة (مع وصف بصري من AI للرؤية):
${clipsText}

لكل لقطة اختر **captionIndex** = الجملة الأنسب التي تتقاطع معها بصرياً أو موضوعياً (الشيء/المنتج/الفعل/البيئة المذكورة — ولو ارتباطاً عاماً).
- **وزّعها على كامل مدّة الفيديو** (واحدة بالثلث الأول، وأخرى بالوسط، وأخرى قرب النهاية) — **ممنوع تكدّسها في البداية**.
- confidence (0-1) = قوة التطابق (كن سخيّاً؛ الارتباط المعقول يكفي).
- captionIndex = null لو اللقطة لا تصلح أو ما فيه جملة ذات صلة في تلك المنطقة — **مو شرط تستعمل كل اللقطات**.
- ممنوع جملة الهوك (index=0) ولا أول جملتين، وممنوع نفس الجملة مرتين.

مثال: فيديو عن منتج + لقطة المنتج → ضعها عند جملة تذكر المنتج/فائدته (confidence 0.8+).

أرجع JSON array فقط:
[
  {"clipId": "user_xxx", "captionIndex": 5, "confidence": 0.85, "reason": "لقطة المنتج تطابق ذكر المنتج"},
  {"clipId": "user_yyy", "captionIndex": 12, "confidence": 0.6, "reason": "ارتباط عام معقول"}
]

JSON فقط:`;

  try {
    // المطابقة عبر Claude مباشرة (claudeChat) — أوثق من موديل OpenRouter (كان يرجع
    // فاضياً فيمسح اللقطات). يرجّع نصاً؛ نلتقط JSON array منه.
    const content = await claudeChat(prompt, { temperature: 0.3, max_tokens: 1500 });
    const match = (content || "").match(/\[[\s\S]*\]/);
    return match ? JSON.parse(match[0]) : [];
  } catch (e) {
    console.error("[analyze] matching failed:", e.message);
    return [];
  }
}

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    if (!process.env.ANTHROPIC_API_KEY) {
      return NextResponse.json({ error: "ANTHROPIC_API_KEY missing" }, { status: 500 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    const metaPath = join(projectDir, "meta.json");
    if (!existsSync(metaPath)) return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });

    const meta = JSON.parse(await readFile(metaPath, "utf-8"));
    const userBrolls = Array.isArray(meta.userBrolls) ? meta.userBrolls : [];
    if (userBrolls.length === 0) {
      return NextResponse.json({ error: "لا يوجد لقطات مرفوعة" }, { status: 400 });
    }

    // Load captions (for matching) and final_segments (to resolve segment indices).
    const captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8").catch(() => "[]"));
    const finalData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8").catch(() => ({ segments: [] })));
    const segments = finalData.segments || [];

    // === Step 1: describe each clip with Vision AI (parallel) ===
    const tmpFramesDir = join(projectDir, "user_brolls", "_tmp_frames");
    if (!existsSync(tmpFramesDir)) await mkdir(tmpFramesDir, { recursive: true });

    const described = await Promise.all(userBrolls.map(async (clip) => {
      const videoPath = join(projectDir, clip.filename);
      if (!existsSync(videoPath)) return { id: clip.id, description: null, duration: clip.duration, missing: true };

      // Reuse a cached description if we already computed one (skip vision cost)
      if (clip.description) {
        return { id: clip.id, description: clip.description, duration: clip.duration };
      }
      const frames = await extractFramesAsBase64(videoPath, clip.duration || 4, tmpFramesDir, clip.id);
      const description = await describeClipWithVision(frames);
      return { id: clip.id, description: description || "generic video clip", duration: clip.duration };
    }));

    // Persist descriptions back into meta (so future runs are free)
    for (const d of described) {
      const entry = meta.userBrolls.find(c => c.id === d.id);
      if (entry && d.description && !d.missing) entry.description = d.description;
    }
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    const describedOk = described.filter(d => !d.missing && d.description);
    if (describedOk.length === 0) {
      return NextResponse.json({ error: "فشل تحليل اللقطات", placed: [] }, { status: 500 });
    }

    // === Step 2: AI matches each clip to a caption segment ===
    const matches = await matchClipsToSegments(describedOk, captions);
    // أمان: لو فشلت المطابقة (رجعت فاضية) لا نلمس الوضع القائم إطلاقاً — كان
    // التجريد قبل إعادة الوضع يحذف لقطات موضوعة عند فشل المطابقة.
    if (!Array.isArray(matches) || matches.length === 0) {
      return NextResponse.json({ success: true, analyzed: describedOk.length, placed: [], skipped: [], note: "no-matches-kept-existing" });
    }

    // === Step 3: write placements into motion_codes.json ===
    const motionPath = join(projectDir, "motion_codes.json");
    let motionCodes = [];
    if (existsSync(motionPath)) {
      motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    }

    const usedCaptions = new Set();
    const placedTimes = []; // أوقات اللقطات الموضوعة — لمنع التكدّس الزمني
    // توزيع على كامل الفيديو: مسافة دنيا تكيّفية = المدة/(عدد المطابقات+1) فتتباعد
    // اللقطات على الطول بدل تكدّسها بالبداية.
    const totalDur = captions[captions.length - 1]?.endTime || segments[segments.length - 1]?.end || 0;
    const validMatchCount = matches.filter((m) => m && m.captionIndex != null && m.captionIndex !== 0).length || 1;
    const MIN_USER_BROLL_GAP = Math.max(6, totalDur / (validMatchCount + 1));
    const HOOK_SEC = 4; // أول ثوانٍ = منطقة الهوك (ممنوع وضع لقطة فيها)
    const placed = [];
    const skipped = [];
    // المستخدم رفع اللقطات عمداً ليستعملها — فنخفّض العتبة (الأصل الوضع لا الرفض).
    // العتبة هنا فقط لتفادي وضع لقطة لا تطابق إطلاقاً؛ الارتباط المعقول يكفي.
    const CONFIDENCE_THRESHOLD = 0.4;

    // First, pre-strip any stale placements from previous runs — we always re-decide.
    motionCodes = motionCodes.filter(mc =>
      !mc.userBrollId || !userBrolls.some(c => c.id === mc.userBrollId)
    );
    // And reset `placed` flags in meta so the UI shows fresh state.
    for (const entry of meta.userBrolls) entry.placed = false;

    // رتّب حسب زمن الجملة (يسار→يمين) لتوزيع متّسق على طول الفيديو مع المسافة الدنيا.
    matches.sort((a, b) => ((a?.captionIndex ?? 1e9) - (b?.captionIndex ?? 1e9)));

    for (const m of matches) {
      if (!m) continue;
      const clip = userBrolls.find(c => c.id === m.clipId);
      if (!clip) continue;

      const hasNoCaption = m.captionIndex == null || m.captionIndex === 0;
      const confidence = typeof m.confidence === "number" ? m.confidence : 0;
      const lowConfidence = confidence < CONFIDENCE_THRESHOLD;

      if (hasNoCaption || lowConfidence) {
        skipped.push({
          clipId: clip.id,
          confidence,
          reason: m.reason || (hasNoCaption ? "لا توجد جملة مناسبة" : "الثقة منخفضة"),
        });
        continue;
      }
      if (usedCaptions.has(m.captionIndex)) {
        skipped.push({ clipId: clip.id, confidence, reason: "جملة محجوزة بلقطة أخرى" });
        continue;
      }

      const cap = captions[m.captionIndex];
      if (!cap) {
        skipped.push({ clipId: clip.id, reason: "index الجملة خارج النطاق" });
        continue;
      }
      // منع وضع لقطة في منطقة الهوك (أول HOOK_SEC ثوانٍ) — قاعدة الموقع.
      if ((cap.startTime || 0) < HOOK_SEC) {
        skipped.push({ clipId: clip.id, confidence, reason: "منطقة الهوك — ممنوعة" });
        continue;
      }

      // منع التكدّس: لا نضع لقطة قريبة زمنياً من لقطة مستخدم موضوعة.
      if (placedTimes.some((t) => Math.abs(t - cap.startTime) < MIN_USER_BROLL_GAP)) {
        skipped.push({ clipId: clip.id, confidence, reason: "قريبة زمنياً من لقطة موضوعة" });
        continue;
      }

      // Find the real segment that holds this caption start
      const seg = segments.find(s => cap.startTime >= (s.start || 0) && cap.startTime <= (s.end || 0));
      const segmentIndex = seg ? segments.indexOf(seg) : 0;

      // النوع يتبع النسبة الأساسية: غالبية broll (ملء الشاشة) + ~الثلث split
      // (المتكلم جنب اللقطة)، بدل فرض broll للكل — توزيع متناسق.
      const clipType = (placed.length % 3 === 2) ? "split" : "broll";

      motionCodes.push({
        type: clipType,
        filename: clip.filename,
        segmentIndex,
        customStartTime: cap.startTime,
        customDuration: Math.min(clip.duration, 2.5),
        motionDescription: clip.description || "لقطة مستخدم",
        uploaded: true,
        userBrollId: clip.id,
        aiConfidence: confidence,
        aiReason: m.reason || null,
      });

      usedCaptions.add(m.captionIndex);
      placedTimes.push(cap.startTime);
      placed.push({ clipId: clip.id, captionIndex: m.captionIndex, confidence, time: cap.startTime, type: clipType });

      const entry = meta.userBrolls.find(c => c.id === clip.id);
      if (entry) entry.placed = true;
    }

    // إصلاح السباق: الكتابتان تحت قفل المشروع وبكتابة ذرّية.
    await withProjectLock(projectId, async () => {
      await writeJsonAtomic(motionPath, motionCodes);
      await writeJsonAtomic(metaPath, meta);
    });

    return NextResponse.json({
      success: true,
      analyzed: describedOk.length,
      placed,
      skipped,
      threshold: CONFIDENCE_THRESHOLD,
    });
  } catch (err) {
    console.error("analyze-place-user-brolls error:", err);
    return serverError("project/analyze-place-user-brolls", err);
  }
}
