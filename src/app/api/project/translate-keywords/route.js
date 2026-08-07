import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { claudeChat, lightModel } from "@/lib/claude";

export const dynamic = "force-dynamic";

// Arabic → English keyword translator used by client-side search inputs
// (icon picker, stock-footage picker, etc). Returns a short space-separated
// keyword string suitable for Iconify / Pexels search.
export async function POST(request) {
  try {
    const { text, max = 4 } = await request.json();
    if (!text || typeof text !== "string") {
      return NextResponse.json({ error: "text مطلوب" }, { status: 400 });
    }
    // Latin already → echo back.
    if (!/[؀-ۿ]/.test(text)) {
      return NextResponse.json({ keywords: text });
    }
    if (!process.env.ANTHROPIC_API_KEY) {
      return NextResponse.json({ keywords: text });
    }
    const prompt = `Translate this Arabic phrase into ${max} concrete English search keywords for an icon / stock-video catalogue.
- Output ONLY the keywords on one line, separated by spaces.
- Use concrete nouns + adjectives. No articles. No quotes.
- If the phrase is a verb, also include the noun form.
Arabic: "${text}"
English keywords:`;
    const out = await claudeChat(prompt, { temperature: 0.1, max_tokens: 40, model: lightModel() });
    const kw = (out || "").trim().split(/\n/)[0].replace(/^["'`]+|["'`]+$/g, "").trim();
    return NextResponse.json({ keywords: kw || text });
  } catch (err) {
    return serverError("project/translate-keywords", err);
  }
}
