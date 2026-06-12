import { NextResponse } from "next/server";
import { readFile, writeFile, mkdir, unlink } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { exec as execCb } from "child_process";
import { promisify } from "util";
import ffmpegStatic from "ffmpeg-static";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";

const exec = promisify(execCb);
const runCmd = (cmd) => exec(cmd, { maxBuffer: 50 * 1024 * 1024 });

export const dynamic = "force-dynamic";
export const maxDuration = 120; // vision calls can take a bit

// Analyzes every user-uploaded B-roll (vision AI reads 3 frames from each),
// then asks a second AI to map clips → caption segments. The mapping is written
// into motion_codes.json so the Remotion pipeline picks the clips up automatically.

const VISION_MODEL = "openai/gpt-4o-mini";   // cheap + supports vision via OpenRouter
const MATCH_MODEL = "anthropic/claude-sonnet-4-6";

// ffmpeg/ffprobe binaries from ffmpeg-static
const FFMPEG = ffmpegStatic || "ffmpeg";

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

async function describeClipWithVision(frames, apiKey) {
  if (frames.length === 0) return null;
  const content = [
    { type: "text", text:
      "You're labeling a short video clip for auto-placement in an Arabic explainer video. " +
      "Look at these 3 frames (start / middle / end). In 8-14 English words describe:\n" +
      "- The subject or object (what is shown)\n" +
      "- The action (what's happening, if any)\n" +
      "- The setting (indoor/outdoor, lighting, mood)\n" +
      "Reply with ONLY the description — no preamble, no bullets, no quotes."
    },
    ...frames.map(url => ({ type: "image_url", image_url: { url } })),
  ];
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: VISION_MODEL,
        messages: [{ role: "user", content }],
        temperature: 0.2,
        max_tokens: 80,
      }),
    });
    const data = await res.json();
    return (data.choices?.[0]?.message?.content || "").trim();
  } catch (e) {
    console.error("[analyze] vision failed:", e.message);
    return null;
  }
}

async function matchClipsToSegments(clipsDescribed, captions, apiKey) {
  // Ask the AI to MATCH each user clip to the best caption/segment OR skip it.
  // The user ask: "if the clip isn't suitable, don't add it". We make that rule explicit
  // and require the AI to attach a 0-1 confidence score. We only place if confidence ≥ 0.7.
  const captionsText = captions.slice(0, 60).map((c, i) =>
    `[${i}] t=${(c.startTime || 0).toFixed(1)}s — "${c.text || ""}"`
  ).join("\n");
  const clipsText = clipsDescribed.map((c, i) =>
    `CLIP_${i} (id=${c.id}, dur=${c.duration.toFixed(1)}s): ${c.description}`
  ).join("\n");

  const prompt = `أنت محرر فيديو صارم جداً. ممنوع الحشو. اللقطة بلا مبرر معنوي قوي = ضرر بصري.

النص الكامل للفيديو:
${captionsText}

اللقطات المرفوعة (مع وصف بصري من AI للرؤية):
${clipsText}

مهمتك:
لكل لقطة، قرّر إذا كانت **تعبّر بصرياً وبشكل مباشر عن معنى جملة محددة**.

قواعد القبول (يجب توفرها كلها للقبول):
1. اللقطة تصوّر الشيء/الفعل/البيئة المذكورة في الجملة بالضبط أو معنى مشابه جداً.
2. الارتباط المعنوي واضح لأي مشاهد — مش يحتاج شرح أو تأويل.
3. الجملة فيها سياق بصري (ذكر شيء ملموس، مكان، فعل، حالة). الجمل المجردة (نصائح، أرقام، مفاهيم) → ارفض.
4. confidence ≥ 0.85.

أمثلة رفض (confidence = null):
- لقطة "مكتب + كمبيوتر" مقابل جملة عن "الجهاز العصبي" → رفض (0.3)
- لقطة "مسطح بحري" مقابل جملة عن "التركيز الذهني" → رفض (0.4)
- لقطة "طعام" مقابل جملة عن "الوقت" → رفض (0.3)

أمثلة قبول:
- لقطة "جري في الحديقة" مقابل جملة عن "الرياضة اليومية" → قبول (0.9)
- لقطة "فنجان قهوة" مقابل جملة "قهوة الصباح تنبهك" → قبول (0.95)
- لقطة "جبال في الغروب" مقابل جملة عن "رحلة التأمل في الطبيعة" → قبول (0.88)

قواعد إضافية:
- لا تختار نفس الجملة مرتين.
- لا تختار جملة الهوك (index=0).
- أفضل إرجاع null لكل اللقطات من وضع واحدة في مكان خاطئ.

أرجع JSON array فقط:
[
  {"clipId": "user_xxx", "captionIndex": 5, "confidence": 0.92, "reason": "لقطة جبال تطابق كلام عن الطبيعة"},
  {"clipId": "user_yyy", "captionIndex": null, "confidence": 0.3, "reason": "لا تطابق معنوي"}
]

JSON فقط:`;

  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MATCH_MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
      }),
    });
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || "[]";
    const match = content.match(/\[[\s\S]*\]/);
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
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return NextResponse.json({ error: "OPENROUTER_API_KEY missing" }, { status: 500 });

    const projectDir = join(process.cwd(), "projects", projectId);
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
      const description = await describeClipWithVision(frames, apiKey);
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
    const matches = await matchClipsToSegments(describedOk, captions, apiKey);

    // === Step 3: write placements into motion_codes.json ===
    const motionPath = join(projectDir, "motion_codes.json");
    let motionCodes = [];
    if (existsSync(motionPath)) {
      motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    }

    const usedCaptions = new Set();
    const placed = [];
    const skipped = [];
    // User ask: matching wasn't accurate enough at 0.8 — tightening to 0.85.
    const CONFIDENCE_THRESHOLD = 0.85;

    // First, pre-strip any stale placements from previous runs — we always re-decide.
    motionCodes = motionCodes.filter(mc =>
      !mc.userBrollId || !userBrolls.some(c => c.id === mc.userBrollId)
    );
    // And reset `placed` flags in meta so the UI shows fresh state.
    for (const entry of meta.userBrolls) entry.placed = false;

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

      // Find the real segment that holds this caption start
      const seg = segments.find(s => cap.startTime >= (s.start || 0) && cap.startTime <= (s.end || 0));
      const segmentIndex = seg ? segments.indexOf(seg) : 0;

      motionCodes.push({
        type: "broll",            // always full-screen b-roll — NOT "split" (user bug report)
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
      placed.push({ clipId: clip.id, captionIndex: m.captionIndex, confidence, time: cap.startTime });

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
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
