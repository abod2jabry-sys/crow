// طبقة البي رول الموحّدة — نسخة المعاينة (iframe في المحرر).
// تُبنى من حالة القرص **عند كل طلب** (motion_codes + final_segments + mode)
// بنفس buildLayerParts الذي يستخدمه الرندر — فالمعاينة تعرض حرفياً ما
// سيرندره master، ولا توجد نسخة قديمة محفوظة تختلف عن الواقع.

import { PROJECTS_ROOT } from "@/lib/storage";
import { readFile } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { computeOverlayPlan } from "@/lib/overlay-timing";
import { buildLayerParts, buildTransitionParts, buildPreviewHtml } from "@/lib/broll-layer";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  if (!projectId) return new Response("id مطلوب", { status: 400 });

  const projectDir = join(PROJECTS_ROOT, projectId);
  if (!existsSync(projectDir)) return new Response("المشروع غير موجود", { status: 404 });

  const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
  const segData = await readFile(join(projectDir, "final_segments.json"), "utf-8").then(JSON.parse).catch(() => ({ segments: [] }));
  const motionCodes = await readFile(join(projectDir, "motion_codes.json"), "utf-8").then(JSON.parse).catch(() => []);
  const videoInfo = await readFile(join(projectDir, "video_info.json"), "utf-8").then(JSON.parse).catch(() => ({}));

  const segments = (segData.segments || []).filter((s) => (s.end || 0) > (s.start || 0));
  const fps = videoInfo.fps || 30;
  const allSplit = meta.mode === "split-broll";
  const totalSec = segments.reduce((s, x) => Math.max(s, x.outputEnd ?? 0), 0);

  const plan = computeOverlayPlan({ motionCodes, segments, fps, allSplit });
  const brolls = plan.brolls
    .filter((p) => p.m?.filename)
    .map((p) => ({ ...p, m: p.m }));

  // ?layer=trans → طبقة الومضات وحدها. لازم تكون مستقلة لأن الدمج (screen)
  // يُطبَّق على الـiframe نفسه في المحرّر، فيدمج مع الفيديو والبي رول تحته.
  // لو بقيت داخل طبقة البي رول لظلّ أسودها صلباً (سياق تكديس معزول).
  // muted:false للمعاينة — ما فيه master يمكسج الصوت هنا، فمشغّل الطبقة هو
  // الذي يشغّل صوت الومضة. (الرندر يبقى muted ويمكسجه master بنفس المستوى.)
  const parts = searchParams.get("layer") === "trans"
    ? buildTransitionParts({ brolls, totalSec, mediaBase: "", muted: false })
    : buildLayerParts({ projectId, brolls, totalSec, mediaBase: "" });
  const html = buildPreviewHtml({
    parts, totalSec,
    W: videoInfo.width || 1080, H: videoInfo.height || 1920,
    gsapSrc: "/motion/hyperframes/lib/gsap.min.js",
  });

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
