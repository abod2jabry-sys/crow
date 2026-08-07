import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { chargeOrDeny, refundQuiet } from "@/lib/charge-server";
import { writeFile, readFile } from "fs/promises";
import { join } from "path";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";
import { createWriteStream, existsSync } from "fs";
import { pipeline } from "stream/promises";
import { exec } from "child_process";

export const dynamic = "force-dynamic";

// المفتاح من البيئة حصراً — لا يُكتب بالكود (اللقطة تكلّف $0.50–2.00، والتسريب = فاتورة مفتوحة).
const KIE_API_KEY = process.env.KIE_API_KEY;
const KIE_GENERATE = "https://api.kie.ai/api/v1/runway/generate";
const KIE_STATUS = "https://api.kie.ai/api/v1/runway/record-detail?taskId=";

// Build cinematic prompt — STRICT no-people policy
function buildBrollPrompt(description, orientation) {
  return `Single continuous shot of ${description}.

CRITICAL RULE: ABSOLUTELY NO PEOPLE in the scene. No women, no men, no girls, no boys, no human figures, no faces, no hands, no body parts, no silhouettes. Show ONLY objects, environments, products, nature, food, or technology.

The camera is positioned at a close-up angle, capturing the main subject (object or environment only).

Subtle natural movement is present, such as slight object shift or ambient light change.

Lighting comes from natural or ambient sources.

Camera motion is slight handheld, very subtle.

Mood: focused, natural atmosphere.

Style: ultra-realistic, natural color grading, documentary feel.

Avoid: people, humans, faces, hands, women, men, children, cuts, multiple angles, dramatic lighting, staged look.`;
}

