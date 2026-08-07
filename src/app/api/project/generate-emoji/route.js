import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return NextResponse.json({ error: "API key missing" }, { status: 500 });

    const projectDir = join(PROJECTS_ROOT, projectId);

    // Load captions
    let captions = [];
    try { captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8")); } catch(e) {}

    if (captions.length < 2) {
      return NextResponse.json({ error: "لا يوجد كابشن كافي" }, { status: 400 });
    }

    // Build text from captions (skip first = hook)
    const captionTexts = captions.slice(1).map((c, i) => `[${i}] "${c.text}" (${c.startTime.toFixed(1)}s)`).join("\n");

    const prompt = `حلل هذا النص المفرّغ من فيديو واختر 5-8 كلمات مهمة/عاطفية مع إيموجي مناسب لكل واحدة.

النصوص:
${captionTexts}

القواعد:
- اختر الكلمات اللي تثير مشاعر (مفاجأة، خوف، فرح، تحذير، إنجاز)
- الإيموجي لازم يتناسب مع المعنى
- أرجع JSON array فقط بهذا الشكل:
[{"word": "الكلمة", "emoji": "🔥", "captionIndex": 0}]

أمثلة:
- "خطير" → ⚠️  |  "مليون" → 🤯  |  "نجاح" → 🏆  |  "حب" → ❤️  |  "خسارة" → 😱
- "صحة" → 💪  |  "فلوس" → 💰  |  "سر" → 🤫  |  "جديد" → ✨  |  "أفضل" → 👑

أرجع JSON array فقط:`;

    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.CLAUDE_MODEL || "anthropic/claude-sonnet-4-6",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
      }),
    });

    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || "[]";
    const match = content.match(/\[[\s\S]*\]/);
    if (!match) return NextResponse.json({ emojiList: [] });

    const emojiList = JSON.parse(match[0]).map(item => ({
      word: item.word,
      emoji: item.emoji,
      captionIndex: item.captionIndex || 0,
    }));

    return NextResponse.json({ emojiList });
  } catch (err) {
    return serverError("project/generate-emoji", err);
  }
}
