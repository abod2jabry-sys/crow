// معاينة وضبط التأطير (P3/P4):
//   action="preview"  : يضمن المقطع الخام (الأفقي) → يكتشف المتكلم/الكتات →
//                       يحفظ الحالة. **لا يعيد الترميز** — المعاينة في المتصفح
//                       عبر CSS على المقطع الأفقي (لحظية، تحكم سريع).
//   action="apply"    : يحفظ segments المعدّلة فقط (لحظي، بلا ترميز).
//   action="download" : يبني نسخة عالية الجودة من segments الحالية ويرجّعها.
// الحالة المحفوظة (reframe_<clipId>.json) = مصدر الحقيقة لزر «المحرر»/التحميل.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { join, basename } from "path";
import { ensureRawSegment, analyzeReframe, buildReframed } from "@/lib/podcast-clip";
import { withProjectLock } from "@/lib/project-lock";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

const podcastDir = (id) => join(PROJECTS_ROOT, "podcasts", String(id));

async function loadClip(pdir, clipId) {
  const clips = JSON.parse(await readFile(join(pdir, "clips.json"), "utf-8"));
  const clip = clips.find((c) => c.id === clipId);
  if (!clip) throw new Error("المقطع غير موجود");
  return clip;
}

export async function POST(request) {
  try {
    const { podcastId, clipId, action = "preview", segments: editedSegments } = await request.json();
    if (!podcastId || !clipId) return NextResponse.json({ error: "podcastId و clipId مطلوبين" }, { status: 400 });

    const pdir = podcastDir(podcastId);
    if (!existsSync(pdir)) return NextResponse.json({ error: "البودكاست غير موجود" }, { status: 404 });
    const meta = JSON.parse(await readFile(join(pdir, "meta.json"), "utf-8"));
    const clip = await loadClip(pdir, clipId);
    const statePath = join(pdir, `reframe_${clipId}.json`);
    const clipDuration = +(clip.endSec - clip.startSec).toFixed(2);

    return await withProjectLock(`${podcastId}:${clipId}`, async () => {
      // ───── apply: حفظ segments المعدّلة فقط (لحظي) ─────
      if (action === "apply") {
        const state = JSON.parse(await readFile(statePath, "utf-8"));
        state.segments = Array.isArray(editedSegments) ? editedSegments : state.segments;
        await writeFile(statePath, JSON.stringify(state, null, 2));
        return NextResponse.json({ success: true, ...state, clipDuration });
      }

      // ───── download HQ (يبني من segments الحالية) ─────
      if (action === "download") {
        let state = null;
        try { state = JSON.parse(await readFile(statePath, "utf-8")); } catch {}
        const rawSeg = await ensureRawSegment(pdir, meta, clip);
        if (!state) {
          const a = await analyzeReframe(rawSeg);
          state = { srcW: a.srcW, srcH: a.srcH, faces: a.faces, segments: a.segments, mainCenterX: a.mainCenterX };
        }
        const hqPath = join(pdir, `hq_${clipId}.mp4`);
        await buildReframed(rawSeg, hqPath, { ...state, hq: true });
        const buf = await readFile(hqPath);
        const ascii = ((clip.title || "clip").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 30) || "clip");
        const utf8 = encodeURIComponent(`${(clip.title || "clip").slice(0, 40)}_9x16_HQ.mp4`);
        return new NextResponse(buf, {
          headers: { "Content-Type": "video/mp4", "Content-Disposition": `attachment; filename="${ascii}_9x16_HQ.mp4"; filename*=UTF-8''${utf8}` },
        });
      }

      // ───── preview: يضمن الخام + يكتشف + يحفظ الحالة (بلا ترميز) ─────
      if (existsSync(statePath)) {
        const state = JSON.parse(await readFile(statePath, "utf-8"));
        // تأكد أن المقطع الخام موجود للمعاينة (قد يكون حُذف).
        const rawName = state.rawFile || `seg_${clipId}.mp4`;
        if (!existsSync(join(pdir, rawName))) { try { await ensureRawSegment(pdir, meta, clip); } catch {} }
        return NextResponse.json({ success: true, ...state, rawFile: rawName, clipDuration, cached: true });
      }
      const rawSeg = await ensureRawSegment(pdir, meta, clip);
      const a = await analyzeReframe(rawSeg);
      const state = {
        srcW: a.srcW, srcH: a.srcH, faces: a.faces, segments: a.segments,
        mainCenterX: a.mainCenterX, rawFile: basename(rawSeg),
      };
      await writeFile(statePath, JSON.stringify(state, null, 2));
      return NextResponse.json({ success: true, ...state, clipDuration });
    });
  } catch (err) {
    console.error("[podcast reframe]", err);
    return serverError("podcast/reframe", err);
  }
}
