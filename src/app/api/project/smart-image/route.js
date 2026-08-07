import { NextResponse } from "next/server";
import { claudeChat, claudeVision, lightModel } from "@/lib/claude";

export const dynamic = "force-dynamic";

// بحث صور ذكي للشات: يترجم الطلب العربي لإنجليزي دقيق (Pexels يبحث بالإنجليزي
// فقط)، يجيب مرشّحين، ثم Claude يختار الأنسب بصرياً ويرفض الوجوه/النساء/الأطفال/
// النص الأجنبي (نفس قواعد اختيار البي رول في المشروع). يرجّع أفضل رابط صورة.
async function searchPexelsPhotos(query, limit) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return [];
  try {
    const r = await fetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=${limit}`,
      { headers: { Authorization: key } }
    );
    if (!r.ok) return [];
    const d = await r.json();
    return (d.photos || [])
      .map((p) => ({
        url: p.src?.large2x || p.src?.large || p.src?.original,
        thumbnail: p.src?.medium || p.src?.small,
        title: p.alt || query,
      }))
      .filter((x) => x.url);
  } catch {
    return [];
  }
}

export async function POST(request) {
  try {
    // projectId يبقى في الجسم لبوابة الملكية في middleware (لا يُستعمل هنا).
    const { query } = await request.json();
    if (!query || !String(query).trim()) {
      return NextResponse.json({ error: "query مطلوب" }, { status: 400 });
    }
    const q = String(query).trim();

    // 1) ترجمة ذكية عربي→إنجليزي.
    let english = q;
    if (/[؀-ۿ]/.test(q)) {
      try {
        const t = await claudeChat(
          `Translate this Arabic image request into a concise English stock-photo search query (2-5 concrete words, no quotes, one line):\n"${q}"\nEnglish query:`,
          { temperature: 0.1, max_tokens: 30, model: lightModel() }
        );
        english = (t || "").trim().replace(/^["'\s]+|["'\s]+$/g, "").split("\n")[0] || q;
      } catch {
        english = q;
      }
    }

    // 2) مرشّحون من Pexels (بالإنجليزي، وإلا بالنص الأصلي).
    let cands = await searchPexelsPhotos(english, 8);
    if (!cands.length && english !== q) cands = await searchPexelsPhotos(q, 8);
    if (!cands.length) {
      return NextResponse.json({ error: "ما لقيت صور مطابقة للطلب" }, { status: 200 });
    }

    // 3) اختيار بصري: Claude يرى المرشّحين ويختار الأنسب، مع رفض غير المرغوب.
    let bestIdx = 0;
    if (cands.length > 1) {
      try {
        const vis = await claudeVision({
          prompt:
            `The user wants an image for: "${q}" (English intent: "${english}").\n` +
            `You are shown ${cands.length} candidate photos in order (0-indexed).\n` +
            `Pick the ONE index that best matches the request. Prefer clean, on-topic photos; ` +
            `avoid photos dominated by human faces, women, children, or embedded foreign text when a cleaner option exists.\n` +
            `Reply with ONLY JSON: {"best": <index 0-${cands.length - 1}>}`,
          imageUrls: cands.map((c) => c.thumbnail || c.url),
          max_tokens: 40,
        });
        const m = (vis || "").match(/\{[\s\S]*?\}/);
        if (m) {
          const parsed = JSON.parse(m[0]);
          if (Number.isInteger(parsed.best) && parsed.best >= 0 && parsed.best < cands.length) {
            bestIdx = parsed.best;
          }
        }
      } catch {
        /* fallback: أعلى نتيجة Pexels */
      }
    }

    const best = cands[bestIdx];
    return NextResponse.json({
      imageUrl: best.url,
      thumbnail: best.thumbnail,
      query: english,
      count: cands.length,
    });
  } catch (err) {
    console.error("[smart-image] error:", err);
    return NextResponse.json({ error: "فشل البحث عن الصورة" }, { status: 500 });
  }
}
