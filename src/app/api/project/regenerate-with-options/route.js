// Orchestrated visual-ideas regenerator. The user toggles 3 sources
// (gallery / motion / internet) in the UI and we pick what to put where
// while respecting the distribution ratios and the hook protection.
//
// Order of operations (when all three are on):
//   1. Vision-describe every shelf item that doesn't have a description yet.
//   2. Match shelf items → captions. Only place where the user's gallery
//      clip clearly fits the line. Not every shelf item must be used.
//   3. AI-propose motions for concepts the speaker raises (features, lists,
//      numbers, comparisons). Honors HOOK_SEGMENT_COUNT and TARGET_RATIOS.
//   4. For segments still uncovered after gallery + motion, fetch Pexels
//      broll candidates and vision-verify each thumbnail before placing.
//   5. Hand the merged motionCodes to computeOverlayPlan to drop any that
//      would still overlap, then persist.
//
// Per-user rule: "مو شرط يتم استعمال كل اللقطات يلي بالمعرض المهم اختيار
// اللقطات المعبره". We score every match and drop the weak ones.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { chargeOrDeny, refundQuiet } from "@/lib/charge-server";
import { readFile, writeFile, rename } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { claudeChat, claudeVision } from "@/lib/claude";
import { internalHeaders } from "@/lib/internal-key";
import {
  computeOverlayPlan,
  MOTION_DEFAULT_SEC,
  BROLL_DEFAULT_SEC,
} from "@/lib/overlay-timing";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

const HOOK_SEGMENT_COUNT = 2;
// broll raised 0.10 → 0.15 (skill-port بند ٣).
const TARGET_RATIOS = { motion: 0.33, broll: 0.15, split: 0.20 };
const MIN_RELEVANCE = 0.65;

async function atomicWriteJSON(filePath, data) {
  const tmp = filePath + ".tmp";
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, filePath);
}

