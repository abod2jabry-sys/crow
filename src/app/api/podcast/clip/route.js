// قص مقطع + تحويل طولي 9:16 + إنشاء مشروع (P1.4 + P3).
//
// المدخل: { podcastId, clipId, mode?, action? }
//   action="editor" (افتراضي): ينشئ مشروعاً عادياً ويرجّع { projectId } →
//          العميل يروح /processing/<projectId> فيكمل المسار الحالي.
//   action="download": يرجّع ملف 9:16 مباشرة (attachment) بلا إنشاء مشروع.
//
// لو سبق وعُمل تأطير معاينة (reframe_<clipId>.json + الملف المؤطّر موجودان) —
// نستخدمه مباشرة (يحترم ضبط المستخدم لنقاط التبديل) بلا إعادة كشف/قص. وإلا
// ننفّذ التأطير من الصفر عبر الوحدة المشتركة (تنزيل/قص → كشف متكلم → 9:16).

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { chargeOrDeny } from "@/lib/charge-server";
import { getSessionUser } from "@/lib/auth";
import { mkdir, writeFile, readFile, unlink, stat } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";
import { ensureRawSegment, analyzeReframe, buildReframed, FFMPEG, run } from "@/lib/podcast-clip";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

const podcastDir = (id) => join(PROJECTS_ROOT, "podcasts", String(id));
const ALLOWED_MODES = ["ai", "split-broll", "broll-only", "split-motion"];

export async function POST(request) {
  try {
    const { podcastId, clipId, mode: reqMode, action = "editor" } = await request.json();
    if (!podcastId || !clipId) {
      return NextResponse.json({ error: "podcastId و clipId مطلوبين" }, { status: 400 });
    }
    const mode = ALLOWED_MODES.includes(reqMode) ? reqMode : "ai";
    const pdir = podcastDir(podcastId);
    const meta = JSON.parse(await readFile(join(pdir, "meta.json"), "utf-8"));
    const clips = JSON.parse(await readFile(join(pdir, "clips.json"), "utf-8"));
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return NextResponse.json({ error: "المقطع غير موجود" }, { status: 404 });

    // المقطع الطولي المؤطّر — يُبنى من segments حالة المعاينة (تحترم ضبط
    // المستخدم لنقاط التبديل)؛ وإلا نكتشف من جديد.
    const statePath = join(pdir, `reframe_${clipId}.json`);
    const reframedPath = join(pdir, `reframed_${clipId}.mp4`);

    // بناء الشورت = إعادة تأطير + معالجة ثقيلة → يُخصم على السيرفر.
    // الخصم مرّة واحدة لكل مقطع: لو الملف المؤطّر موجود أصلاً (تنزيل بعد
    // فتح بالمحرّر مثلاً) ما نخصم مرّة ثانية على نفس المقطع.
    if (!existsSync(reframedPath)) {
      const denied = chargeOrDeny(request, "podcastShort", String(podcastId));
      if (denied) return denied;
    }
    const verticalPath = reframedPath;
    const rawSeg = await ensureRawSegment(pdir, meta, clip);
    let buildOpts;
    if (existsSync(statePath)) {
      const st = JSON.parse(await readFile(statePath, "utf-8"));
      buildOpts = { srcW: st.srcW, srcH: st.srcH, segments: st.segments, mainCenterX: st.mainCenterX };
    } else {
      const a = await analyzeReframe(rawSeg);
      buildOpts = { srcW: a.srcW, srcH: a.srcH, segments: a.segments, mainCenterX: a.mainCenterX };
    }
    await buildReframed(rawSeg, reframedPath, buildOpts);
    if (!existsSync(verticalPath)) throw new Error("فشل تحضير المقطع المؤطّر");

    // ───── action=download: أرجع الملف مباشرة ─────
    if (action === "download") {
      const buf = await readFile(verticalPath);
      const ascii = ((clip.title || "clip").replace(/[^a-zA-Z0-9]+/g, "_").slice(0, 30) || "clip");
      const utf8 = encodeURIComponent(`${(clip.title || "clip").slice(0, 40)}_9x16.mp4`);
      return new NextResponse(buf, {
        headers: { "Content-Type": "video/mp4", "Content-Disposition": `attachment; filename="${ascii}_9x16.mp4"; filename*=UTF-8''${utf8}` },
      });
    }

    // ───── action=editor: إنشاء مشروع عادي (نمط upload/route.js) ─────
    const projectId = uuidv4().split("-")[0];
    const projectDir = join(PROJECTS_ROOT, projectId);
    await mkdir(projectDir, { recursive: true });
    const inputPath = join(projectDir, "input.mp4");
    await run(`"${FFMPEG}" -y -i "${verticalPath}" -c copy -movflags +faststart "${inputPath}"`)
      .catch(async () => { await run(`"${FFMPEG}" -y -i "${verticalPath}" -c:v libx264 -crf 18 -c:a aac "${inputPath}"`); });
    const st = await stat(inputPath);

    const fileName = `${(clip.title || "مقطع بودكاست").slice(0, 60)}.mp4`;
    const projMeta = {
      id: projectId,
      ownerId: getSessionUser(request)?.id || null,
      fileName,
      fileSize: st.size,
      inputPath,
      inputExt: "mp4",
      createdAt: new Date().toISOString(),
      status: "uploaded",
      currentStep: 0,
      mode,
      source: { kind: "podcast", podcastId, clipId, startSec: clip.startSec, endSec: clip.endSec, title: clip.title, hook: clip.hook },
    };
    await writeFile(join(projectDir, "meta.json"), JSON.stringify(projMeta, null, 2));

    return NextResponse.json({ projectId, fileName });
  } catch (err) {
    console.error("[podcast clip]", err);
    return serverError("podcast/clip", err);
  }
}
