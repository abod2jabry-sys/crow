// طبقة الكابشن الموحّدة — نسخة المعاينة (iframe في المحرر).
// تُبنى من حالة القرص عند كل طلب (captions + motion_codes + final_segments +
// meta) بنفس buildCaptionParts الذي يكتب caption-layer.html في الرندر — فما
// تراه في المعاينة هو حرفياً ما يخرج في الرندر (بند ١: المصدر = نسخة المعاينة).

import { readFile } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { buildCaptionParts, buildCaptionPreviewHtml } from "@/lib/caption-layer";
import { getFontFamily, DEFAULT_FONT_ID, GOOGLE_FONTS_URL } from "@/lib/fonts";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  if (!projectId) return new Response("id مطلوب", { status: 400 });

  const projectDir = join(process.cwd(), "projects", projectId);
  if (!existsSync(projectDir)) return new Response("المشروع غير موجود", { status: 404 });

  const meta = await readFile(join(projectDir, "meta.json"), "utf-8").then(JSON.parse).catch(() => ({}));
  const captions = await readFile(join(projectDir, "captions.json"), "utf-8").then(JSON.parse).catch(() => []);
  const headlines = await readFile(join(projectDir, "headlines.json"), "utf-8").then(JSON.parse).catch(() => []);
  const motionCodes = await readFile(join(projectDir, "motion_codes.json"), "utf-8").then(JSON.parse).catch(() => []);
  const segData = await readFile(join(projectDir, "final_segments.json"), "utf-8").then(JSON.parse).catch(() => ({ segments: [] }));
  const videoInfo = await readFile(join(projectDir, "video_info.json"), "utf-8").then(JSON.parse).catch(() => ({}));
  const customFonts = await readFile(join(projectDir, "fonts.json"), "utf-8").then(JSON.parse).catch(() => []);

  const captionStyle = searchParams.get("style") || "creator";
  const hookStyle = parseInt(searchParams.get("hook") || "1", 10) || 1;
  const fontId = searchParams.get("fontId") || DEFAULT_FONT_ID;

  // بند ٤ (data-driven): نفس قاعدة الرندر حرفياً — العلم الصريح يتغلب، وإلا
  // نستدل بوجود هدلاين فعلي.
  const isOverlayMode = meta.mode === "split-broll" || meta.mode === "broll-only";
  const hookOn = meta.hookEnabled === true ? true
    : meta.hookEnabled === false ? false
    : !!(headlines && headlines[0]);
  const noHook = isOverlayMode && !hookOn;

  const segments = (segData.segments || []).filter((s) => (s.end || 0) > (s.start || 0));
  const fps = videoInfo.fps || 30;
  const totalSec = segments.reduce((s, x) => Math.max(s, x.outputEnd ?? 0), 0);

  // الخط: المرفوع من المستخدم يتغلب على خطوط Google — نفس قاعدة الرندر.
  const customFont = (customFonts || []).find((f) => f.id === fontId);
  const fontFamily = customFont
    ? `'${customFont.name.replace(/'/g, "")}', 'IBM Plex Sans Arabic', Arial, sans-serif`
    : getFontFamily(fontId);
  const customFontFaces = (customFonts || []).map((f) =>
    `@font-face { font-family: '${String(f.name).replace(/'/g, "")}'; src: url('/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(f.filename)}'); font-display: swap; }`
  ).join("\n");
  const fontsCss = `<link href="${GOOGLE_FONTS_URL}" rel="stylesheet" />\n<style>${customFontFaces}</style>`;

  const parts = buildCaptionParts({
    captions, motionCodes, segments, fps,
    captionStyle, hookStyle, noHook, fontFamily,
  });

  const html = buildCaptionPreviewHtml({
    parts, totalSec, fontsCss,
    gsapSrc: "/motion/hyperframes/lib/gsap.min.js",
  });

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