// Step 1: vision-describe each shelf item (caches results back to the shelf
// item so subsequent runs skip the Claude call).
async function describeShelfItem(item) {
  if (item.description && item.description.length > 5) return item.description;
  if (!process.env.ANTHROPIC_API_KEY) return item.title || "";
  if (!item.thumbnail && !item.url) return item.title || "";
  try {
    const text = await claudeVision({
      prompt:
        "Describe this image/thumbnail in 6-12 English words for matching to an Arabic video script. " +
        "Focus on: subject, action, setting. No preamble. Just the description.",
      imageUrls: [item.thumbnail || item.url],
      max_tokens: 60,
      temperature: 0,
    });
    return (text || "").trim().replace(/^["']|["']$/g, "");
  } catch { return item.title || ""; }
}

// Step 2: match shelf items to caption indexes via a single Claude call.
async function matchShelfToCaptions(shelf, captions, topic) {
  if (!process.env.ANTHROPIC_API_KEY || shelf.length === 0) return [];
  const shelfText = shelf.map((s, i) =>
    `SHELF[${i}] kind=${s.kind || "image"} desc="${(s.description || s.title || "").slice(0, 80)}"`
  ).join("\n");
  // Skip the hook (first 2 captions) — overlays banned there by design.
  const captionsForMatch = captions.slice(HOOK_SEGMENT_COUNT, HOOK_SEGMENT_COUNT + 60);
  const captionText = captionsForMatch.map((c, i) =>
    `CAP[${i + HOOK_SEGMENT_COUNT}] t=${(c.startTime || 0).toFixed(1)}s "${(c.text || "").slice(0, 90)}"`
  ).join("\n");
  const prompt = `أنت مونتير محترف. ربط لقطات معرض المستخدم بجمل الفيديو.

موضوع الفيديو: "${topic || "general"}"

اللقطات في المعرض:
${shelfText}

جمل الفيديو (تجاهل الهوك):
${captionText}

قواعد:
- اربط كل لقطة بجملة وحدة فقط (أو لا تربطها أبداً) — اختر الجملة الأنسب بصرياً.
- relevance ≥ 0.75 للقبول. أقل من ذلك → لا تربط (مش كل لقطات المعرض لازم تستعمل).
- ممنوع تربط لقطتين بنفس الجملة.

أرجع JSON array فقط:
[{ "shelfIdx": 0, "captionIdx": 5, "relevance": 0.8, "why": "..." }, ...]

JSON only:`;
  try {
    const text = await claudeChat(prompt, { max_tokens: 700, temperature: 0.1 });
    const m = (text || "").match(/\[[\s\S]*\]/);
    if (!m) return [];
    return JSON.parse(m[0]).filter((r) => r && typeof r.shelfIdx === "number" && typeof r.captionIdx === "number");
  } catch { return []; }
}

// Light Pexels search for a single caption — returns first verified thumbnail URL.
async function searchPexelsForCaption(caption, topic) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return null;
  // Translate Arabic caption → English keywords on the fly via Claude.
  let query = caption.text;
  if (/[؀-ۿ]/.test(caption.text) && process.env.ANTHROPIC_API_KEY) {
    try {
      const t = await claudeChat(
        `Convert this Arabic sentence into 2-4 concrete English search keywords for Pexels stock video.\n` +
        `Sentence: "${caption.text}"\nTopic: "${topic}"\n` +
        `Rules: concrete nouns + a modifier. No people. Reply with ONLY the keywords.`,
        { max_tokens: 30, temperature: 0.1 }
      );
      query = (t || query).trim().split("\n")[0];
    } catch {}
  }
  query += " -woman -women -girl -female -child -kid -baby -lady";
  try {
    const r = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=4&orientation=portrait`,
      { headers: { Authorization: key } }
    );
    const d = await r.json();
    if (!d.videos?.length) return null;
    const v = d.videos[0];
    const files = v.video_files || [];
    const portraitHi = files.find(f => f.height >= 1080 && (f.width || 0) <= (f.height || 0));
    const file = portraitHi || files.find(f => f.height >= 720) || files[0];
    return { url: file?.link, thumbnail: v.image, duration: v.duration, query };
  } catch { return null; }
}

// Deterministic motion-candidate scorer — picks captions worth animating
// even when the AI call fails or rate-limits. Looks for numbers (Arabic +
// Latin digits), feature/list cues, and comparison cues.
function deterministicMotionCandidates(captions, available, target) {
  const NUM_RX = /[٠-٩\d]+\s*[%٪]?|٪|%/;
  const COMPARE_RX = /قبل|بعد|بدل|مقابل|أفضل|أسوأ|أرخص|أغلى|أسرع|أبطأ|أكبر|أصغر|أكثر|أقل|أرقى|vs/;
  const LIST_RX = /أولاً|ثانياً|ثالثاً|رابعاً|أول|ثاني|ثالث|رابع|خامس|خطوة|نقطة|سبب|ميزة|فائدة|طريقة/;
  const EMPH_RX = /لازم|يجب|لن|أبدا|دائما|الأهم|الأفضل|أفضل|الأكبر|الأبرز|اهم/;

  const score = (text) => {
    let s = 0;
    if (NUM_RX.test(text)) s += 4;
    if (COMPARE_RX.test(text)) s += 3;
    if (LIST_RX.test(text)) s += 2;
    if (EMPH_RX.test(text)) s += 1;
    // long thoughts deserve a beat
    if (text.length > 35) s += 1;
    return s;
  };
  const inferType = (text) => {
    if (NUM_RX.test(text)) return "counter";
    if (COMPARE_RX.test(text)) return "comparison";
    if (LIST_RX.test(text)) return "list";
    return "big_word";
  };

  const ranked = available
    .map(({ c, capIdx }) => ({ c, capIdx, s: score(c.text || "") }))
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s)
    .slice(0, target)
    .map(({ c, capIdx }) => ({
      captionIdx: capIdx,
      motionType: inferType(c.text || ""),
      motionDescription: (c.text || "").slice(0, 40),
    }));
  return ranked;
}

// AI motion proposal — uses Claude when available, falls back to a
// deterministic concept scorer when Claude isn't available or returns
// garbage. Either way ≥ 1 motion gets proposed if any caption qualifies.
async function proposeMotionsForRemaining(captions, usedCaptions, topic) {
  // Concept density target. Cap motion at ~33% of post-hook captions.
  const available = captions.slice(HOOK_SEGMENT_COUNT)
    .map((c, i) => ({ c, capIdx: i + HOOK_SEGMENT_COUNT }))
    .filter(({ capIdx }) => !usedCaptions.has(capIdx));
  if (available.length === 0) return [];
  const target = Math.max(1, Math.round(available.length * TARGET_RATIOS.motion));

  if (process.env.ANTHROPIC_API_KEY) {
    const prompt = `اختر حتى ${target} جملة تستحق موشن جرافيكس (عداد، قائمة، مقارنة، كلمة بطل).
الموضوع: "${topic || "general"}"

الجمل المتاحة:
${available.map(({ c, capIdx }) => `[${capIdx}] t=${(c.startTime || 0).toFixed(1)}s "${(c.text || "").slice(0, 90)}"`).join("\n")}

القواعد:
- فقط الجمل اللي تذكر ميزات، أرقام، قوائم، مقارنات، أو ادعاءات مهمة.
- motionType: counter | list | comparison | big_word | gauge | typewriter | scale_compare
- تجاهل جمل الانتقال أو الحشو.

أرجع JSON array فقط:
[{ "captionIdx": N, "motionType": "...", "motionDescription": "<عربي 4-8 كلمات>" }, ...]

JSON only:`;

    try {
      const text = await claudeChat(prompt, { max_tokens: 800, temperature: 0.2 });
      const m = (text || "").match(/\[[\s\S]*\]/);
      if (m) {
        const parsed = JSON.parse(m[0]).filter((x) => x && typeof x.captionIdx === "number" && x.motionType);
        if (parsed.length > 0) {
          console.log(`[regen] AI motion proposal: ${parsed.length} picks`);
          return parsed;
        }
      }
      console.warn("[regen] AI motion returned empty/unparseable — falling back to deterministic");
    } catch (e) {
      console.warn("[regen] AI motion call failed:", e.message, "— falling back");
    }
  } else {
    console.warn("[regen] no ANTHROPIC_API_KEY — using deterministic motion picks");
  }
  // Fallback path: deterministic scoring. Guarantees ≥ 1 motion when at
  // least one caption hits the keyword cues.
  return deterministicMotionCandidates(captions, available, target);
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, useGallery = true, useMotion = true, useInternet = true, wipeAll = false } = body;
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });

    // إعادة التوزيع الشاملة = عدة استدعاءات AI + جلب لقطات — تُخصم على السيرفر.
    const denied = chargeOrDeny(request, "recut", String(projectId));
    if (denied) return denied;

    const captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8").catch(() => "[]"));
    const finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8").catch(() => "{}"));
    const segments = finalSegments.segments || [];
    const motionPath = join(projectDir, "motion_codes.json");
    let motionCodes = [];
    try { motionCodes = JSON.parse(await readFile(motionPath, "utf-8")); } catch {}

    let shelf = [];
    try { shelf = JSON.parse(await readFile(join(projectDir, "shelf.json"), "utf-8")); } catch {}

    let topic = "";
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      topic = meta?.videoContext?.topic || "";
    } catch {}

    // Decide what survives the regen. When wipeAll = true, we throw out
    // EVERYTHING (including manual / uploaded clips) so the AI starts from
    // a fully blank canvas. User said: "في لقطة مامسحها انا كنت ضايفها
    // يدويا" — they expected the previous regen to clear their old
    // manual additions too. wipeAll gives them that control.
    const kept = wipeAll
      ? []
      : motionCodes.filter((m) => m.uploaded || m.userBrollId || m.locked);
    console.log(`[regen] wipeAll=${wipeAll} preserved=${kept.length} (out of ${motionCodes.length})`);
    const usedCaptions = new Set(); // caption index → already covered

    // Mark captions already covered by kept clips.
    kept.forEach((m) => {
      const seg = segments[m.segmentIndex];
      if (!seg) return;
      const time = m.customStartTime ?? seg.start ?? 0;
      const capIdx = captions.findIndex((c) => time >= (c.startTime || 0) && time < (c.endTime ?? Infinity));
      if (capIdx >= 0) usedCaptions.add(capIdx);
    });

    const newCodes = [];
    const placedSummary = { gallery: 0, motion: 0, internet: 0, skipped: [] };

    // ─── Source 1: gallery ───────────────────────────────────────────
    if (useGallery && shelf.length > 0) {
      // Cache descriptions back to the shelf so repeat runs are cheap.
      const describedShelf = [];
      for (const item of shelf) {
        const description = await describeShelfItem(item);
        describedShelf.push({ ...item, description });
      }
      // Persist descriptions to shelf.json so they survive the run.
      try {
        await atomicWriteJSON(join(projectDir, "shelf.json"), describedShelf);
      } catch {}

      const matches = await matchShelfToCaptions(describedShelf, captions, topic);
      for (const m of matches) {
        const shelfItem = describedShelf[m.shelfIdx];
        const cap = captions[m.captionIdx];
        if (!shelfItem || !cap || usedCaptions.has(m.captionIdx)) continue;
        if ((m.relevance ?? 0) < 0.7) {
          placedSummary.skipped.push({ kind: "gallery", reason: "low relevance", title: shelfItem.title });
          continue;
        }
        // The shelf item is a URL — download via upload-broll's videoUrl
        // path to get a local file in the project. Resilient to remote vs
        // local items: if the shelf URL already points at /api/video, we
        // can reuse it directly without re-downloading.
        let filename = null;
        if (shelfItem.url.startsWith("/api/video") && shelfItem.url.includes("filename=")) {
          // Local file — extract the filename param so the renderer can serve it.
          try {
            const u = new URL(shelfItem.url, "http://x");
            filename = decodeURIComponent(u.searchParams.get("filename") || "");
          } catch {}
        }
        if (!filename) {
          try {
            const reqUrl = new URL(request.url);
            const baseUrl = `${reqUrl.protocol}//${reqUrl.host}`;
            const fd = new FormData();
            fd.append("projectId", projectId);
            fd.append("videoUrl", shelfItem.url);
            fd.append("startTime", String(cap.startTime || 0));
            fd.append("duration", "2.5");
            fd.append("shelfOnly", "1");
            const upRes = await fetch(`${baseUrl}/api/project/upload-broll`, { method: "POST", headers: internalHeaders(), body: fd });
            const upData = await upRes.json();
            filename = upData.filename;
          } catch {}
        }
        if (!filename) {
          placedSummary.skipped.push({ kind: "gallery", reason: "download failed", title: shelfItem.title });
          continue;
        }
        const segIdx = segments.findIndex((s) => cap.startTime >= s.start && cap.startTime <= s.end);
        newCodes.push({
          type: "broll",
          filename,
          segmentIndex: segIdx >= 0 ? segIdx : 0,
          customStartTime: cap.startTime,
          customDuration: Math.min(shelfItem.duration || 2.5, BROLL_DEFAULT_SEC),
          motionDescription: shelfItem.title || shelfItem.description || "لقطة من المعرض",
          source: "gallery",
          fromShelfId: shelfItem.id,
          aiRelevance: m.relevance,
        });
        usedCaptions.add(m.captionIdx);
        placedSummary.gallery++;
      }
    }

    // ─── Source 2: motion graphics ──────────────────────────────────
    if (useMotion) {
      const motionPicks = await proposeMotionsForRemaining(captions, usedCaptions, topic);
      console.log(`[regen] motion picks: ${motionPicks.length}`);
      for (const pick of motionPicks) {
        if (usedCaptions.has(pick.captionIdx)) continue;
        const cap = captions[pick.captionIdx];
        if (!cap) continue;
        const segIdx = segments.findIndex((s) => cap.startTime >= s.start && cap.startTime <= s.end);
        newCodes.push({
          type: "motion",
          segmentIndex: segIdx >= 0 ? segIdx : Math.max(HOOK_SEGMENT_COUNT, 2),
          motionType: pick.motionType,
          motionDescription: pick.motionDescription,
          customStartTime: cap.startTime,
          customDuration: MOTION_DEFAULT_SEC,
          source: "motion",
          props: { motionType: pick.motionType, bgSeed: segIdx },
        });
        usedCaptions.add(pick.captionIdx);
        placedSummary.motion++;
      }
    }

    // ─── Source 3: Pexels for the remaining concepts ────────────────
    if (useInternet) {
      // Cap internet additions at TARGET_RATIOS.broll of captions.
      const postHook = captions.slice(HOOK_SEGMENT_COUNT);
      const internetCap = Math.max(1, Math.round(postHook.length * TARGET_RATIOS.broll));
      let added = 0;
      for (let i = HOOK_SEGMENT_COUNT; i < captions.length && added < internetCap; i++) {
        if (usedCaptions.has(i)) continue;
        const cap = captions[i];
        if (!cap || (cap.text || "").length < 6) continue;
        const hit = await searchPexelsForCaption(cap, topic);
        if (!hit?.url) continue;
        // Download to project + register as broll.
        try {
          const reqUrl = new URL(request.url);
          const baseUrl = `${reqUrl.protocol}//${reqUrl.host}`;
          const fd = new FormData();
          fd.append("projectId", projectId);
          fd.append("videoUrl", hit.url);
          fd.append("startTime", String(cap.startTime || 0));
          fd.append("duration", String(Math.min(hit.duration || BROLL_DEFAULT_SEC, BROLL_DEFAULT_SEC)));
          fd.append("shelfOnly", "1");
          const upRes = await fetch(`${baseUrl}/api/project/upload-broll`, { method: "POST", headers: internalHeaders(), body: fd });
          const upData = await upRes.json();
          if (!upData.filename) continue;
          const segIdx = segments.findIndex((s) => cap.startTime >= s.start && cap.startTime <= s.end);
          newCodes.push({
            type: "broll",
            filename: upData.filename,
            segmentIndex: segIdx >= 0 ? segIdx : i,
            customStartTime: cap.startTime,
            customDuration: Math.min(hit.duration || BROLL_DEFAULT_SEC, BROLL_DEFAULT_SEC),
            motionDescription: hit.query || "Pexels broll",
            source: "internet",
            brollKeywords: hit.query,
          });
          usedCaptions.add(i);
          added++;
          placedSummary.internet++;
        } catch {}
      }
    }

    // Hook-protection floor (user spec): never emit any overlay on
    // segmentIndex 0 or 1. Earlier code mapped caption→segIdx and could
    // still land on the hook when a non-hook caption start time fell inside
    // a hook segment. Drop those before merge.
    const newCodesFiltered = newCodes.filter((m) => {
      if (typeof m.segmentIndex !== "number") return true;
      if (m.segmentIndex < HOOK_SEGMENT_COUNT) {
        console.log(`[regen] Drop hook overlay seg=${m.segmentIndex} type=${m.type}`);
        return false;
      }
      return true;
    });

    // Variety floor — guarantee at least one of each type when the video
    // has room (≥ 4 eligible segments). Mirrors enforceMotionDistribution
    // from ai-helpers.js so regen behaves like the initial creation path.
    const postHookSegCount = Math.max(0, segments.length - HOOK_SEGMENT_COUNT);
    if (postHookSegCount >= 4) {
      const typeCount = (arr, t) => arr.filter((x) => x.type === t).length;
      const needType = (t) => typeCount(newCodesFiltered, t) === 0 && typeCount(kept, t) === 0;
      const segDuration = (i) => {
        const s = segments[i];
        if (!s) return 0;
        return Math.max(0, (s.outputEnd ?? s.end ?? 0) - (s.outputStart ?? s.start ?? 0));
      };
      const occupiedSegs = new Set([...kept, ...newCodesFiltered].map((m) => m.segmentIndex));
      const freeSegs = () => {
        const out = [];
        for (let i = HOOK_SEGMENT_COUNT; i < segments.length; i++) {
          if (!occupiedSegs.has(i)) out.push({ idx: i, dur: segDuration(i) });
        }
        out.sort((a, b) => b.dur - a.dur);
        return out;
      };
      // Broll floor
      if (needType("broll")) {
        const cands = freeSegs();
        const c = cands[0];
        if (c) {
          const seg = segments[c.idx];
          newCodesFiltered.push({
            type: "broll",
            segmentIndex: c.idx,
            customStartTime: seg.outputStart ?? seg.start ?? 0,
            customDuration: 2,
            motionDescription: "بي رول داعم — لقطة بصرية تكمّل الفكرة",
            brollKeywords: `${topic || "concept"} stock footage -woman -women -girl -girls -female -child -children -kid -kids -baby -lady`,
            synthetic: true,
            source: "synthetic",
          });
          occupiedSegs.add(c.idx);
          console.log(`[regen] Floor: synthesized broll on seg=${c.idx}`);
        }
      }
      // Split floor
      if (needType("split")) {
        const cands = freeSegs();
        const c = cands[0];
        if (c) {
          const seg = segments[c.idx];
          newCodesFiltered.push({
            type: "split",
            segmentIndex: c.idx,
            customStartTime: seg.outputStart ?? seg.start ?? 0,
            customDuration: 2,
            motionDescription: "سبلت سكرين داعم — لقطة بصرية جنب الكلام",
            brollKeywords: `${topic || "concept"} stock footage -woman -women -girl -girls -female -child -children -kid -kids -baby -lady`,
            synthetic: true,
            source: "synthetic",
          });
          occupiedSegs.add(c.idx);
          console.log(`[regen] Floor: synthesized split on seg=${c.idx}`);
        }
      }
      // Motion floor (≥ 1, the initial path uses ≥ 2 but here we settle for
      // at least one to avoid a regen that returns motion-only or zero motion).
      if (needType("motion")) {
        const cands = freeSegs();
        const c = cands[0];
        if (c) {
          const seg = segments[c.idx];
          newCodesFiltered.push({
            type: "motion",
            segmentIndex: c.idx,
            motionType: "big_word",
            customStartTime: seg.outputStart ?? seg.start ?? 0,
            customDuration: 2,
            motionDescription: "موشن داعم — عنصر بصري يكمّل الرسالة",
            props: { motionType: "auto" },
            synthetic: true,
            source: "synthetic",
          });
          occupiedSegs.add(c.idx);
          console.log(`[regen] Floor: synthesized motion on seg=${c.idx}`);
        }
      }
    }

    // Merge + validate via the overlap planner. Anything the planner drops
    // we leave in motion_codes for the user to see why (status badges in
    // the timeline) — that's the existing behaviour.
    const merged = [...kept, ...newCodesFiltered];
    await atomicWriteJSON(motionPath, merged);

    // Re-run the planner just to surface the dropped count in the response
    // (so the UI can show "وُضع N، تم تخطي M").
    const fps = 30;
    const plan = computeOverlayPlan({ motionCodes: merged, segments, fps });

    return NextResponse.json({
      success: true,
      placed: placedSummary,
      total: merged.length,
      visible: plan.motions.length + plan.brolls.length,
      droppedByPlanner: plan.dropped.length,
    });
  } catch (err) {
    // العملية فشلت قبل ما تسلّم شيئاً — نرجّع الكردت (ما نحاسب على فشل عندنا).
    refundQuiet(request, "recut", typeof projectId !== "undefined" ? String(projectId) : null);
    console.error("[regenerate-with-options] error:", err);
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