export async function POST(request) {
  try {
    const { projectId, motionIndex: providedIndex, prompt: customPrompt, description, time, duration } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    // حارس المفتاح — قبل أي خصم كردت، حتى لا يُحاسَب المستخدم على إعداد ناقص عندنا.
    if (!KIE_API_KEY) {
      console.error("[BRoll AI] KIE_API_KEY غير مضبوط في البيئة");
      return NextResponse.json(
        { error: "توليد اللقطات بالذكاء غير متاح حالياً. جرّب لقطة من المكتبة." },
        { status: 503 },
      );
    }
    // ⚠️ الخصم **لا** يكون هنا. هذا المسار له مساران:
    //   (أ) لقطات البايبلاين المعلّقة — المحرّر يطلقها تلقائياً لكل
    //       `needsGeneration` أول ما يُفتح المشروع. هذي **مدفوعة أصلاً** ضمن
    //       سعر الفيديو؛ الخصم هنا كان يعني ١٢٠ كردت لكل لقطة لمجرد فتح
    //       المشروع (أكثر من باقة كاملة بضغطة واحدة).
    //   (ب) طلب جديد صريح من الشات (يمرّر description) — هذا اللي يُخصم.
    // فالخصم موضعه داخل الفرع (ب) وحده — انظر تحت.

    const projectDir = join(PROJECTS_ROOT, projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    let motionCodes = [];
    try {
      motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    } catch (e) {
      motionCodes = [];
    }

    let motionIndex = providedIndex;
    let motion = motionCodes[motionIndex];

    // CASE 1: AI is creating a NEW broll (description + time provided)
    // Create a placeholder motion code first, then generate
    if (!motion && description) {
      // الفرع (ب): لقطة AI جديدة بطلب المستخدم = أغلى عملية بالنظام → تُخصم.
      const denied = chargeOrDeny(request, "brollAI", String(projectId));
      if (denied) return denied;

      // Find correct segmentIndex for the given time
      let segmentIndex = 0;
      try {
        const finalData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
        const segs = finalData.segments || [];
        const t = parseFloat(time || 0);
        const matchIdx = segs.findIndex(s => s.start <= t && s.end >= t);
        if (matchIdx >= 0) {
          segmentIndex = matchIdx;
        } else {
          let bestDist = Infinity;
          segs.forEach((s, i) => {
            const dist = Math.min(Math.abs(s.start - t), Math.abs(s.end - t));
            if (dist < bestDist) { bestDist = dist; segmentIndex = i; }
          });
        }
      } catch (e) {}

      const newMotion = {
        type: "broll",
        segmentIndex,
        motionDescription: description,
        brollKeywords: "",
        filename: null,
        customStartTime: parseFloat(time || 0),
        customDuration: parseFloat(duration || 5),
        aiGenerated: true,
        pending: true, // marker that broll generation is in progress
      };
      // إصلاح السباق: الإضافة تحت قفل المشروع على نسخة طازجة + كتابة ذرّية.
      await withProjectLock(projectId, async () => {
        let fresh = motionCodes;
        try { fresh = JSON.parse(await readFile(motionPath, "utf-8")); } catch {}
        fresh.push(newMotion);
        motionCodes = fresh;
        motionIndex = fresh.length - 1;
        await writeJsonAtomic(motionPath, fresh);
      });
      motion = newMotion;
    }

    if (!motion) return NextResponse.json({ error: "motion not found and no description provided" }, { status: 404 });

    // Get video orientation — use Runway-native resolutions
    let ratio = "9:16"; // portrait default
    let videoWidth = 1080;
    let videoHeight = 1920;
    let orientation = "portrait";
    try {
      const info = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8"));
      videoWidth = info.width || 1080;
      videoHeight = info.height || 1920;
      if (info.width > info.height) { ratio = "16:9"; orientation = "landscape"; }
    } catch(e) {}

    // Build prompt — use AI to generate a proper cinematic prompt
    let brollPrompt = customPrompt;
    if (!brollPrompt) {
      const apiKey = process.env.OPENROUTER_API_KEY;
      if (apiKey) {
        try {
          const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: process.env.CLAUDE_MODEL || "anthropic/claude-sonnet-4",
              messages: [{ role: "user", content: `اكتب prompt باللغة الإنجليزية لتوليد فيديو بي رول 5 ثواني. الفيديو يغطي هذا الكلام: "${motion.motionDescription}"

القواعد الصارمة:
- ABSOLUTELY NO PEOPLE — no women, no men, no girls, no boys, no human figures, no faces, no hands, no body parts, no silhouettes
- Show ONLY: objects, products, environments, nature, food, technology, abstract visuals
- Single continuous shot, no cuts
- Ultra-realistic, documentary feel
- Describe: location/subject (NON-HUMAN), camera angle, lighting, subtle movement, mood
- Must end with: "Avoid: people, humans, faces, hands, women, men, children, cuts, multiple angles, dramatic lighting"

أرجع الـ prompt بالإنجليزية فقط بدون أي شرح.` }],
              temperature: 0.3,
            }),
          });
          const data = await res.json();
          brollPrompt = data.choices?.[0]?.message?.content || buildBrollPrompt(motion.motionDescription, orientation);
        } catch(e) {
          brollPrompt = buildBrollPrompt(motion.motionDescription, orientation);
        }
      } else {
        brollPrompt = buildBrollPrompt(motion.motionDescription, orientation);
      }
    }

    // Ensure no-people restriction is always present
    if (!brollPrompt.toLowerCase().includes("no people") && !brollPrompt.toLowerCase().includes("no human")) {
      brollPrompt += "\n\nCRITICAL: Absolutely no people, no women, no human figures anywhere in the scene. Only objects and environments.";
    }

    console.log("[BRoll AI] Generating with Kie.ai, prompt:", brollPrompt.substring(0, 150));

    // Call Kie.ai Runway API
    const genRes = await fetch(KIE_GENERATE, {
      method: "POST",
      headers: { Authorization: `Bearer ${KIE_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: brollPrompt,
        duration: 5,
        ratio: ratio,
        quality: "1080p",
        watermark: "",
      }),
    });
    const genData = await genRes.json();
    if (!genData.data?.taskId) {
      return NextResponse.json({ error: "Kie.ai failed: " + JSON.stringify(genData), taskId: null }, { status: 500 });
    }

    const taskId = genData.data.taskId;
    console.log("[BRoll AI] Task ID:", taskId);

    // Poll for completion (max 5 minutes)
    let videoUrl = null;
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 5000));
      const statusRes = await fetch(KIE_STATUS + taskId, {
        headers: { Authorization: `Bearer ${KIE_API_KEY}` },
      });
      const statusData = await statusRes.json();
      const state = statusData.data?.state || statusData.data?.status;
      console.log("[BRoll AI] Status:", state);

      const foundUrl = statusData.data?.videoInfo?.videoUrl || statusData.data?.result?.output?.[0];
      if ((state === "success" || state === "SUCCESS") && foundUrl) {
        videoUrl = foundUrl;
        break;
      }
      if (state === "failed" || state === "FAILED") {
        return NextResponse.json({ error: "Video generation failed" }, { status: 500 });
      }
    }

    if (!videoUrl) {
      return NextResponse.json({ error: "Timeout — video generation took too long" }, { status: 504 });
    }

    // Download the video
    const rawFilename = `ai_broll_raw_${motionIndex}_${Date.now()}.mp4`;
    const filename = `ai_broll_${motionIndex}_${Date.now()}.mp4`;
    const rawPath = join(projectDir, rawFilename);
    const finalPath = join(projectDir, filename);
    const dlRes = await fetch(videoUrl);
    await pipeline(dlRes.body, createWriteStream(rawPath));

    // Resize to match original video dimensions — avoid aspect ratio mismatch
    console.log(`[BRoll AI] Resizing to ${videoWidth}x${videoHeight}...`);
    const resizeCmd = `ffmpeg -y -i "${rawPath}" -vf "scale=${videoWidth}:${videoHeight}:force_original_aspect_ratio=decrease,pad=${videoWidth}:${videoHeight}:(ow-iw)/2:(oh-ih)/2:black" -c:v libx264 -preset fast -crf 23 -c:a aac "${finalPath}"`;
    await new Promise((resolve, reject) => {
      exec(resizeCmd, { maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          console.error("[BRoll AI] Resize failed, using raw:", stderr?.substring(0, 200));
          // Fallback: just rename raw to final
          require('fs').renameSync(rawPath, finalPath);
        }
        resolve();
      });
    });
    // Cleanup raw file
    try { require('fs').unlinkSync(rawPath); } catch(e) {}

    // إصلاح السباق: التوليد أعلاه يستغرق دقائق (polling) وقد كُتب
    // motion_codes مرات كثيرة خلالها — الكتابة بالنسخة القديمة كانت تمسح
    // كل ما صار أثناء الانتظار. نعيد القراءة داخل القفل ونعدّل الطازجة فقط.
    await withProjectLock(projectId, async () => {
      let fresh = motionCodes;
      try { fresh = JSON.parse(await readFile(motionPath, "utf-8")); } catch {}
      if (motionIndex < fresh.length) {
        fresh[motionIndex] = {
          ...fresh[motionIndex],
          type: "broll",
          filename: filename,
          thumbnail: null,
          brollKeywords: "",
          motionDescription: fresh[motionIndex]?.motionDescription || motion.motionDescription || "AI generated B-Roll",
          aiGenerated: true,
          pending: false,
        };
      }
      await writeJsonAtomic(motionPath, fresh);
    });

    return NextResponse.json({ success: true, filename, videoUrl });
  } catch (err) {
    // العملية فشلت قبل ما تسلّم شيئاً — نرجّع الكردت (ما نحاسب على فشل عندنا).
    refundQuiet(request, "brollAI", typeof projectId !== "undefined" ? String(projectId) : null);
    console.error("[BRoll AI] Error:", err);
    return serverError("project/generate-broll", err);
  }
}
