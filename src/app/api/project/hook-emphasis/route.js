// Marks the "key" words of the hook caption (captions[0]) so the accumulating
// hook (hookStyle 4) renders them yellow + kashida-stretched. The AI runs ONCE
// and the choice is PERSISTED as `emph:true` on the word — preview and render
// both read the stored flag, so it never changes on re-render (the caption-AI
// non-determinism lesson: decide once, store, reuse).
import { PROJECTS_ROOT } from "@/lib/storage";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { claudeChat } from "@/lib/claude";

export async function POST(request) {
  try {
    const { projectId, force } = await request.json();
    const dir = join(PROJECTS_ROOT, projectId);
    const capPath = join(dir, "captions.json");
    const captions = JSON.parse(await readFile(capPath, "utf-8"));
    const hook = captions[0];
    if (!hook || !Array.isArray(hook.words) || !hook.words.length) {
      return NextResponse.json({ error: "لا يوجد كابشن هوك بعد" }, { status: 400 });
    }

    // Already marked and not forced → keep stable, do nothing.
    if (!force && hook.words.some((w) => w.emph)) {
      return NextResponse.json({ ok: true, alreadyMarked: true, indices: hook.words.map((w, i) => (w.emph ? i : -1)).filter((i) => i >= 0) });
    }

    const words = hook.words.map((w) => w.text || w.content);
    const numbered = words.map((w, i) => `${i}:${w}`).join("  ");
    const prompt = `هذي كلمات افتتاحية (هوك) لفيديو قصير، كل كلمة برقمها:
${numbered}

اختر **١ إلى ٣ كلمات مفتاحية** فقط — الكلمات اللي تحمل المعنى/الصدمة وتستاهل تتلوّن وتتكبّر (أرقام، كلمات قوية، النتيجة، الكلمة المحورية). لا تختر حروف جر/عطف/أدوات.

أرجع JSON فقط: {"emph":[أرقام الكلمات]}  مثال: {"emph":[4,7]}`;

    let indices = [];
    try {
      const content = await claudeChat(prompt, { temperature: 0.2, max_tokens: 200 });
      const m = (content || "").match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]);
        indices = (parsed.emph || []).filter((i) => Number.isInteger(i) && i >= 0 && i < words.length).slice(0, 3);
      }
    } catch (e) {
      console.error("[HookEmphasis] AI error:", e.message);
    }

    // Fallback (deterministic) if AI returned nothing: longest non-stopword.
    if (!indices.length) {
      const STOP = new Set(["من", "في", "على", "و", "أو", "ما", "لك", "إنك", "انك", "هو", "هي", "مع", "عن", "إلى", "الى"]);
      let bestI = -1, bestLen = 0;
      words.forEach((w, i) => { const c = w.replace(/[^؀-ۿa-z0-9]/gi, ""); if (!STOP.has(c) && c.length > bestLen) { bestLen = c.length; bestI = i; } });
      if (bestI >= 0) indices = [bestI];
    }

    hook.words.forEach((w, i) => { w.emph = indices.includes(i); });
    await writeFile(capPath, JSON.stringify(captions, null, 2));
    return NextResponse.json({ ok: true, indices });
  } catch (err) {
    console.error("[HookEmphasis] error:", err);
    return serverError("project/hook-emphasis", err);
  }
}
