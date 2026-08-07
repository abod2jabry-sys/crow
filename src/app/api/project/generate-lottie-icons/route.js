import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile } from "fs/promises";
import { join } from "path";
import { LOTTIE_CATALOG, findLottieBySlug } from "@/lib/lottie-catalog";

export const dynamic = "force-dynamic";

// Ask the AI to pair impactful caption words with icons from our curated Lottie catalog.
// Replaces the old emoji-unicode endpoint — same shape of output so the existing
// `effectsSettings.emojiList` UI keeps working, but items now carry `lottieUrl`.
export async function POST(request) {
  try {
    const { projectId } = await request.json();
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) return NextResponse.json({ error: "API key missing" }, { status: 500 });

    const projectDir = join(PROJECTS_ROOT, projectId);
    let captions = [];
    let videoContext = null;
    try { captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8")); } catch(e) {}
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      videoContext = meta?.videoContext || null;
    } catch {}

    if (captions.length < 2) {
      return NextResponse.json({ error: "لا يوجد كابشن كافي" }, { status: 400 });
    }

    // Limit the prompt payload — top ~30 captions is enough for picking 5-8 icons.
    const captionTexts = captions.slice(1, 31).map((c, i) =>
      `[${i + 1}] "${c.text}" (${(c.startTime || 0).toFixed(1)}s)`
    ).join("\n");

    const catalogLines = LOTTIE_CATALOG.map(it =>
      `- ${it.slug} — ${it.label_ar} (${it.label_en}) — مفاتيح: ${it.keywords.slice(0, 6).join("، ")}`
    ).join("\n");

    const contextBlock = videoContext ? `

## سياق الفيديو (للتصفية):
- الموضوع: **${videoContext.topic}**
- المجال: **${videoContext.domain}**
- المحاور: ${(videoContext.subtopics || []).join("، ")}

اختر أيقونات تخدم هذا الموضوع بشكل عام، حتى لو الكلمة الحرفية مش موجودة بنص الجملة. مثال: فيديو عن صحة الهضم → أيقونات "قلب" و"fire" ممكن لجمل عن "الفائدة" أو "الطاقة".
` : "";

    const prompt = `لديك كتالوج ${LOTTIE_CATALOG.length} أيقونة متحركة وفيديو عربي بعدة جمل. مهمتك: **اختر على الأقل 5 أيقونات** توزع على الجمل بشكل منطقي.

${contextBlock}
النص المفرّغ (index = رقم الجملة):
${captionTexts}

الكتالوج المتاح (${LOTTIE_CATALOG.length} أيقونة):
${catalogLines}

القواعد:
1. **التطابق المعنوي يكفي** — لا يشترط كلمة حرفية. مثال: جملة "الجسم يتحسن" → \`chart-up\` (نمو/تحسن)، جملة "الصحة" → \`heart\`، جملة "وقت" → \`clock\`.
2. **كل slug مرة واحدة فقط**.
3. ضع في "word" كلمة **موجودة فعلاً** في نص الجملة (تعيّن موضع الأيقونة). لو ما لقيت كلمة مناسبة اختر أي كلمة معنوية من الجملة (أكثر من 3 حروف).
4. **لا ترفض كل شي** — اختر أقرب أيقونة من الكتالوج حتى لو مش مثالية. الهدف إثراء الفيديو، مش الكمال.
5. **confidence**:
   - 0.9+ = تطابق واضح (نار → fire، مال → dollar)
   - 0.7-0.89 = تطابق معنوي (طاقة → fire، نمو → chart-up)
   - 0.5-0.69 = تطابق محتمل مقبول (أي ربط منطقي)
   - < 0.5 = ارفضها فقط

6. **أرجع على الأقل 5-8 أيقونات** — موزعة على جمل مختلفة عبر الفيديو. لا تكتفي بأيقونة أو اثنتين.

أرجع JSON array فقط:
[{"word": "الكلمة", "slug": "fire", "captionIndex": 3, "confidence": 0.85, "reason": "سبب قصير"}]

JSON فقط:`;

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

    const raw = JSON.parse(match[0]);
    // Relaxed guardrails — the strict 0.75 threshold was making the whole pipeline
    // return empty on perfectly valid videos. Now: keep everything at ≥0.5 confidence
    // and let the word-anchor fallback patch up missing words instead of rejecting.
    const CONF_THRESHOLD = 0.5;
    const usedSlugs = new Set();
    const emojiList = [];
    const rejected = [];
    const STOPS = new Set(["في", "من", "إلى", "الى", "على", "هو", "هي", "مع", "أو", "و", "ما", "هذا", "هذه", "ذلك", "عن", "بعد", "قبل"]);

    const resolveAnchor = (cap, word) => {
      if (word && cap.text?.includes(word)) return word;
      // Try finding any catalog keyword in the caption first — best semantic match.
      const candidate = (cap.text || "")
        .split(/\s+/)
        .map(w => w.replace(/[،.؟!ّ]/g, ""))
        .find(w => w.length >= 3 && !STOPS.has(w));
      return candidate || null;
    };

    for (const item of raw) {
      const entry = findLottieBySlug(item.slug);
      if (!entry) { rejected.push({ ...item, why: "slug غير موجود" }); continue; }
      if (usedSlugs.has(entry.slug)) { rejected.push({ ...item, why: "slug مكرر" }); continue; }
      const conf = typeof item.confidence === "number" ? item.confidence : 0.6;
      if (conf < CONF_THRESHOLD) { rejected.push({ ...item, why: `ثقة ${conf} < ${CONF_THRESHOLD}` }); continue; }

      const idx = Number.isInteger(item.captionIndex) ? item.captionIndex : 0;
      const cap = captions[idx];
      if (!cap || !cap.text) { rejected.push({ ...item, why: "لا توجد جملة بذلك index" }); continue; }

      const anchorWord = resolveAnchor(cap, item.word);
      if (!anchorWord) { rejected.push({ ...item, why: "ما لقيت كلمة لربط الأيقونة" }); continue; }

      usedSlugs.add(entry.slug);
      emojiList.push({
        word: anchorWord,
        slug: entry.slug,
        lottieUrl: entry.url,
        label_ar: entry.label_ar,
        captionIndex: idx,
        confidence: conf,
        reason: item.reason || null,
      });
    }

    // Safety net: if Claude returned NOTHING usable, build a keyword-based
    // suggestion so the user never sees "لم أجد كلمات مناسبة" on a real video.
    if (emojiList.length === 0 && captions.length > 2) {
      const KEYWORD_INDEX = LOTTIE_CATALOG.flatMap(it => it.keywords.map(k => ({ kw: k, entry: it })));
      for (let i = 1; i < Math.min(captions.length, 20) && emojiList.length < 5; i++) {
        const cap = captions[i];
        if (!cap?.text) continue;
        const hit = KEYWORD_INDEX.find(({ kw, entry }) =>
          !usedSlugs.has(entry.slug) && cap.text.includes(kw)
        );
        if (!hit) continue;
        const anchor = resolveAnchor(cap, hit.kw);
        if (!anchor) continue;
        usedSlugs.add(hit.entry.slug);
        emojiList.push({
          word: anchor,
          slug: hit.entry.slug,
          lottieUrl: hit.entry.url,
          label_ar: hit.entry.label_ar,
          captionIndex: i,
          confidence: 0.7,
          reason: `keyword fallback (${hit.kw})`,
        });
      }
    }

    // Diagnostic logging so we can see why icons got dropped in dev.log.
    if (rejected.length > 0 || emojiList.length === 0) {
      console.log(`[generate-lottie-icons] accepted=${emojiList.length} rejected=${rejected.length}`);
      for (const r of rejected.slice(0, 10)) console.log("  ✗", r.slug, "—", r.why);
    }

    return NextResponse.json({ emojiList, rejected });
  } catch (err) {
    return serverError("project/generate-lottie-icons", err);
  }
}
