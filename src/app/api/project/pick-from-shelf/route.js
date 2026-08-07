// Gallery-first picker: scan the user's idea shelf for a clip that visually
// matches the description, return the best one. The AI agent calls this
// BEFORE falling back to a fresh web search — user direction:
// "اذا طلبت من الشات يضيف صورة معينه من المعرض يقوم هو يبحث ويختار الافضل".
//
// Returns:
//   { pick: { ...item, relevance, why }, alternates }  on hit
//   { error: "no_match" }                              when no shelf item is good enough

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { join } from "path";
import { claudeVision } from "@/lib/claude";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

async function visionScore(thumbnailUrl, description, topic) {
  if (!process.env.ANTHROPIC_API_KEY) return { relevance: 0.5, hasWomen: false, why: "no vision key" };
  if (!thumbnailUrl) return { relevance: 0, hasWomen: false, why: "no thumbnail" };
  const prompt = `Screen this thumbnail from a user's idea shelf for an Arabic explainer video.
Topic: "${topic || "general"}"
Subject the user wants illustrated: "${description || ""}"

Return JSON ONLY:
{ "hasWomen": true|false, "relevance": 0-1, "why": "<= 14 words" }

relevance ≥ 0.8 only if the image LITERALLY shows the subject.
relevance ≤ 0.4 if tangential or wrong category.
ANY visible female face/body → hasWomen = true.`;
  try {
    const text = await claudeVision({ prompt, imageUrls: [thumbnailUrl], max_tokens: 120, temperature: 0 });
    const m = (text || "").match(/\{[\s\S]*\}/);
    if (!m) return { relevance: 0.5, hasWomen: false, why: "parse-fail" };
    const j = JSON.parse(m[0]);
    return {
      relevance: typeof j.relevance === "number" ? Math.max(0, Math.min(1, j.relevance)) : 0.5,
      hasWomen: !!j.hasWomen,
      why: j.why || "",
    };
  } catch { return { relevance: 0.5, hasWomen: false, why: "vision-fail" }; }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, description, topic, minRelevance = 0.65 } = body;
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    if (!description) return NextResponse.json({ error: "description مطلوب" }, { status: 400 });

    let shelf = [];
    try {
      shelf = JSON.parse(await readFile(join(PROJECTS_ROOT, projectId, "shelf.json"), "utf-8"));
      if (!Array.isArray(shelf)) shelf = [];
    } catch {}

    if (shelf.length === 0) {
      return NextResponse.json({ error: "no_match", reason: "shelf is empty" });
    }

    // Cap at 12 items per run — vision is the dominant cost.
    const candidates = shelf.slice(0, 12);
    const scored = await Promise.all(
      candidates.map(async (item) => ({ item, score: await visionScore(item.thumbnail || item.url, description, topic) }))
    );

    const ranked = scored
      .filter(({ score }) => !score.hasWomen && score.relevance >= minRelevance)
      .sort((a, b) => b.score.relevance - a.score.relevance);

    if (ranked.length === 0) {
      return NextResponse.json({
        error: "no_match",
        scanned: candidates.length,
        topScore: scored.reduce((m, s) => Math.max(m, s.score.relevance), 0),
      });
    }

    const top = ranked[0];
    return NextResponse.json({
      success: true,
      pick: { ...top.item, relevance: top.score.relevance, why: top.score.why },
      alternates: ranked.slice(1, 4).map((r) => ({ ...r.item, relevance: r.score.relevance })),
      scanned: candidates.length,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
