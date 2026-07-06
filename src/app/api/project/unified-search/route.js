// Unified visual search: one endpoint that returns the merged best of
// Pexels Videos + Pexels Photos + Wikipedia + Wikimedia Commons in a
// single ranked grid. Used by the new sidebar panel that replaces the
// two separate (videos / images) buttons.
//
// Features the user asked for:
//   - "بدي بمكان واحد يستعرض اللقطات المقترح من بكسل ومن المتصفح" —
//     one panel mixes both sources.
//   - "اذا ماعجبتني النتايج تتغير ويكون ذكي بالبحث" — `page` parameter +
//     AI-rephrased variants for repeat clicks of "more results", and a
//     Set of already-seen URLs the caller can pass in to exclude.

import { NextResponse } from "next/server";
import { claudeChat } from "@/lib/claude";
import { internalHeaders } from "@/lib/internal-key";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function pickPexelsFile(v) {
  const files = v.video_files || [];
  const portraitHi = files.find(f => f.height >= 1080 && (f.width || 0) <= (f.height || 0));
  const portraitMid = files.find(f => f.height >= 720 && (f.width || 0) <= (f.height || 0));
  return portraitHi || portraitMid || files.find(f => f.height >= 720) || files[0];
}

const isArabic = (s) => /[؀-ۿ]/.test(s || "");

// Translate an Arabic search phrase to a tight English keyword string so
// the Pexels / Wikipedia APIs can match it. Pexels has zero understanding
// of Arabic so a raw Arabic query returns nothing (user complaint:
// "كتبت مونتاج … ماعطاني اي لقطة معبره").
async function arabicToEnglishKeywords(q) {
  if (!isArabic(q) || !process.env.ANTHROPIC_API_KEY) return q;
  try {
    const text = await claudeChat(
      `Translate this Arabic phrase into 2-4 concrete English search keywords for stock video / image search.\n` +
      `- Output ONLY the keywords on ONE line, separated by spaces. No quotes, no explanation.\n` +
      `- Pick concrete visual nouns (objects, places, scenes), avoid abstract verbs.\n` +
      `- If the phrase is a tool/concept (e.g. "مونتاج" → video editing timeline, "تسويق" → marketing campaign), expand it.\n` +
      `Arabic: "${q}"\nEnglish keywords:`,
      { temperature: 0.1, max_tokens: 40 }
    );
    const kw = (text || "").trim().split(/\n/)[0].replace(/^["'`]+|["'`]+$/g, "").trim();
    return kw || q;
  } catch { return q; }
}

// Ask Claude for 3 alternate search angles when the user wants different
// results. Lightweight prompt, low max_tokens. Returns an array of
// english query strings even when the input is Arabic.
async function aiRephrase(query, exclude = []) {
  if (!process.env.ANTHROPIC_API_KEY) return [];
  try {
    const text = await claudeChat({
      messages: [{
        role: "user",
        content: `You're helping pick stock footage for an Arabic explainer video.\n` +
          `Original search: "${query}"\n` +
          (exclude.length ? `Already tried: ${exclude.join(", ")}\n` : "") +
          `Suggest 3 ALTERNATE English search queries (2-4 words each) that hunt the same idea from different visual angles. ` +
          `Return JSON array of strings only — no explanation.`,
      }],
      max_tokens: 120,
      temperature: 0.7,
    });
    const m = (text || "").match(/\[[\s\S]*\]/);
    if (!m) return [];
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr) ? arr.filter(s => typeof s === "string").slice(0, 3) : [];
  } catch { return []; }
}

async function searchPexelsVideos(query, page, perPage) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return [];
  const cleaned = query.includes("-woman")
    ? query
    : query + " -woman -women -girl -girls -female -child -children -kid -kids -baby -lady";
  try {
    const r = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(cleaned)}&per_page=${perPage}&page=${page}&orientation=portrait`,
      { headers: { Authorization: key } }
    );
    if (!r.ok) return [];
    const d = await r.json();
    return (d.videos || []).map(v => {
      const file = pickPexelsFile(v);
      return {
        id: `pv-${v.id}`,
        kind: "video",
        url: file?.link || "",
        thumbnail: v.image,
        duration: v.duration,
        title: v.user?.name || `Pexels stock`,
        source: "pexels-video",
        attribution: `Pexels — ${v.user?.name || "anon"}`,
        width: file?.width || v.width,
        height: file?.height || v.height,
      };
    }).filter(c => c.url);
  } catch { return []; }
}

async function searchPexelsPhotos(query, page, perPage) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return [];
  try {
    const r = await fetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=${perPage}&page=${page}`,
      { headers: { Authorization: key } }
    );
    if (!r.ok) return [];
    const d = await r.json();
    return (d.photos || []).map(p => ({
      id: `pp-${p.id}`,
      kind: "image",
      url: p.src?.large2x || p.src?.large || p.src?.original,
      thumbnail: p.src?.medium || p.src?.small,
      duration: 2.5,
      title: p.alt || query,
      source: "pexels-photo",
      attribution: `Pexels — ${p.photographer || ""}`,
      width: p.width,
      height: p.height,
    }));
  } catch { return []; }
}

