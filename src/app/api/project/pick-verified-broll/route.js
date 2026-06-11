// Search Pexels OR the new image-router AND ask Claude Vision which
// thumbnail actually represents the topic. Used by AI-chat actions
// (add_broll, add_image) and the on-upload broll generation pass so we
// stop dropping mismatched stock photos onto the timeline.
//
// User report: "احتاج اذا طلبت من الشات يضيف لقطة... يتم البحث عن لقطات
// ثم التشيك عليها بصريا هل هي فعلا معبره عن الموضوع". The existing
// fetchPexelsBroll already verifies thumbnails inside the initial
// pipeline; this endpoint exposes the same screen as a generic helper.

import { NextResponse } from "next/server";
import { claudeVision } from "@/lib/claude";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function pickPexelsFile(v) {
  const files = v.video_files || [];
  const portraitHi = files.find(f => f.height >= 1080 && (f.width || 0) <= (f.height || 0));
  const portraitMid = files.find(f => f.height >= 720 && (f.width || 0) <= (f.height || 0));
  return portraitHi || portraitMid || files.find(f => f.height >= 720) || files[0];
}

async function searchPexelsVideos(query, perPage = 6) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return [];
  // User rule: never women/girls/children even when the AI forgot to add the
  // exclusions. Append the standard set defensively.
  const cleaned = query
    + (query.includes("-woman") ? "" : " -woman -women -girl -girls -female -child -children -kid -kids -baby -lady");
  try {
    const r = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(cleaned)}&per_page=${perPage}&orientation=portrait`,
      { headers: { Authorization: key } }
    );
    if (!r.ok) return [];
    const d = await r.json();
    return (d.videos || []).map(v => {
      const file = pickPexelsFile(v);
      return {
        url: file?.link || "",
        thumbnail: v.image,
        duration: v.duration,
        title: v.user?.name ? `Pexels — ${v.user.name}` : "Pexels stock",
        source: "pexels-video",
      };
    }).filter(c => c.url && c.thumbnail);
  } catch { return []; }
}

async function searchImagesFallback(query, baseUrl, limit = 6) {
  try {
    const r = await fetch(`${baseUrl}/api/project/search-images?q=${encodeURIComponent(query)}&limit=${limit}`);
    if (!r.ok) return [];
    const d = await r.json();
    return (d.results || []).map(im => ({
      url: im.url,
      thumbnail: im.thumbnail || im.url,
      duration: 2.5,
      title: im.title || "",
      source: im.source,
    }));
  } catch { return []; }
}

async function visionScoreCandidate(thumbnailUrl, description, topic) {
  // No key → bail with a neutral pass so callers don't break on offline dev.
  if (!process.env.ANTHROPIC_API_KEY) return { relevance: 0.5, hasWomen: false, why: "no vision key" };
  if (!thumbnailUrl) return { relevance: 0, hasWomen: false, why: "no thumbnail" };
  const prompt = `Screen this thumbnail for an Arabic explainer video.
Topic: "${topic || "general"}"
Subject the clip should illustrate: "${description || ""}"

Return JSON ONLY:
{
  "hasWomen": true|false,
  "relevance": 0-1,
  "why": "<= 14 words"
}

Rules:
- relevance ≥ 0.8 only if the image clearly + literally shows the subject.
- relevance ≤ 0.4 if it's tangential, decorative, or wrong category.
- ANY visible female face/body → hasWomen = true.`;
  try {
    const text = await claudeVision({
      prompt,
      imageUrls: [thumbnailUrl],
      max_tokens: 120,
      temperature: 0,
    });
    const m = (text || "").match(/\{[\s\S]*\}/);
    if (!m) return { relevance: 0.5, hasWomen: false, why: "parse-fail" };
    const j = JSON.parse(m[0]);
    return {
      relevance: typeof j.relevance === "number" ? Math.max(0, Math.min(1, j.relevance)) : 0.5,
      hasWomen: !!j.hasWomen,
      why: j.why || "",
    };
  } catch (e) {
    return { relevance: 0.5, hasWomen: false, why: "vision-fail" };
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      query,
      description,
      topic,
      mode = "video",   // "video" → Pexels videos | "image" → search-images router
      minRelevance = 0.55,
    } = body;
    if (!query) return NextResponse.json({ error: "query required" }, { status: 400 });

    const reqUrl = new URL(request.url);
    const baseUrl = `${reqUrl.protocol}//${reqUrl.host}`;

    // Stage 1: pull a SHORTLIST of candidates (≤ 6) from the appropriate
    // source. We never run vision on more than 6 — beyond that the wait
    // gets long and the marginal value drops fast.
    const shortlist = mode === "image"
      ? await searchImagesFallback(query, baseUrl, 6)
      : await searchPexelsVideos(query, 6);

    if (shortlist.length === 0) {
      return NextResponse.json({ error: "no candidates", query, mode });
    }

    // Stage 2: vision-verify each thumbnail in parallel. We keep parallel
    // here (≤ 6 calls) because Anthropic Vision handles them fine and the
    // user is waiting for an interactive answer.
    const desc = description || query;
    const verdicts = await Promise.all(
      shortlist.map(c => visionScoreCandidate(c.thumbnail, desc, topic))
    );

    const ranked = shortlist
      .map((c, i) => ({ ...c, ...verdicts[i] }))
      // Drop any clip with women + low-relevance (< minRelevance) clips entirely.
      .filter(c => !c.hasWomen && c.relevance >= minRelevance)
      .sort((a, b) => b.relevance - a.relevance);

    if (ranked.length === 0) {
      return NextResponse.json({
        error: "no_visual_match",
        message: "ولا واحدة من اللقطات اللي رجعت من البحث تعبّر عن الموضوع — جرّب كلمات بحث ثانية",
        query,
        mode,
        candidatesScanned: shortlist.length,
      });
    }

    return NextResponse.json({
      success: true,
      pick: ranked[0],
      alternates: ranked.slice(1, 4),
      candidatesScanned: shortlist.length,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
