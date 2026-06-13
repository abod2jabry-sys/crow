// معاينة وضبط التأطير (P3.2):
//   action="preview"  : يضمن المقطع الخام → يكتشف المتكلم → يبني المؤطّر +
//                       يحفظ الحالة (reframe_<clipId>.json). يرجّع الحالة.
//   action="apply"    : يعيد بناء المؤطّر بـ segments معدّلة من المستخدم.
//   action="download" : يبني نسخة عالية الجودة ويرجّعها attachment.
// الحالة المحفوظة = مصدر الحقيقة لزر «المحرر» لاحقاً (بلا إعادة كشف).

import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { ensureRawSegment, analyzeReframe, buildReframed } from "@/lib/podcast-clip";
import { withProjectLock } from "@/lib/project-lock";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

const podcastDir = (id) => join(process.cwd(), "projects", "podcasts", String(id));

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
    const reframedName = `reframed_${clipId}.mp4`;
    const reframedPath = join(pdir, reframedName);

    // نُسلسل عمليات نفس المقطع (تنزيل/ترميز ثقيلة) تحت قفل.
    return await withProjectLock(`${podcastId}:${clipId}`, async () => {
      // ───── download HQ ─────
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
        // اسم الملف: ASCII آمن للترويسة + filename* بالعربي (RFC 5987) — الترويسات
        // لا تقبل أحرفاً فوق Latin-1.
        const ascii = ((clip.title || "clip").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 30) || "clip");
        const utf8 = encodeURIComponent(`${(clip.title || "clip").slice(0, 40)}_9x16_HQ.mp4`);
        return new NextResponse(buf, {
          headers: { "Content-Type": "video/mp4", "Content-Disposition": `attachment; filename="${ascii}_9x16_HQ.mp4"; filename*=UTF-8''${utf8}` },
        });
      }

      // ───── apply (إعادة بناء بـ segments معدّلة) ─────
      if (action === "apply") {
        const state = JSON.parse(await readFile(statePath, "utf-8"));
        const rawSeg = await ensureRawSegment(pdir, meta, clip);
        const segs = Array.isArray(editedSegments) ? editedSegments : state.segments;
        await buildReframed(rawSeg, reframedPath, { srcW: state.srcW, srcH: state.srcH, segments: segs, mainCenterX: state.mainCenterX });
        const newState = { ...state, segments: segs, reframedFile: reframedName };
        await writeFile(statePath, JSON.stringify(newState, null, 2));
        return NextResponse.json({ success: true, ...newState, clipDuration: clip.endSec - clip.startSec });
      }

      // ───── preview (افتراضي) ─────
      // لو الحالة + الملف موجودان، نرجّعهما بلا إعادة عمل.
      if (existsSync(statePath) && existsSync(reframedPath)) {
        const state = JSON.parse(await readFile(statePath, "utf-8"));
        return NextResponse.json({ success: true, ...state, clipDuration: clip.endSec - clip.startSec, cached: true });
      }
      const rawSeg = await ensureRawSegment(pdir, meta, clip);
      const a = await analyzeReframe(rawSeg);
      await buildReframed(rawSeg, reframedPath, { srcW: a.srcW, srcH: a.srcH, segments: a.segments, mainCenterX: a.mainCenterX });
      const state = {
        srcW: a.srcW, srcH: a.srcH, faces: a.faces, segments: a.segments,
        mainCenterX: a.mainCenterX, reframedFile: reframedName,
      };
      await writeFile(statePath, JSON.stringify(state, null, 2));
      return NextResponse.json({ success: true, ...state, clipDuration: clip.endSec - clip.startSec });
    });
  } catch (err) {
    console.error("[podcast reframe]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
