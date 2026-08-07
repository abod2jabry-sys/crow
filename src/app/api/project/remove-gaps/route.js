// م١: حذف الفراغات/السكتات بين الجمل بحيث لا يبقى صمت أطول من maxGap (0.2s).
//
// الفكرة: السكتات الطويلة المكتشفة (silences.json) قد تقع داخل مقطع keep
// (سكوت المتحدث وسط الكلام). نقصّ كل مقطع keep حول هذه السكتات فيُبقي صوت
// المتحدث + 0.2s padding طبيعي ويحذف الباقي. ثم نعيد البناء عبر update-timeline
// (نفس منطق الحفظ/التوقيت/الكابشن — لا تكرار).
//
// النص لكل قطعة يُعاد حسابه من speech_blocks (الكلمات داخل نطاق القطعة) حتى
// يبقى التفريغ في الشريط الجانبي منطقياً.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { readFile } from "fs/promises";
import { join } from "path";
import { internalHeaders } from "@/lib/internal-key";

const MAX_GAP = 0.2; // أقصى صمت مسموح بين الجمل

function wordsInRange(speechBlocks, start, end) {
  const out = [];
  for (const b of (speechBlocks || [])) {
    for (const w of (b.words || [])) {
      if (w.start_time == null) continue;
      if (w.start_time >= start - 0.05 && w.start_time <= end + 0.05) out.push(w);
    }
  }
  out.sort((a, b) => a.start_time - b.start_time);
  return out;
}

function textInRange(speechBlocks, start, end, fallback) {
  const ws = wordsInRange(speechBlocks, start, end);
  if (!ws.length) return fallback || "";
  return ws.map((w) => w.content).join(" ").trim() || (fallback || "");
}

// قصّ مقطع keep حول السكتات الداخلية الأطول من maxGap.
function collapseGaps(decisions, silences, speechBlocks, maxGap = MAX_GAP) {
  const sil = (silences || [])
    .filter((s) => (s.end - s.start) > maxGap)
    .sort((a, b) => a.start - b.start);
  if (!sil.length) return decisions;

  const out = [];
  for (const d of decisions) {
    if (d.status !== "keep") { out.push(d); continue; }
    const inside = sil.filter((s) => s.end > d.start + 0.01 && s.start < d.end - 0.01);
    if (!inside.length) { out.push(d); continue; }

    let cursor = d.start;
    let pieceIdx = 0;
    const emit = (start, end) => {
      if (end <= start + 0.08) return; // تجاهل الشظايا
      out.push({
        ...d,
        id: pieceIdx === 0 ? d.id : `${d.id}-g${pieceIdx}`,
        start,
        end,
        text: textInRange(speechBlocks, start, end, d.text),
      });
      pieceIdx++;
    };
    for (const s of inside) {
      // أبقِ الكلام حتى بداية السكتة + padding، ثم استأنف بعد نهاية السكتة.
      const keepEnd = Math.min(d.end, s.start + maxGap);
      emit(cursor, keepEnd);
      cursor = Math.max(cursor, Math.min(s.end, d.end));
    }
    emit(cursor, d.end);
  }
  return out;
}

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, String(projectId));
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    const decisions = JSON.parse(await readFile(join(projectDir, "segments_decision.json"), "utf-8").catch(() => "null")) || [];
    const silences = JSON.parse(await readFile(join(projectDir, "silences.json"), "utf-8").catch(() => "null")) || [];
    const speechBlocks = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8").catch(() => "null")) || [];

    if (!decisions.length) {
      return NextResponse.json({ error: "لا توجد قرارات محفوظة بعد" }, { status: 400 });
    }

    const before = decisions.length;
    const newDecisions = collapseGaps(decisions, silences, speechBlocks);
    const removedSilences = (silences || []).filter((s) => (s.end - s.start) > MAX_GAP).length;

    // أعد البناء عبر update-timeline (نفس منطق الحفظ/التوقيت/الكابشن).
    const origin = new URL(request.url).origin;
    const res = await fetch(`${origin}/api/project/update-timeline`, {
      method: "POST",
      headers: internalHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ projectId, decisions: newDecisions, silences }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json({ error: data?.error || "فشل إعادة البناء" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      gapsRemoved: removedSilences,
      segmentsBefore: before,
      segmentsAfter: newDecisions.length,
      newDuration: data?.newDuration,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
