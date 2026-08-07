/**
 * تعديل جملة كابشن كاملة (سطر مرئي) — تصحيح نص جملة بدل كلمة مفردة.
 *
 * Body: { projectId, lineStart, lineEnd, newText }
 *   lineStart/lineEnd = مدى **وقت الإخراج** (global) للسطر — يطابق captions.globalStart.
 *   نستخدم وقت الإخراج لأنه متصل ومتسلسل داخل السطر (الأصلي يقفز عند القصات فيغطّي
 *   كلاماً كثيراً بالخطأ). speech_blocks (بالوقت الأصلي) يُحدَّث بأفضل جهد من الأوقات
 *   الأصلية المشتقّة من كلمات الكابشن المطابقة.
 *
 * السلوك: نفس عدد الكلمات → تبديل نصّي ١:١ مع الحفاظ على التوقيتات (الأدق).
 *          عدد مختلف → إعادة بناء بتوزيع منتظم على مدى السطر.
 */
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, lineStart, lineEnd, newText } = await request.json();
    if (!projectId || newText == null || lineStart == null) {
      return NextResponse.json({ error: "مطلوب projectId و newText و lineStart" }, { status: 400 });
    }
    const dir = join(PROJECTS_ROOT, String(projectId));
    const EPS = 0.06;
    const gS = Number(lineStart);
    const gE = Number(lineEnd ?? lineStart);
    const newWords = String(newText).trim().replace(/\s+/g, " ").split(" ").filter(Boolean);
    if (!newWords.length) return NextResponse.json({ error: "النص الجديد فارغ" }, { status: 200 });
    const inG = (t) => t != null && t >= gS - EPS && t <= gE + EPS;

    // matchedOrig: [originalStart, newText] لكل كلمة استُبدلت (حالة تطابق العدد) —
    // لتحديث speech_blocks بدقّة. oMin/oMax: مدى أصلي احتياطي لحالة تغيّر العدد.
    const matchedOrig = [];
    let oMin = Infinity, oMax = -Infinity, capChanged = false;

    // ── captions.json (الطبقة المرئية) — مطابقة بوقت الإخراج ──
    try {
      const p = join(dir, "captions.json");
      const caps = JSON.parse(await readFile(p, "utf-8"));
      for (const block of caps) {
        const ws = block.words;
        if (!Array.isArray(ws) || !ws.length) continue;
        const idxs = [];
        for (let i = 0; i < ws.length; i++) if (inG(ws[i].globalStart)) idxs.push(i);
        if (!idxs.length) continue;
        const first = idxs[0], last = idxs[idxs.length - 1];
        for (const wi of idxs) {
          const w = ws[wi];
          if (w.originalStart != null) { oMin = Math.min(oMin, w.originalStart); oMax = Math.max(oMax, w.originalEnd ?? w.originalStart); }
        }
        if (newWords.length === idxs.length) {
          idxs.forEach((wi, k) => { if (ws[wi].originalStart != null) matchedOrig.push([ws[wi].originalStart, newWords[k]]); ws[wi].text = newWords[k]; });
        } else {
          const gS0 = ws[first].globalStart, gE0 = ws[last].globalEnd ?? ws[last].globalStart;
          const oS0 = ws[first].originalStart ?? 0, oE0 = ws[last].originalEnd ?? ws[last].originalStart ?? oS0;
          const gSpan = (gE0 - gS0) / newWords.length, oSpan = (oE0 - oS0) / newWords.length;
          const rebuilt = newWords.map((t, k) => ({
            text: t,
            globalStart: gS0 + k * gSpan, globalEnd: gS0 + (k + 1) * gSpan,
            originalStart: oS0 + k * oSpan, originalEnd: oS0 + (k + 1) * oSpan,
          }));
          ws.splice(first, idxs.length, ...rebuilt);
        }
        block.text = ws.map((w) => w.text || w.content || "").join(" ").replace(/\s+/g, " ").trim();
        capChanged = true;
      }
      if (capChanged) await writeFile(p, JSON.stringify(caps, null, 2));
    } catch (e) { /* captions مفقود/تالف — نكمل */ }

    if (!capChanged) return NextResponse.json({ error: "ما لقيت جملة عند هذا الموضع" }, { status: 200 });

    // ── speech_blocks.json (مصدر النص، بالوقت الأصلي) — أفضل جهد ──
    try {
      const p = join(dir, "speech_blocks.json");
      const blocks = JSON.parse(await readFile(p, "utf-8"));
      let touched = false;
      if (matchedOrig.length) {
        // تطابق العدد: مطابقة كل كلمة بوقتها الأصلي بدقّة.
        for (const block of blocks) {
          if (!Array.isArray(block.words)) continue;
          let bt = false;
          for (const w of block.words) {
            for (const [ot, nt] of matchedOrig) {
              if (Math.abs((w.start_time ?? -9) - ot) < EPS) { w.content = nt; bt = true; touched = true; break; }
            }
          }
          if (bt && typeof block.text === "string") block.text = block.words.map((w) => w.content || "").join(" ").replace(/\s+/g, " ").trim();
        }
      } else if (isFinite(oMin)) {
        // تغيّر العدد: إعادة بناء بمدى أصلي (أفضل جهد).
        for (const block of blocks) {
          const ws = block.words;
          if (!Array.isArray(ws) || !ws.length) continue;
          const idxs = [];
          for (let i = 0; i < ws.length; i++) if (ws[i].start_time != null && ws[i].start_time >= oMin - EPS && ws[i].start_time <= oMax + EPS) idxs.push(i);
          if (!idxs.length) continue;
          const first = idxs[0], last = idxs[idxs.length - 1];
          const s = ws[first].start_time, e = ws[last].end_time ?? ws[last].start_time;
          const span = (e - s) / newWords.length;
          const rebuilt = newWords.map((t, k) => ({ ...ws[first], content: t, start_time: s + k * span, end_time: s + (k + 1) * span }));
          ws.splice(first, idxs.length, ...rebuilt);
          if (typeof block.text === "string") block.text = ws.map((w) => w.content || "").join(" ").replace(/\s+/g, " ").trim();
          touched = true;
        }
      }
      if (touched) await writeFile(p, JSON.stringify(blocks, null, 2));
    } catch (e) { /* أفضل جهد */ }

    return NextResponse.json({ success: true, text: newWords.join(" ") });
  } catch (err) {
    console.error("[edit-caption-line]", err);
    return NextResponse.json({ error: "فشل تعديل الجملة" }, { status: 500 });
  }
}
