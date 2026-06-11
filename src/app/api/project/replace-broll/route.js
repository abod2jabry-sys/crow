import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { fetchPexelsBroll, translateToEnglish } from "../../process/ai-helpers";

export async function POST(request) {
  try {
    const { projectId, motionIndex, newKeywords } = await request.json();
    
    if (!projectId || motionIndex === undefined || !newKeywords) {
      return NextResponse.json({ error: "Missing projectId, motionIndex, or newKeywords" }, { status: 400 });
    }

    const projectDir = join(process.cwd(), "projects", projectId);
    const motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8"));

    // بند ٢: الاستبدال يشمل لقطات السبلت أيضاً (مو البي رول الكامل فقط).
    const targetType = motionCodes[motionIndex]?.type;
    if (motionIndex >= motionCodes.length || (targetType !== "broll" && targetType !== "split")) {
      return NextResponse.json({ error: "Invalid motion index or not a broll/split type" }, { status: 400 });
    }

    // Fetch the caption text for this slot so the Vision verifier knows what the
    // clip is supposed to illustrate (drives the relevance score inside fetchPexelsBroll).
    let captionText = "";
    try {
      const segs = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
      const segIdx = motionCodes[motionIndex]?.segmentIndex;
      if (segs?.segments?.[segIdx]) captionText = segs.segments[segIdx].text || "";
    } catch {}

    // بند ٣ (دفاع إضافي): الشات قد يمرر العربي حرفياً — نترجمه لكلمات بحث
    // إنجليزية ملموسة قبل Pexels. اللاتيني يمرّ كما هو.
    const translated = await translateToEnglish(String(newKeywords).trim());
    // ف١٨: بحث ذكي — لو الكلمات محددة جداً وما رجّعت نتيجة، نوسّعها تدريجياً
    // (كامل → كلمتين → كلمة) عشان نجيب لقطة قريبة من المطلوب بدل ما نفشل.
    const kw = String(translated || newKeywords).trim();
    const words = kw.split(/\s+/).filter(Boolean);
    const queries = [kw];
    if (words.length > 2) queries.push(words.slice(0, 2).join(" "));
    if (words.length > 1) queries.push(words[0]);
    let result = null;
    let usedQuery = kw;
    for (const q of queries) {
      if (!q) continue;
      result = await fetchPexelsBroll(projectId, q, { caption: captionText });
      if (result) { usedQuery = q; break; }
    }

    if (!result) {
      return NextResponse.json({ error: "لم يتم العثور على لقطة مناسبة. جرّب كلمات بحث مختلفة." }, { status: 404 });
    }

    // Update the motion codes
    motionCodes[motionIndex] = {
      ...motionCodes[motionIndex],
      filename: result.filename,
      thumbnail: result.thumbnail,
      brollKeywords: usedQuery,
    };

    await writeFile(join(projectDir, "motion_codes.json"), JSON.stringify(motionCodes, null, 2));

    return NextResponse.json({ 
      success: true, 
      filename: result.filename,
      thumbnail: result.thumbnail,
    });
  } catch (err) {
    console.error("Replace broll error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
