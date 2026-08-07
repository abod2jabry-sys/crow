import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

// Detect if text is Arabic
function isArabic(text) {
  return /[\u0600-\u06FF]/.test(text);
}

// Simple Arabic → English translation map (common video search terms)
const QUICK_TRANSLATE = {
  "قهوة": "coffee", "طبيعة": "nature", "مدينة": "city", "شاطئ": "beach", "غروب": "sunset",
  "شروق": "sunrise", "ماء": "water", "طعام": "food", "رياضة": "sports", "تقنية": "technology",
  "كمبيوتر": "computer", "هاتف": "phone", "مكتب": "office", "عمل": "business", "صحة": "health",
  "طبخ": "cooking", "سيارة": "car", "سفر": "travel", "جبال": "mountains", "بحر": "ocean",
  "سماء": "sky", "نجوم": "stars", "ليل": "night", "صباح": "morning", "مطر": "rain",
  "ثلج": "snow", "ورد": "flowers", "شجر": "trees", "حديقة": "garden", "كتاب": "book",
  "قراءة": "reading", "كتابة": "writing", "موسيقى": "music", "رقص": "dance",
  "ألياف": "fiber supplement", "خضار": "vegetables", "فواكه": "fruits", "منتج": "product",
};

// Arabic stop/noise words that add nothing to a visual search
const NOISE_WORDS = new Set([
  "في", "من", "إلى", "الى", "على", "عن", "مع", "ثم", "هو", "هي", "هم", "هذا", "هذه",
  "ذلك", "التي", "الذي", "و", "أو", "كما", "كي", "لكي", "لأن", "لأن", "قد", "كان",
  "يكون", "تكون", "ليس", "غير", "شيء", "بعض", "كل", "أي", "ما",
]);

// Ask the model for **concrete visual** search keywords — not an abstract translation.
// The user complaint was that Pexels results were too generic; this prompt forces the
// model to describe what the camera SEES, not what the sentence means.
async function translateToEnglish(text) {
  // Try fast dict path first (only if every word is known — otherwise the AI gets the full phrase)
  const words = text.split(/\s+/).filter(w => !NOISE_WORDS.has(w));
  const cleaned = words.join(" ");
  if (words.length > 0) {
    const mapped = words.map(w => QUICK_TRANSLATE[w] || null);
    if (mapped.every(t => t !== null)) return mapped.join(" ");
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return cleaned || text;
  try {
    const prompt = [
      "You convert an Arabic phrase into concrete English search keywords for Pexels stock video.",
      "Rules:",
      "- Output 2-4 words max, space-separated — no punctuation, no quotes.",
      "- Describe what the CAMERA SEES (objects, actions, environment) — not abstract meanings.",
      "- Prefer concrete nouns + a modifier (e.g. 'honey jar close up', 'mountain hiking sunrise').",
      "- If multiple meanings are possible, pick the most visually searchable one.",
      "- Do NOT include people, faces, girl, woman, female, child, kid, baby, lady.",
      `Phrase: "${text}"`,
      "Keywords:",
    ].join("\n");
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [{ role: "user", content: prompt }],
        temperature: 0, max_tokens: 40,
      }),
    });
    const data = await res.json();
    let out = (data.choices?.[0]?.message?.content || text).trim();
    out = out.replace(/^["']|["']$/g, "").replace(/[.,;:!?]+$/g, "").trim();
    return out || cleaned || text;
  } catch (e) { return cleaned || text; }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const url = new URL(request.url);
    url.searchParams.set("q", body.query || body.q || "");
    if (body.orientation) url.searchParams.set("orientation", body.orientation);
    if (body.page) url.searchParams.set("page", String(body.page));
    return GET(new Request(url.toString(), { headers: request.headers }));
  } catch (e) {
    return serverError("project/search-stock", e);
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  let query = searchParams.get("q");
  const page = searchParams.get("page") || "1";
  const orientation = searchParams.get("orientation") || "portrait";

  if (!query) {
    return NextResponse.json({ error: "q parameter required" }, { status: 400 });
  }

  // Auto-translate Arabic to English for Pexels
  if (isArabic(query)) {
    query = await translateToEnglish(query);
  }

  // Filter out girls/women as requested
  query += " -girl -woman -female";
  console.log("[Stock] Final query:", query);

  const pexelsKey = process.env.PEXELS_API_KEY;
  if (!pexelsKey) {
    return NextResponse.json({ error: "Pexels API key not configured" }, { status: 500 });
  }

  try {
    // Drop `size=medium` — it filters out many high-quality shorter HD clips.
    // Let Pexels return its relevance-sorted results and we'll pick HD ourselves.
    const res = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=12&page=${page}&orientation=${orientation}`,
      { headers: { Authorization: pexelsKey } }
    );
    const data = await res.json();

    // Prefer portrait ≥ 1080p, then ≥ 720p, then anything.
    const pickFile = (v) => {
      const files = v.video_files || [];
      const portraitHi = files.find(f => f.height >= 1080 && (f.width || 0) <= (f.height || 0));
      const portraitMid = files.find(f => f.height >= 720 && (f.width || 0) <= (f.height || 0));
      const anyHi = files.find(f => f.height >= 1080);
      const anyMid = files.find(f => f.height >= 720);
      return portraitHi || portraitMid || anyHi || anyMid || files[0];
    };

    const results = (data.videos || []).map(v => {
      const file = pickFile(v);
      return {
        id: v.id,
        url: file?.link || "",
        thumbnail: v.image || "",
        duration: v.duration,
        width: file?.width || v.width,
        height: file?.height || v.height,
        photographer: v.user?.name || "",
      };
    }).filter(r => r.url);

    return NextResponse.json({
      results,
      total: data.total_results || 0,
      page: parseInt(page),
      hasMore: (data.total_results || 0) > parseInt(page) * 12,
    });
  } catch (err) {
    return serverError("project/search-stock", err);
  }
}
