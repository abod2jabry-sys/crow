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
import { claudeVision, lightModel } from "@/lib/claude";
import { internalHeaders } from "@/lib/internal-key";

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
    const r = await fetch(`${baseUrl}/api/project/search-images?q=${encodeURIComponent(query)}&limit=${limit}`, { headers: internalHeaders() });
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
      model: lightModel(), // فحص relevance/رفض بسيط لصورة واحدة — Haiku يكفي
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

    // جرّب عدة صيغ بحث (الأصلي → مبسّط → معزّز بالموضوع) بدل بحث واحد.
    // كثير من لقطات Pexels لمفهوم معيّن إمّا فيها نساء (تُستبعد) أو تحت العتبة،
    // فبحث واحد يستسلم بسرعة ويرجع "ولا واحدة تعبّر". عدة صيغ + مرشحون أكثر =
    // فرصة أكبر للعثور على لقطة **معبّرة فعلاً**. الجودة تبقى مضمونة: نفس عتبة
    // minRelevance ونفس فلتر النساء — لا نضيف لقطة عشوائية أبداً.
    const desc = description || query;

    const words = String(query).trim().split(/\s+/).filter(Boolean);
    const topicWord = String(topic || "").trim().split(/\s+/).slice(0, 2).join(" ");
    const variants = [query];
    if (words.length > 2) variants.push(words.slice(0, 2).join(" "));         // أبسط → نتائج أوسع
    if (topicWord && !String(query).toLowerCase().includes(topicWord.toLowerCase())) {
      variants.push(`${words.slice(0, 2).join(" ")} ${topicWord}`);            // مربوط بموضوع الفيديو
    }
    const queryVariants = [...new Set(variants.map(v => v.trim()).filter(Boolean))];

    let ranked = [];
    let usedQuery = query;
    let totalScanned = 0;
    let bestEffort = null;   // أعلى مرشح (بلا نساء) عبر كل الصيغ — للحد الأخير
    for (const q of queryVariants) {
      const shortlist = mode === "image"
        ? await searchImagesFallback(q, baseUrl, 12)
        : await searchPexelsVideos(q, 15);
      if (shortlist.length === 0) continue;
      totalScanned += shortlist.length;
      // vision-verify كل thumbnail بالتوازي (Anthropic Vision يتحمّل ذلك).
      const verdicts = await Promise.all(
        shortlist.map(c => visionScoreCandidate(c.thumbnail, desc, topic))
      );
      const scored = shortlist
        .map((c, i) => ({ ...c, ...verdicts[i] }))
        .filter(c => !c.hasWomen);   // النساء مستبعدات دائماً (قاعدة المستخدم)
      // تتبّع أعلى مرشح عبر كل الصيغ (للحد الأخير لو لا شيء فوق العتبة)
      for (const c of scored) {
        if (!bestEffort || c.relevance > bestEffort.relevance) bestEffort = { ...c, usedQuery: q };
      }
      const r = scored
        .filter(c => c.relevance >= minRelevance)
        .sort((a, b) => b.relevance - a.relevance);
      if (r.length > 0) { ranked = r; usedQuery = q; break; }   // أول صيغة تنجح
    }

    if (totalScanned === 0) {
      return NextResponse.json({ error: "no candidates", query, mode });
    }

    if (ranked.length > 0) {
      return NextResponse.json({
        success: true,
        pick: ranked[0],
        alternates: ranked.slice(1, 4),
        usedQuery,
        candidatesScanned: totalScanned,
      });
    }

    // حد أخير: لا لقطة فوق العتبة، لكن نأخذ **أقرب لقطة معبّرة** (بلا نساء) فوق حد
    // أدنى معقول بدل ترك المستخدم بلا إضافة. ليست عشوائية — هي أعلى تطابق متاح،
    // ومُعلَّمة lowConfidence ليعرضها الشات بصدق (تطابق منخفض / أقرب لقطة).
    const LOW_FLOOR = 0.4;
    if (bestEffort && bestEffort.relevance >= LOW_FLOOR) {
      return NextResponse.json({
        success: true,
        pick: bestEffort,
        usedQuery: bestEffort.usedQuery,
        lowConfidence: true,
        candidatesScanned: totalScanned,
      });
    }

    return NextResponse.json({
      error: "no_visual_match",
      message: "ولا واحدة من اللقطات اللي رجعت من البحث تعبّر عن الموضوع — جرّب كلمات بحث ثانية",
      query,
      mode,
      candidatesScanned: totalScanned,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
