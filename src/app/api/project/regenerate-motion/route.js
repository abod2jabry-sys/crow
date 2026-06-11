import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { selectMotionForText } from "@/lib/motion-selector";

export const dynamic = "force-dynamic";

// Regenerate a single motion. User ask: AI owns pattern-type selection — no user override.
// The body's `newDescription` is the only input the user controls; the selector picks
// the right SKILL pattern + props automatically. Any `newMotionType` in the body is ignored.
export async function POST(request) {
  try {
    const { projectId, motionIndex, newDescription } = await request.json();
    if (!projectId || motionIndex === undefined) {
      return NextResponse.json({ error: "projectId و motionIndex مطلوبين" }, { status: 400 });
    }

    const projectDir = join(process.cwd(), "projects", projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    if (!existsSync(motionPath)) {
      return NextResponse.json({ error: "ملف الموشن غير موجود" }, { status: 404 });
    }

    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    if (motionIndex < 0 || motionIndex >= motionCodes.length) {
      return NextResponse.json({ error: "index خارج النطاق" }, { status: 400 });
    }

    const motion = motionCodes[motionIndex];
    if (motion.type !== "motion") {
      return NextResponse.json({ error: "هذا العنصر ليس موشن" }, { status: 400 });
    }

    // Update the user-facing description
    if (newDescription) motion.motionDescription = newDescription;

    // 1) Fast heuristic selector — turns the Arabic description into a SKILL pattern
    const textForAnalysis = newDescription || motion.motionDescription || "";
    const selected = selectMotionForText(textForAnalysis, {
      bgSeed: motion.props?.bgSeed ?? motion.segmentIndex ?? 0,
    });

    // User rule: discount/offer text gets NO motion — the DiscountBanner layer in
    // Remotion renders a big banner in the caption's place instead. Delete this
    // motion_codes entry outright.
    if (selected?.skipMotion || selected?.pattern === null) {
      motionCodes.splice(motionIndex, 1);
      await writeFile(motionPath, JSON.stringify(motionCodes, null, 2));
      return NextResponse.json({
        success: true,
        deleted: true,
        reason: selected.reason || "لا يحتاج موشن — DiscountBanner سيتكفل بعرضه",
      });
    }

    // 2) Start from the heuristic's props — they're always valid and renderable.
    let newProps = { ...selected.props, motionType: selected.pattern };
    let aiEnrichment = null;

    // 3) Optional AI enrichment — polish the labels/values, but NEVER change the pattern.
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (apiKey && textForAnalysis) {
      const prompt = `أنت مصمم موشن جرافكس عربي. السكل قد اختار نمطاً محدداً — لا تغيّره. فقط حسّن قيم الـ props.

النمط المختار: ${selected.pattern}
الفكرة من المستخدم: ${textForAnalysis}
الـ props الحالية: ${JSON.stringify(newProps)}

مهمتك: أرجع JSON مسطح فيه نفس الحقول، بقيم أفضل تعبيراً عن الفكرة بالعربية (نص قصير 2-4 كلمات لكل حقل نصي). لا تضف حقولاً جديدة ولا تغيّر motionType. أرجع JSON فقط بدون شرح.`;

      try {
        const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: process.env.CLAUDE_MODEL || "anthropic/claude-sonnet-4",
            messages: [{ role: "user", content: prompt }],
            temperature: 0.2,
            max_tokens: 400,
          }),
        });
        const data = await res.json();
        const content = data.choices?.[0]?.message?.content || "{}";
        const match = content.match(/\{[\s\S]*\}/);
        if (match) {
          const enriched = JSON.parse(match[0]);
          // Protect the pattern choice — never let the AI swap motionType
          aiEnrichment = enriched;
          newProps = { ...newProps, ...enriched, motionType: selected.pattern };
        }
      } catch (e) {
        console.error("Motion enrichment AI error (non-fatal):", e.message);
      }
    }

    motion.props = newProps;

    // Clear the AI-designed HTML so the live preview regenerates it with
    // the new props/description on next render. The editor's auto-trigger
    // in HyperframesMotionOverlay will fire /generate-motion-html again.
    delete motion.htmlPath;
    delete motion.htmlGeneratedAt;

    await writeFile(motionPath, JSON.stringify(motionCodes, null, 2));
    return NextResponse.json({
      success: true,
      motion: motionCodes[motionIndex],
      aiPattern: selected.pattern,
      aiReason: selected.reason,
      enriched: !!aiEnrichment,
    });
  } catch (err) {
    console.error("Regenerate motion error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
