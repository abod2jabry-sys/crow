import { PROJECTS_ROOT } from "@/lib/storage";
import { readFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) {
      return new Response(JSON.stringify({ error: "projectId مطلوب" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return new Response(JSON.stringify({ error: "مفتاح API مفقود" }), { status: 500, headers: { "Content-Type": "application/json" } });

    const projectDir = join(PROJECTS_ROOT, projectId);

    // Gather project data
    let speechBlocks = [];
    try { speechBlocks = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8")); } catch {}

    let decisions = [];
    try { decisions = JSON.parse(await readFile(join(projectDir, "segments_decision.json"), "utf-8")); } catch {}

    let motionCodes = [];
    try { motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8")); } catch {}

    let finalSegments = {};
    try { finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8")); } catch {}

    let aiPass1 = {};
    try { aiPass1 = JSON.parse(await readFile(join(projectDir, "ai_pass1.json"), "utf-8")); } catch {}

    const hasFinalOutput = existsSync(join(projectDir, "final_output.mp4"));

    // Build context for AI
    const fullTranscript = speechBlocks.map((b, i) => `[${i}] [${b.start.toFixed(1)}s-${b.end.toFixed(1)}s] "${b.text}"`).join("\n");

    const removedBlocks = decisions.filter(d => d.status === "remove").map(d =>
      `[${d.start.toFixed(1)}s-${d.end.toFixed(1)}s] "${d.text}" — سبب: ${d.reason || "غير محدد"}`
    ).join("\n");

    const keptBlocks = decisions.filter(d => d.status === "keep").map(d =>
      `[${d.start.toFixed(1)}s-${d.end.toFixed(1)}s] "${d.text}"`
    ).join("\n");

    const motionInfo = motionCodes.map((m, i) => {
      const hasBroll = m.type === "broll" && m.filename;
      const kw = m.brollKeywords ? ` kw="${String(m.brollKeywords).substring(0, 40)}"` : "";
      return `[${i}] type=${m.type} ${hasBroll ? "✅ ملف موجود" : m.type === "broll" ? "❌ بدون ملف" : ""} seg=${m.segmentIndex}${kw} desc="${(m.motionDescription || "").substring(0, 50)}"`;
    }).join("\n");

    // بند ٦: نمط المشروع يفرّع محاور المراجعة — split/broll-only بلا موشن.
    let projectMode = "ai";
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      projectMode = meta.mode || "ai";
    } catch {}
    const isOverlayMode = projectMode === "split-broll" || projectMode === "broll-only";

    const focusBlock = projectMode === "split-motion"
      ? `## نمط المشروع: سبلت موشن — المتكلم بالنصف السفلي وفوقه موشن متواصل يتولّد تلقائياً. 🚫 ممنوع اقتراح موشن جرافيكس أو لقطات بيرول/سبلت نهائياً (الطبقة العلوية مُدارة تلقائياً).

## ركّز على:

1. **جودة القص فقط**: تكرارات أو سكتات أو ثرثرة متبقية → سطر واحد لكل ملاحظة مع وقتها.
2. **الكابشن**: كلمة مفرّغة غلط أو توقيت منحرف → ملاحظة قصيرة.`
      : isOverlayMode
      ? `## نمط المشروع: ${projectMode} — كل الفيديو مغطّى بلقطات ${projectMode === "broll-only" ? "بيرول" : "سبلت"}. 🚫 ممنوع اقتراح موشن جرافيكس نهائياً.

## ركّز على:

1. **مراجعة كل لقطة مقابل جملتها**: قارن كلمات كل لقطة (kw) بنص جملتها — اللقطة الضعيفة/غير المرتبطة → سطر واحد + زر: {{زر: بدّل اللقطة عند الثانية [الوقت] بكلمات "[كلمات إنجليزية ملموسة أذكى]"}}

2. **تغطية ناقصة**: شيء مذكور بالفيديو (منتج/رقم/مقارنة) بلا لقطة تعبّر عنه → زر إضافة: {{زر: ضيف لقطة عند جملة ([نص الجملة]) بكلمات "..."}}
${projectMode === "split-broll" ? `\n3. **هوك**: لو الفيديو بلا هوك وافتتاحيته تستاهل → {{زر: أضف هوك للفيديو}}` : ""}`
      : `## ركّز على:

1. **منتجات/أسماء مذكورة**: أي منتج، تطبيق، شركة، أو اسم شخص ذُكر بالنص → اكتب "📸 نحتاج صورة لـ [الاسم] عند [الوقت]ث — اسحبها للشات أو اضغط ➕ جنب مربع الكتابة"

2. **مراجعة البي رول**: لكل بي رول موجود، هل فعلاً يوصل الفكرة؟ مثلاً لو المتحدث يتكلم عن "الأكل الصحي" والبي رول لقطة عشوائية — نبّه. بس إذا البي رول مناسب لا تعلق عليه.

3. **لحظات تحتاج لقطات**: أجزاء بالفيديو فيها شرح بصري (أرقام، مقارنات، خطوات) وما عندها بي رول.`;

    const prompt = `أنت مونتير محترف. حلل المشروع وأعطني ملاحظات عملية مختصرة.

## النص:
${fullTranscript}

## محذوف:
${removedBlocks || "لا يوجد"}

## البي رول والموشن:
${motionInfo || "لا يوجد"}

## حالة:
- سيجمنتات: ${finalSegments.segments?.length || 0} | مدة: ${finalSegments.totalDuration?.toFixed(1) || "?"}ث
- فيديو نهائي: ${hasFinalOutput ? "✅" : "❌"}

${focusBlock}

## قواعد:
- MAX 4 سطور — كل سطر نقطة وحدة
- إيموجي واحد بداية كل سطر
- لا تذكر أشياء تمام — بس المشاكل
- إذا كل شي تمام: "✅ المشروع جاهز" بسطر واحد
- في النهاية أضف 1-2 زر: {{زر: نص الأمر}}`;

    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.CLAUDE_MODEL || "anthropic/claude-sonnet-4-6",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        max_tokens: 400,
      }),
    });

    const data = await res.json();
    // No fallback string — if the LLM returns nothing, return empty so the
    // caller can decide whether to show anything. The previous fallback
    // "ما قدرت أحلل المشروع" leaked into the chat on every project open
    // when OPENROUTER_API_KEY was missing/invalid, which the user
    // explicitly reported as wrong UX.
    const review = data.choices?.[0]?.message?.content || "";

    return new Response(JSON.stringify({ review }), { headers: { "Content-Type": "application/json" } });
  } catch (err) {
    console.error("[ai-review] Error:", err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}