async function searchImagesRouter(query, baseUrl, limit = 8) {
  // Reuse the existing search-images route (Wikipedia + Commons + Pexels Photos)
  try {
    const r = await fetch(`${baseUrl}/api/project/search-images?q=${encodeURIComponent(query)}&limit=${limit}`, { headers: internalHeaders() });
    if (!r.ok) return [];
    const d = await r.json();
    return (d.results || []).map((im, i) => ({
      id: `img-${im.source}-${i}-${(im.url || "").slice(-12)}`,
      kind: "image",
      url: im.url,
      thumbnail: im.thumbnail || im.url,
      duration: 2.5,
      title: im.title || query,
      source: im.source,
      attribution: im.attribution || im.source,
      width: im.width,
      height: im.height,
    }));
  } catch { return []; }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      query,
      page = 1,
      excludeUrls = [],
      mode = "all",        // "all" | "video" | "image"
      smart = false,       // when true, fan out via AI-rephrased variants
      exact = false,       // when true: literal English translation only (no raw
                           // Arabic variant, no AI rephrase) — for a user-typed
                           // query that must match exactly (e.g. هوك ٥ B-roll).
    } = body;
    if (!query) return NextResponse.json({ error: "query required" }, { status: 400 });

    const reqUrl = new URL(request.url);
    const baseUrl = `${reqUrl.protocol}//${reqUrl.host}`;
    const skipUrls = new Set(excludeUrls);

    // Translate the base query if the user typed it in Arabic. We keep the
    // original around so AI rephrase still sees the intent, but Pexels +
    // Wikipedia get the English form.
    const englishQuery = await arabicToEnglishKeywords(query);

    // Build the variant list. For smart mode we ask Claude for fresh
    // angles — that's the "different results" button the user wanted.
    const variants = [englishQuery];
    if (!exact && englishQuery !== query) variants.push(query); // raw form (skip for exact)
    if (!exact && smart) {
      const extra = await aiRephrase(englishQuery, excludeUrls.length ? ["already-seen"] : []);
      for (const v of extra) {
        if (!variants.includes(v)) variants.push(v);
      }
    }

    // Per-page count: keep it tight (8) so the UI stays scannable.
    const perPage = 8;

    const tasks = [];
    if (mode !== "image") {
      for (const v of variants) tasks.push(() => searchPexelsVideos(v, page, perPage));
    }
    if (mode !== "video") {
      for (const v of variants) tasks.push(() => searchImagesRouter(v, baseUrl, perPage));
      // Pexels Photos directly — search-images already includes them but
      // calling here on the longest variant gives independent pagination.
      const longest = variants.reduce((a, b) => (a.length >= b.length ? a : b));
      tasks.push(() => searchPexelsPhotos(longest, page, perPage));
    }

    const buckets = await Promise.all(tasks.map(fn => fn()));
    const all = buckets.flat();

    // Dedup by URL + drop excluded (already-seen) ones
    const seen = new Set();
    const deduped = [];
    for (const item of all) {
      if (!item?.url) continue;
      if (seen.has(item.url) || skipUrls.has(item.url)) continue;
      seen.add(item.url);
      deduped.push(item);
    }

    // Light ranking: titled match > Wikipedia/Commons > Pexels.
    const qLower = query.toLowerCase();
    const score = (it) => {
      let s = 0;
      const t = (it.title || "").toLowerCase();
      if (t.includes(qLower)) s += 6;
      if (it.source.startsWith("wikipedia")) s += 8;
      else if (it.source === "commons") s += 6;
      else if (it.source === "pexels-video") s += 3;
      else if (it.source === "pexels-photo") s += 2;
      if ((it.width || 0) >= 800) s += 1;
      return s;
    };
    deduped.sort((a, b) => score(b) - score(a));

    return NextResponse.json({
      query,
      variants,
      page,
      count: deduped.length,
      results: deduped.slice(0, 24),
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  return POST(new Request(request.url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: searchParams.get("q") || "",
      page: parseInt(searchParams.get("page") || "1"),
      mode: searchParams.get("mode") || "all",
      smart: searchParams.get("smart") === "1",
    }),
  }));
}
