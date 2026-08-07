// Phase 3: HyperFrames-native render path. Replaces the Remotion CLI as
// the export engine. The flow:
//   1. ffmpeg concatenates kept segments → projects/<id>/cut.mp4
//   2. Generate projects/<id>/hyperframes/master.html — a full HyperFrames
//      composition that references cut.mp4 + each AI-designed motion HTML
//      + caption/headline/broll DOM overlays + audio.
//   3. Run `npx hyperframes render` on master.html → final_output.mp4
//
// The render.sh script that the export panel polls is written here so the
// existing UI works without changes — only the npx command swaps.

import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { mkdir, readFile, writeFile, unlink, stat } from "fs/promises";
import { join } from "path";
import { exec, spawn } from "child_process";
import { PROJECTS_ROOT } from "@/lib/storage";
import { enqueueRender, withBuildSlot, activeRender, RENDER_WORKERS } from "@/lib/render-queue";
import { computeOverlayPlan, computeSplitRuns } from "@/lib/overlay-timing";
import { buildLayerParts, buildTransitionParts, buildSubCompositionHtml, computeTransitionPlan, TRANSITION_BLEND, TRANSITION_VOLUME, SPLIT_TOP_PCT, SPLIT_TOP_SHIFT_PCT } from "@/lib/broll-layer";
import { buildCaptionParts, buildCaptionSubCompositionHtml, computeHookHits, hookWordCount } from "@/lib/caption-layer";
import { HANDOFF_TIMING, HANDOFF_ZOOM_IN_LEAD, HANDOFF_SLIDE_PCT, HANDOFF_SCALE } from "@/lib/motion-handoff";
import { FONTS, getFontFamily, DEFAULT_FONT_ID, GOOGLE_FONTS_URL } from "@/lib/fonts";
import { ACCUM, stretchEmph, buildHookLines, mergeFirstSentence } from "@/lib/accum-hook";
import { sfxUrl, SFX_LIBRARY, iconWhooshTimes, captionTickDef } from "@/lib/sfx-library";
import { motionSignature } from "@/app/api/project/prebuild-motion-video/route";
import { generateTopMotion } from "@/lib/topmotion";
import { renderToken } from "@/lib/internal-key";
// كان مستخدماً في السطر ~849 بلا استيراد ⇒ ReferenceError يفشّل **كل تصدير**.
// المعاينة والتصدير لازم يقرآن نفس المسار (يحترم زر «الصوت المحسّن»)، وإلا
// صدّرنا الصوت الخام بينما المستخدم يسمع المحسّن في المعاينة.
import { activeInputPath } from "@/lib/enhanced-audio";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

function runCmd(cmd, opts = {}) {
  return new Promise((resolve) => {
    exec(cmd, { maxBuffer: 50 * 1024 * 1024, env: ENV, ...opts }, (err, stdout, stderr) => {
      resolve({ stdout, stderr, error: err });
    });
  });
}

// Step A — concatenate kept segments into a single MP4 with frame-accurate
// cuts. ffmpeg's concat demuxer does this without re-encoding when all
// inputs share the same codec — but our segments come from a single file
// so we re-encode the whole timeline to enforce uniform timing.
async function concatSegments(projectDir, inputPath, segments, videoInfo) {
  const concatList = join(projectDir, "concat_list.txt");
  const cutPath = join(projectDir, "cut.mp4");
  // Generate one trimmed clip per segment then concat. This is simpler and
  // safer than a single ffmpeg with -filter_complex over many segments.
  const partPaths = [];
  // Pre-roll seek: jump to a keyframe ~0.5s BEFORE the cut, then let ffmpeg
  // decode forward to the precise -ss time after -i. This is the textbook
  // ffmpeg pattern for sample-accurate cuts that still benefits from fast
  // keyframe-aligned input seeks.
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const part = join(projectDir, `cut_part_${i}.mp4`);
    partPaths.push(part);
    const dur = (s.end - s.start).toFixed(3);
    const preRoll = Math.max(0, s.start - 0.5).toFixed(3);
    const fineSeek = (s.start - parseFloat(preRoll)).toFixed(3);
    // -ss preRoll  : fast keyframe seek before -i
    // -ss fineSeek : sample-accurate trim after -i
    // -t dur       : duration on output
    // Re-encode video + audio with constant frame rate and matching
    // sample rate so the concat demuxer can stitch parts losslessly.
    // fps التصدير = fps المصدر بسقف 30 (مصدر 24 يبقى 24)، وأبعاد الإخراج
    // Full HD فتُبنى أجزاء القص أصلاً بالمقاس النهائي بدل ترك التصغير للرندر
    // (أسرع بكثير: كروم كان يرسم إطارات 4K لكل فريم).
    const fps = exportFps(videoInfo.fps);
    const { W: outW, H: outH } = exportDims(videoInfo.width, videoInfo.height);
    const scaleArg = `,scale=${outW}:${outH}:flags=bicubic`;
    // -map 0:v:0 -map 0:a:0 → explicit first video + first audio. The
    // user's iPhone .mov inputs ship with 3-4 audio streams (one stereo
    // mic track + multi-channel metadata). Without explicit mapping
    // ffmpeg sometimes picks the wrong one and the rendered audio
    // sounds wrong / out-of-sync with the original.
    // -preset medium (كان slow): ‎-preset‎ يتحكّم بوقت الضغط وحجم الملف فقط —
    // الجودة محكومة بـ‎-crf 14‎ وحده. قياس فعلي على فيديو ٣٠ث: slow=8.6ث/21.6م
    // مقابل medium=6.3ث/22.4م ⇒ أسرع ٢٧٪ مقابل ملف أكبر ٤٪ بنفس الوضوح تماماً.
    const cmd = `ffmpeg -y -ss ${preRoll} -i "${inputPath}" -ss ${fineSeek} -t ${dur} -map 0:v:0 -map 0:a:0 -r ${fps} -vf "fps=${fps}${scaleArg}" -c:v libx264 -preset medium -crf 14 -c:a aac -b:a 192k -ar 48000 -ac 2 -movflags +faststart "${part}"`;
    const r = await runCmd(cmd);
    if (r.error) throw new Error(`ffmpeg part ${i} failed: ${r.stderr?.slice(-400)}`);
  }
  const list = partPaths.map(p => `file '${p}'`).join("\n");
  await writeFile(concatList, list);
  // -fflags +genpts ensures monotonic timestamps after concat. Re-encode
  // is intentional here too — copying often produces non-monotonic
  // timestamps when parts come from accurate-seek input.
  const fps = exportFps(videoInfo.fps);
  const concatCmd = `ffmpeg -y -fflags +genpts -f concat -safe 0 -i "${concatList}" -r ${fps} -c:v libx264 -preset medium -crf 14 -c:a aac -b:a 192k -ar 48000 -ac 2 -movflags +faststart "${cutPath}"`;
  const r = await runCmd(concatCmd);
  if (r.error) throw new Error(`ffmpeg concat failed: ${r.stderr?.slice(-400)}`);
  // Cleanup parts + list
  await Promise.all(partPaths.map(p => unlink(p).catch(() => {})));
  await unlink(concatList).catch(() => {});
  return cutPath;
}

// بند ١: تقسيم الكابشن لأسطر فرعية صار في src/lib/caption-layer.js (مصدر واحد
// مع المعاينة) — حُذفت النسخة المكررة من هنا (splitIntoSubLines + clampNoOverlap).

const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));

// ───── مواصفات التصدير: Full HD، والفريمات بسقف 30 ─────
//
// قبل هذا كان التصدير **يتبع المصدر**: `videoInfo.width/height/fps` كما هي.
// فيديو الجوّال 4K@24 كان يصدّر 4K@24 — يرندر ٤ أضعاف البكسلات بلا فائدة
// (المنصّات تعرض 1080p) وينتج ملفاً ضخماً.
//
// المخرَج الآن: الجانب الأقصر 1080 مع الحفاظ على النسبة (طولي 1080×1920،
// أفقي 1920×1080).
//
// الفريمات: **سقف** 30 لا إجبار. مصدر 24 يبقى 24 — رفعه لـ30 يكرّر إطارات
// (كل خامس إطار مضاعف) فيكبر الملف ويظهر تقطيع خفيف في الحركة بلا أي كسب.
// مصدر 60 ينزل لـ30 لأن المنصّات ما تستفيد من الزائد.
const EXPORT_FPS_CAP = 30;
const EXPORT_SHORT_SIDE = 1080;

/** فريمات التصدير: fps المصدر بسقف 30 (وبحد أدنى معقول لو المصدر مكسور). */
export function exportFps(srcFps) {
  const f = Number(srcFps);
  if (!Number.isFinite(f) || f <= 0) return EXPORT_FPS_CAP;
  return Math.min(Math.round(f * 1000) / 1000, EXPORT_FPS_CAP);
}

/** أبعاد التصدير النهائية من أبعاد المصدر (أرقام زوجية يتطلّبها libx264). */
export function exportDims(srcW, srcH) {
  const w = Number(srcW) || 1080;
  const h = Number(srcH) || 1920;
  const short = Math.min(w, h);
  // ما نكبّر مصدراً أصغر من 1080 — التكبير يضيف حجماً بلا تفاصيل.
  const scale = short > EXPORT_SHORT_SIDE ? EXPORT_SHORT_SIDE / short : 1;
  const even = (n) => Math.max(2, Math.round(n * scale / 2) * 2);
  return { W: even(w), H: even(h) };
}

// Step B — generate master.html: a HyperFrames composition gluing cut.mp4
// + AI motion iframes + caption/headline/broll overlays + audio.
function buildMasterHtml({ projectId, totalSec, videoInfo, motionsPlan, brollsPlan, captions, headlines, headlineStyle, baseUrl, audioTracks, fontId, customFonts, captionStyle, hookStyle = 1, headlineYPosition = 0, headlineXPosition = 0, headlineScale = 1, icons = [], noHook = false, allSplit = false, logoUrl = null, logoPosition = "top-left", colorSettings = null, effectsSettings = null, backgroundOverlay = null, hook5 = null, hook6 = null, splitDropPct = 0.25, topMotion = null, captionTickTimes = [], captionTick = false, captionBlend = "" }) {
  // لوحة الرسم = أبعاد التصدير الثابتة (Full HD)، لا أبعاد المصدر.
  // كل الطبقات نسبية (% وcqh) فالتغيير آمن ولا يزيح شيئاً.
  const { W, H } = exportDims(videoInfo.width, videoInfo.height);
  // Resolve user-selected font. Custom uploaded fonts win over built-in
  // Google Fonts: when the user has uploaded a font it should be the one
  // applied to caption + headline everywhere.
  const customFont = (customFonts || []).find((f) => f.id === fontId);
  const fontFamily = customFont
    ? `'${customFont.name.replace(/'/g, "")}', 'IBM Plex Sans Arabic', Arial, sans-serif`
    : getFontFamily(fontId || DEFAULT_FONT_ID);
  // @font-face entries for custom uploads — load each from /api/video so the
  // headless Chromium fetches them through our existing project file route.
  const customFontFaces = (customFonts || []).map((f) => `@font-face { font-family: '${f.name.replace(/'/g, "")}'; src: url('${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(f.filename)}'); font-display: swap; }`).join("\n");

  // ───── لوقو + ألوان + إفكتات (إصلاح فجوة الرندر — كانت معاينة فقط) ─────
  // نفس صيغ VideoPlayer.jsx حرفياً (القاعدة الذهبية: المعاينة == الرندر).
  const cs = colorSettings || {};
  const fx = effectsSettings || {};
  // فلتر الألوان يُطبَّق على #cut نفسه (مثل المعاينة: على فيديو المتحدث فقط،
  // لا على لقطات البي رول/الكابشن — كل طبقة فوقه مستقلة).
  const cutFilter = [
    (cs.brightness ?? 100) !== 100 && `brightness(${(cs.brightness ?? 100) / 100})`,
    (cs.contrast ?? 100) !== 100 && `contrast(${(cs.contrast ?? 100) / 100})`,
    (cs.saturation ?? 100) !== 100 && `saturate(${(cs.saturation ?? 100) / 100})`,
    (cs.temperature ?? 0) !== 0 && `hue-rotate(${(cs.temperature ?? 0) * 0.6}deg)`,
    (cs.tint ?? 0) !== 0 && `hue-rotate(${(cs.tint ?? 0) * -0.3}deg)`,
    (cs.vibrance ?? 100) !== 100 && `saturate(${((cs.vibrance ?? 100) / 100) * 0.5 + 0.5})`,
    (cs.blur ?? 0) > 0 && `blur(${cs.blur * 0.3}px)`,
  ].filter(Boolean).join(" ");
  const cutFilterStyle = cutFilter ? `filter:${cutFilter};` : "";

  const effectsBlocks = [];
  const effectsAnims = [];
  const fullWin = `data-start="0" data-duration="${totalSec.toFixed(3)}"`;

  // بلور الخلفية: backdrop-filter لا يُرندر بثبات في HF (نفس درس cut-edge) —
  // نسخة مكررة من cut.mp4 مبلورة وممسوكة بقناع يكشف الأطراف فقط، فوق #cut
  // وتحت كل الطبقات. نفس قناع المعاينة (منطقة واضحة بالمنتصف).
  if (fx.bgBlur) {
    const clear = fx.clearZoneSize || 60;
    const blurMask = `radial-gradient(ellipse ${clear}% ${clear + 15}% at 50% 40%, transparent 70%, black 100%)`;
    effectsBlocks.push(`<video id="fx-bgblur" class="clip" ${fullWin} data-track-index="6" muted playsinline src="${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:2;pointer-events:none;filter:blur(${fx.blurAmount || 8}px) ${cutFilter};-webkit-mask-image:${blurMask};mask-image:${blurMask};"></video>`);
  }
  // تدرّج الخلفية (PNG بألفا فوق الفيديو) — نفس ترتيب المعاينة z2.
  if (backgroundOverlay?.enabled && backgroundOverlay.gradientId) {
    effectsBlocks.push(`<img id="fx-bg" class="clip" ${fullWin} data-track-index="7" src="${baseUrl}/backgrounds/${encodeURIComponent(backgroundOverlay.gradientId)}.png" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:2;pointer-events:none;" />`);
  }
  // فينيت + جرين — نفس قيم المعاينة (vignette/100 و grain/200).
  const vignetteOpacity = (cs.vignette ?? 0) / 100;
  if (vignetteOpacity > 0) {
    effectsBlocks.push(`<div id="fx-vignette" class="clip" ${fullWin} data-track-index="8" style="position:absolute;inset:0;z-index:3;pointer-events:none;background:radial-gradient(ellipse at center, transparent 40%, rgba(0,0,0,${vignetteOpacity.toFixed(3)}) 100%);"></div>`);
  }
  const grainOpacity = (cs.grain ?? 0) / 200;
  if (grainOpacity > 0) {
    effectsBlocks.push(`<div id="fx-grain" class="clip fx-grain" ${fullWin} data-track-index="8" style="position:absolute;inset:0;z-index:3;pointer-events:none;opacity:${grainOpacity.toFixed(3)};mix-blend-mode:overlay;"></div>`);
  }
  // Auto Zoom: تكبير متناوب كل zoomSpeed ثانية (موجة مربعة بانتقال 0.5ث) —
  // نفس قاعدة المعاينة Math.floor(t/speed)%2===0 → intensity. يُطبّق على #cut.
  if (fx.autoZoom) {
    const speed = Math.max(0.5, fx.zoomSpeed || 3);
    const intensity = fx.zoomIntensity || 1.2;
    effectsAnims.push(`tl.set("#cut", { scale: ${intensity}, transformOrigin: "center 35%" }, 0);`);
    for (let k = 1; k * speed < totalSec; k++) {
      const target = k % 2 === 0 ? intensity : 1;
      effectsAnims.push(`tl.to("#cut", { scale: ${target}, duration: 0.5, ease: "power1.out" }, ${(k * speed).toFixed(3)});`);
    }
  }
  // اللوقو — أعلى الطبقات (مثل المعاينة z12 فوق الكابشن). روابط blob: محلية
  // للمتصفح ولا يمكن للرندر جلبها — تُتجاهل (المعاينة تحذر المستخدم أصلاً).
  let logoBlock = "";
  if (logoUrl && !String(logoUrl).startsWith("blob:")) {
    const src = /^https?:/.test(logoUrl) ? logoUrl : `${baseUrl}${logoUrl}`;
    const pos = logoPosition === "top-right" ? "top:14px;right:14px;" : "top:14px;left:14px;";
    logoBlock = `<img id="logo" class="clip" ${fullWin} data-track-index="9" src="${src}" alt="" style="position:absolute;${pos}width:8%;max-width:120px;height:auto;opacity:0.85;z-index:28;pointer-events:none;" />`;
  }

  // ───── Motion clips ─────
  const motionBlocks = motionsPlan
    .filter(m => m.htmlPath)
    .map((m, i) => {
      // ───── مسار الموشن المدموج مسبقاً ─────
      // القوالب ذات الفيديو المدموج (circle-reveal-split) لا يمكن رندرها داخل
      // iframe بدقّة: مسار فكّ الإطارات إلى PNG في المحرّك يمسح المستند الأعلى
      // فقط، فالفيديو داخل الـiframe يظل على بحث حيّ بلا انتظار ⇒ إطارات سوداء
      // متقطّعة. prebuild-motion-video يرندره مسبقاً إلى mp4 مسطّح (بتحميل
      // القالب كمستند رئيسي بلا iframe) فيصير هنا لقطة فيديو عادية يديرها
      // المحرّك بمسار الـPNG ⇒ إطارات مضمونة.
      // البصمة تحرس الطزاجة: أي تعديل على نصوص الموشن يغيّرها فيُعاد البناء.
      // وإن غاب الملف أو قدُمت بصمته ⇒ نرجع للـiframe (سلوك اليوم) بلا كسر شيء.
      if (m.compositeFile && m.compositeSig && m.compositeSig === motionSignature(m, m.startSec, m.endSec)) {
        const dur = Number(m.compositeDur) || (m.endSec - m.startSec);
        const csrc = `${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(m.compositeFile)}&v=${encodeURIComponent(m.compositeSig)}`;
        return `<video id="motion-${i}" class="clip" data-start="${m.startSec.toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="2" data-volume="0" muted playsinline src="${csrc}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:30;pointer-events:none;"></video>`;
      }
      // كاسر الكاش (v=): /api/video يرد بـ`Cache-Control: public, max-age=3600`،
      // فبدونه يحمّل متصفح الرندر نسخة HTML قديمة من الكاش بعد أي تعديل على
      // الموشن (تحرير كلمة، إعادة بناء) — فيخرج الفيديو بمحتوى/توقيت غير الذي
      // في المعاينة. المعاينة تستعمل نفس المفتاح (htmlGeneratedAt) في
      // HyperframesMotionOverlay، وكان الرندر وحده بلا كاسر ⇒ المعاينة != الرندر.
      let src = `${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(m.htmlPath)}&v=${m.htmlGeneratedAt || 0}`;
      // Stage B (sceneVideo, e.g. circle-reveal-split): feed the embedded speaker
      // video the rendered cut.mp4 + the output time aligned to this motion's
      // start, and exact=1 so the shim seeks it frame-accurately during render.
      if (m.sceneVideo) {
        const embedSrc = `${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4`;
        src += `&embedSrc=${encodeURIComponent(embedSrc)}&embedBase=${m.startSec.toFixed(3)}&exact=1`;
      } else if (m.bgVideo) {
        // قالب فيه فيديو خلفية خاص (gold-price): exact=1 يجعل الـ shim يضبط
        // currentTime فريم-بفريم (دقّة فريمية في الرندر). مصدره داخل القالب.
        src += `&exact=1`;
      }
      return `<div id="motion-${i}" class="clip clip-motion" data-start="${m.startSec.toFixed(3)}" data-duration="${(m.endSec - m.startSec).toFixed(3)}" data-track-index="2" style="position:absolute;inset:0;z-index:30;">
  <iframe id="motion-${i}-iframe" src="${src}" style="position:absolute;inset:0;width:100%;height:100%;border:none;background:transparent;" sandbox="allow-scripts allow-same-origin"></iframe>
</div>`;
    }).join("\n");

  // ───── الموشن العلوي المتواصل (نمط «سبلت موشن») ─────
  // iframe واحد يغطي النصف العلوي 0 → النهاية، مصدره topmotion.html — نفس
  // الملف الذي تعرضه المعاينة (LiveTopMotionOverlay)، ويُقاد بنفس جسر
  // __HF_MOTION_API عبر driveMotionIframes (يُضاف لقائمة الدرايفرز أدناه).
  const topMotionBlock = topMotion?.htmlPath
    ? `<div id="topmotion" class="clip" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="2" style="position:absolute;top:-${SPLIT_TOP_SHIFT_PCT}%;left:0;right:0;height:${SPLIT_TOP_PCT}%;overflow:hidden;z-index:20;">
  <iframe id="topmotion-iframe" src="${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(topMotion.htmlPath)}" style="position:absolute;inset:0;width:100%;height:100%;border:none;background:transparent;" sandbox="allow-scripts allow-same-origin"></iframe>
</div>`
    : "";

  // ───── طبقة البي رول/السبلت الموحّدة ─────
  // كل مرئيات البي رول/السبلت + ومضات الترانزيشن تعيش في sub-composition
  // واحدة (broll-layer.html) يبنيها src/lib/broll-layer.js — **نفس الملف**
  // الذي تعرضه معاينة المحرر في iframe (طلب المستخدم: "اللقطات بنفس طريقة
  // الموشن"). المحرك يحمّلها عبر data-composition-src ويضبط فيديوهاتها
  // فريم-بفريم كـ clips من الدرجة الأولى — بدل <video autoplay loop> داخل
  // div مؤقّت (مخالف لقواعد HF، وكان يجعل لقطات الرندر تختلف عن المعاينة).
  const FADE_SEC = 0.18;
  const hasBrollMedia = (brollsPlan || []).some((b) => b.m?.filename);
  const brollLayerBlock = hasBrollMedia
    ? `<div id="broll-layer-host" data-composition-id="broll-layer" data-composition-src="broll-layer.html" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="1" style="position:absolute;inset:0;z-index:20;"></div>`
    : "";
  // ومضات الترانزيشن في **تركيبة مستقلة** فوق البي رول، والدمج على هذا المضيف
  // نفسه لا على الفيديو داخله: mix-blend-mode لا يتجاوز سياق التكديس، فوضعُه
  // داخل broll-layer (z-index:20) كان يجعل أسود الومضة يُرسم صلباً فوق المشهد
  // بدل أن يختفي. نفس علّة الـiframe في المعاينة — وأُصلحت في الجهتين معاً.
  const transLayerBlock = hasBrollMedia
    // data-track-index=10 (لا 1): المضيفان لا يتشاركان رقم مسار — رقم واحد
    // لتركيبتين يجعل المحرك يخلط بينهما عند الجدولة.
    ? `<div id="trans-layer-host" data-composition-id="trans-layer" data-composition-src="trans-layer.html" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="10" style="position:absolute;inset:0;z-index:21;mix-blend-mode:${TRANSITION_BLEND};"></div>`
    : "";
  // صوت الترانزيشن يُمكسج من master (HF يدمج <audio> أعلى مستوى) — التوقيت من
  // نفس computeTransitionPlan الذي يرسم الومضات داخل الطبقة (مصدر واحد).
  const transitionsHtml = computeTransitionPlan(brollsPlan, totalSec)
    .filter((t) => t.kind === "video")
    .map((t) => [
      `<audio data-start="${t.entryStart.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="24" data-volume="${TRANSITION_VOLUME}" src="${baseUrl}${t.file}"></audio>`,
      `<audio data-start="${t.exitStart.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="24" data-volume="${TRANSITION_VOLUME}" src="${baseUrl}${t.file}"></audio>`,
    ].join("\n")).join("\n");

  // ───── User-uploaded audio tracks (sfx/music) ─────
  const audioBlocks = (audioTracks || [])
    .filter(t => t.filename)
    .map((t, i) => {
      // Library tracks (auto-SFX) ship with the app; user uploads go via
      // the per-project audiotrack route.
      const src = t.library
        ? sfxUrl(t.filename, baseUrl)
        : `${baseUrl}/api/video?id=${projectId}&type=audiotrack&filename=${encodeURIComponent(t.filename)}`;
      const start = (t.startTime || 0).toFixed(3);
      const dur = (t.duration || 5).toFixed(3);
      const vol = (t.volume != null ? t.volume : 0.5);
      return `<audio id="sfx-${i}" data-start="${start}" data-duration="${dur}" data-track-index="5" data-volume="${vol}" src="${src}"></audio>`;
    }).join("\n");

  // ───── Captions ─────
  // بند ١: كل أنماط الكابشن القياسية (creator · hook لوك 1/2 · wordbyword ·
  // netflix · dialogue) تُبنى في caption-layer.html — **نفس buildCaptionParts**
  // الذي تعرضه معاينة المحرر في iframe (src/lib/caption-layer.js)، يدمجها
  // المحرك كـ sub-composition عبر data-composition-src. يبقى في master فقط:
  // هوك لوك ٣ (كلمات الشاشة السوداء)، الهوك المتراكم (لوك ٤)، critical
  // moments، الهدلاين، وأصوات hit (الصوت يُمكسج من master — مصدر توقيت واحد).
  // الدمج على المضيف — mix-blend-mode لا يعبر حدود الـsub-composition.
  const capBlendCss = (captionBlend && captionStyle !== "highlight" && captionStyle !== "netflix")
    ? `mix-blend-mode:${captionBlend};` : "";
  const captionBlocks = [];
  const captionAnims = [];
  let capCounter = 0;

  const captionLayerBlock = (captions && captions.length)
    ? `<div id="caption-layer-host" data-composition-id="caption-layer" data-composition-src="caption-layer.html" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="1" style="position:absolute;inset:0;z-index:24;${capBlendCss}"></div>`
    : "";

  // أصوات hit لكلمات الهوك (لوك 1/2) — التوقيت من نفس مصدر مرئيات الطبقة.
  computeHookHits({ captions, noHook, hookStyle, captionStyle }).forEach((t) => {
    captionBlocks.push(`<audio data-start="${t.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.50" src="${sfxUrl("hit.wav", baseUrl)}"></audio>`);
  });

  // تك الكابشن (خيار الإعدادات): الأوقات من buildCaptionParts نفسها — أي من
  // نفس الحلقة التي رسمت الكلمة/السطر ⇒ الصوت مع الظهور تماماً، ومطابق للمعاينة.
  {
    // الصوت المختار من الإعدادات (٣ خيارات) لا الافتراضي الثابت.
    const tickDef = captionTickDef(captionTick) || SFX_LIBRARY.captionTick;
    const tickSrc = sfxUrl(tickDef.file, baseUrl);
    (captionTickTimes || []).forEach((t) => {
      captionBlocks.push(`<audio data-start="${t.toFixed(3)}" data-duration="${tickDef.duration}" data-track-index="25" data-volume="${tickDef.volume}" src="${tickSrc}"></audio>`);
    });
  }

  // هوك لوك ٣: كلمات وسط الشاشة + صوت لكل كلمة (أوفرلاي خاص — خارج الطبقة
  // الموحّدة، يُترك كما هو بقرار الخطة). أول ٧ كلمات فقط.
  if (!noHook && hookStyle === 3 && captionStyle !== "dialogue" && captions && captions[0]) {
    const hookWords = (captions[0].words || []).slice(0, hookWordCount(captions[0].words));
    hookWords.forEach((w, wi) => {
      const next = hookWords[wi + 1];
      const start = w.globalStart ?? captions[0].startTime;
      // آخر كلمة تبقى ظاهرة خلال ذيل الـfade (+0.25) فتنتهي الكلمات مع نهاية الشاشة.
      const end = next ? (next.globalStart ?? w.globalEnd) : ((w.globalEnd ?? captions[0].endTime) + 0.25);
      if (start == null || end == null || end <= start) return;
      const id = `cap-hook3-${capCounter++}`;
      const wid = `${id}-w`;
      captionBlocks.push(`<div id="${id}" class="clip cap-hook3" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="4" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;direction:rtl;z-index:26;">
  <span id="${wid}" style="display:inline-block;font-size:134px;font-weight:900;color:#fff;text-shadow:0 4px 24px rgba(0,0,0,0.9),0 2px 8px rgba(0,0,0,0.7);font-family:${fontFamily};white-space:nowrap;">${escapeHtml(w.text || w.content)}</span>
</div>`);
      captionAnims.push(`tl.fromTo("#${wid}", { scale: 0.8, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.14, ease: "power2.out", immediateRender: false }, ${start.toFixed(3)});`);
      // ف١٤: صوت (hit) مع كل كلمة في هوك الشاشة السوداء.
      captionBlocks.push(`<audio data-start="${start.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.50" src="${sfxUrl("hit.wav", baseUrl)}"></audio>`);
    });
  }

  // بند ١: حُذف بناء dialogue/hook(1-2)/wordbyword/netflix/creator من هنا —
  // كله في caption-layer.html (مصدر واحد مع المعاينة).

  // م١٢ اللوك ٣: شاشة سوداء شفافة 45% فوق الفيديو طوال نافذة الهوك (أول ٧
  // كلمات) ثم تختفي. تُضاف مرة واحدة مع fade-in/out.
  if (!noHook && hookStyle === 3 && captions && captions[0] && (captions[0].words || []).length) {
    const ws = (captions[0].words || []).slice(0, hookWordCount(captions[0].words));
    const hs = ws[0].globalStart ?? captions[0].startTime ?? 0;
    const he = (ws[ws.length - 1].globalEnd ?? captions[0].endTime ?? hs + 1);
    const FADE = 0.25;
    captionBlocks.push(`<div id="hook3-screen" class="clip" data-start="${Math.max(0, hs - FADE).toFixed(3)}" data-duration="${(he - hs + 2 * FADE).toFixed(3)}" data-track-index="2" style="position:absolute;inset:0;background:#000;opacity:0;z-index:25;"></div>`);
    captionAnims.push(`tl.fromTo("#hook3-screen", { opacity: 0 }, { opacity: 0.60, duration: ${FADE}, ease: "power1.out", immediateRender: false }, ${hs.toFixed(3)});`);
    // ك٥: الرايزر يأتي من auto-sfx (audio_tracks) لكل الهوكات — لا نكرّره هنا.
    captionAnims.push(`tl.to("#hook3-screen", { opacity: 0, duration: ${FADE}, ease: "power1.in", immediateRender: false }, ${he.toFixed(3)});`);
  }

  // م١٦: Critical Moment — black screen (0.85) + word-by-word (180px) + hit2 per
  // word, for motions flagged `critical`. Words + timing come from the caption
  // timestamps inside the motion window — identical to LiveCriticalMomentOverlay
  // so preview == render. Each word div carries its own data-start window, so HF
  // shows exactly one word at a time (no manual hide needed).
  {
    const allWords = [];
    for (const cap of (captions || [])) {
      for (const w of (cap.words || [])) {
        const outStart = w.globalStart ?? w.startTime ?? cap.startTime;
        const outEnd = w.globalEnd ?? w.endTime ?? cap.endTime;
        if (outStart == null) continue;
        allWords.push({ content: w.text || w.content, outStart, outEnd });
      }
    }
    allWords.sort((a, b) => a.outStart - b.outStart);
    (motionsPlan || []).filter((m) => m.critical).forEach((m, mi) => {
      const ws = allWords
        .filter((w) => w.content && w.outStart >= m.startSec - 0.05 && w.outStart < m.endSec)
        .slice(0, 7);
      if (!ws.length) return;
      const cs = ws[0].outStart;
      const ce = ws[ws.length - 1].outEnd;
      const FADE_IN = 0.25, FADE_OUT = 0.20;
      captionBlocks.push(`<div id="crit-${mi}-screen" class="clip" data-start="${Math.max(0, cs - FADE_IN).toFixed(3)}" data-duration="${(ce - cs + FADE_IN + FADE_OUT).toFixed(3)}" data-track-index="2" style="position:absolute;inset:0;background:#000;opacity:0;z-index:25;"></div>`);
      captionAnims.push(`tl.fromTo("#crit-${mi}-screen", { opacity: 0 }, { opacity: 0.85, duration: ${FADE_IN}, ease: "power2.out", immediateRender: false }, ${cs.toFixed(3)});`);
      captionAnims.push(`tl.to("#crit-${mi}-screen", { opacity: 0, duration: ${FADE_OUT}, ease: "power2.in", immediateRender: false }, ${ce.toFixed(3)});`);
      ws.forEach((w, wi) => {
        const next = ws[wi + 1];
        const start = w.outStart;
        const end = next ? next.outStart : (w.outEnd ?? ce);
        const id = `crit-${mi}-w${wi}`;
        captionBlocks.push(`<div id="${id}" class="clip" data-start="${start.toFixed(3)}" data-duration="${Math.max(0.05, end - start).toFixed(3)}" data-track-index="4" style="position:absolute;top:41.7%;left:6%;right:6%;display:flex;align-items:center;justify-content:center;direction:rtl;z-index:26;">
  <span id="${id}-s" style="display:inline-block;font-size:120px;font-weight:900;color:#fff;text-shadow:0 6px 30px rgba(0,0,0,0.95),0 2px 10px rgba(0,0,0,0.8);font-family:${fontFamily};white-space:nowrap;">${escapeHtml(w.content)}</span>
</div>`);
        captionAnims.push(`tl.fromTo("#${id}-s", { y: 25, opacity: 0, filter: "blur(3px)" }, { y: 0, opacity: 1, filter: "blur(0px)", duration: 0.18, ease: "power3.out", immediateRender: false }, ${start.toFixed(3)});`);
        captionBlocks.push(`<audio data-start="${start.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.50" src="${sfxUrl("hit.wav", baseUrl)}"></audio>`);
      });
    });
  }

  // ───── hookStyle 4: accumulating hook (mirrors LiveAccumHookOverlay) ─────
  if (!noHook && hookStyle === 4) {
    const accum = buildHookLines((captions || [])[0]);
    if (accum) {
      const cqhToPx = (c) => (c / 100) * H;
      const risePx = cqhToPx(ACCUM.RISE_CQH);
      const sidePadPct = ACCUM.SIDE_PAD_PCT;
      const end = accum.end;
      const blockEnd = end + ACCUM.BLOCK_OUT;

      const linesHtml = accum.lines.map((line, li) => {
        const basePx = (cqhToPx(line.big ? ACCUM.FONT_BIG_CQH : ACCUM.FONT_SMALL_CQH) * (accum.fontScale || 1)).toFixed(1);
        const spans = line.words.map((w, wi) => {
          const txt = w.emph ? stretchEmph(w.content) : w.content;
          const color = w.emph ? "#FFD700" : "#fff";
          const ls = w.emph ? "0.02em" : "normal";
          return `<span id="ah-${li}-${wi}" style="display:inline-block;font-weight:900;line-height:1.08;-webkit-text-stroke:1px currentColor;paint-order:stroke fill;color:${color};letter-spacing:${ls};white-space:nowrap;opacity:0;transform:translateY(${risePx.toFixed(1)}px);filter:blur(8px);">${escapeHtml(txt)}</span>`;
        }).join("");
        return `<div class="ah-line" data-base="${basePx}px" style="font-size:${basePx}px;display:flex;flex-direction:row;justify-content:flex-start;gap:0.32em;direction:rtl;max-width:100%;white-space:nowrap;">${spans}</div>`;
      }).join("");

      // mix-blend-mode lives on the WRAPPER (its z-index makes it a stacking
      // context; the blend must be here to reach #cut behind it, not on the lines).
      captionBlocks.push(`<div id="accum-hook" data-start="0" data-duration="${blockEnd.toFixed(3)}" data-track-index="3" style="position:absolute;left:0;right:0;bottom:${ACCUM.BOTTOM_PCT}%;display:flex;flex-direction:column;align-items:flex-start;gap:0.18em;padding:0 ${sidePadPct}%;direction:rtl;z-index:25;mix-blend-mode:difference;">${linesHtml}</div>`);
      // edge motion-blur during the opening zoom — a duplicate, blurred, edge-
      // masked copy of cut.mp4 (renders reliably in HF; backdrop-filter doesn't).
      captionBlocks.push(`<video id="cut-edge" data-start="0" data-duration="${(ACCUM.EDGE_DUR + 0.25).toFixed(3)}" data-track-index="27" muted playsinline src="${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:6;pointer-events:none;opacity:0;transform-origin:center center;filter:blur(${ACCUM.EDGE_BLUR_PX}px);-webkit-mask-image:radial-gradient(ellipse 70% 70% at 50% 50%,transparent 36%,#000 78%);mask-image:radial-gradient(ellipse 70% 70% at 50% 50%,transparent 36%,#000 78%);"></video>`);

      // per-word: quick fade/de-blur + long slow rise (power4.out tail) until hook end
      accum.lines.forEach((line, li) => {
        line.words.forEach((w, wi) => {
          const ws = w.outStart;
          const riseDur = Math.max(0.9, end - ws);
          captionAnims.push(`tl.fromTo("#ah-${li}-${wi}", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: ${ACCUM.WORD_FADE}, ease: "power2.out", immediateRender: false }, ${ws.toFixed(3)});`);
          captionAnims.push(`tl.fromTo("#ah-${li}-${wi}", { y: ${risePx.toFixed(1)} }, { y: 0, duration: ${riseDur.toFixed(3)}, ease: "power4.out", immediateRender: false }, ${ws.toFixed(3)});`);
          // SFX with each word (HF plays the <audio> at its data-start)
          captionBlocks.push(`<audio data-start="${ws.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.50" src="${sfxUrl("hit.wav", baseUrl)}"></audio>`);
        });
      });
      // whole block leaves at once after the hook ends
      captionAnims.push(`tl.to("#accum-hook", { opacity: 0, duration: ${ACCUM.BLOCK_OUT}, ease: "power1.in", immediateRender: false }, ${end.toFixed(3)});`);
      // opening zoom-out (fast→slow) on #cut + the blur layer
      captionAnims.push(`tl.set("#cut", { scale: ${ACCUM.ZOOM_FROM} }, 0);`);
      captionAnims.push(`tl.to("#cut", { scale: 1, duration: ${ACCUM.ZOOM_DUR}, ease: "expo.out" }, 0);`);
      captionAnims.push(`tl.set("#cut-edge", { scale: ${ACCUM.ZOOM_FROM}, opacity: 1 }, 0);`);
      captionAnims.push(`tl.to("#cut-edge", { scale: 1, duration: ${ACCUM.ZOOM_DUR}, ease: "expo.out" }, 0);`);
      captionAnims.push(`tl.to("#cut-edge", { opacity: 0, duration: ${ACCUM.EDGE_DUR}, ease: "power2.out" }, 0);`);
      // auto-fit lines into the safe area (runs in the HF browser before frame 0)
      captionAnims.push(`(function(){var hk=document.getElementById("accum-hook");function fit(){if(!hk)return;var cs=getComputedStyle(hk);var m=(hk.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight))*0.98;hk.querySelectorAll(".ah-line").forEach(function(l){l.style.fontSize=l.dataset.base;var fs=parseFloat(getComputedStyle(l).fontSize),g=0;while(l.scrollWidth>m&&fs>8&&g++<600){fs-=1;l.style.fontSize=fs+"px";}});}fit();if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fit);})();`);
    }
  }

  // ───── hookStyle 5: الشخص المعزول فوق B-roll + الجملة كلمة-بكلمة (mirrors
  // LiveHook5Overlay) ─────. فيديو hook5.mp4 (مبنيّ مسبقاً) يغطّي الإطار خلال
  // نافذة الهوك، والنص فوقه بنفس أحجام/توقيت المعاينة (cqh على مسرح H).
  if (!noHook && hookStyle === 5 && hook5 && hook5.video) {
    const dur5 = Number(hook5.durationSec) || 0;
    if (dur5 > 0) {
      captionBlocks.push(`<video id="hook5-vid" data-start="0" data-duration="${dur5.toFixed(3)}" data-track-index="3" muted playsinline src="${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(hook5.video)}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:7;pointer-events:none;"></video>`);
      const h5 = buildHookLines(mergeFirstSentence(captions));
      if (h5) {
        const fpx = (((9 * (h5.fontScale || 1)) / 100) * H).toFixed(1);
        const words = h5.lines.flatMap((l) => l.words);
        words.forEach((w, i) => {
          if (w.outStart == null) return;
          const next = words[i + 1];
          const wEnd = next && next.outStart != null ? next.outStart : dur5;
          if (wEnd <= w.outStart) return;
          const color = w.emph ? "#FFD23F" : "#fff";
          const id = `h5w-${i}`;
          captionBlocks.push(`<div id="${id}" class="clip" data-start="${w.outStart.toFixed(3)}" data-duration="${(wEnd - w.outStart).toFixed(3)}" data-track-index="4" style="position:absolute;top:32%;left:0;right:0;display:flex;justify-content:center;padding:0 6%;direction:rtl;z-index:26;">
  <span id="${id}-w" style="display:inline-block;font-weight:900;white-space:nowrap;font-size:${fpx}px;line-height:1.1;font-family:${fontFamily};color:${color};-webkit-text-stroke:1.5px rgba(0,0,0,0.6);paint-order:stroke fill;text-shadow:0 3px 16px rgba(0,0,0,0.65);">${escapeHtml(w.content)}</span>
</div>`);
          captionAnims.push(`tl.fromTo("#${id}-w", { scale: 0.8, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.14, ease: "power2.out", immediateRender: false }, ${w.outStart.toFixed(3)});`);
          captionBlocks.push(`<audio data-start="${w.outStart.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.50" src="${sfxUrl("hit.wav", baseUrl)}"></audio>`);
        });
      }
    }
  }

  // ───── hookStyle 6: تتبّع وجه — فيديو hook6.mp4 (مبنيّ مسبقاً) يغطّي الإطار
  // خلال نافذة الهوك. الكابشن سطرين المضيء + الهايلايت يأتيان من الطبقة الموحّدة
  // (caption-layer / buildCaptionParts) — نفس HTML للمعاينة والرندر، لا محاكاة.
  if (!noHook && hookStyle === 6 && hook6 && hook6.video) {
    const dur6 = Number(hook6.durationSec) || 0;
    if (dur6 > 0) {
      captionBlocks.push(`<video id="hook6-vid" data-start="0" data-duration="${dur6.toFixed(3)}" data-track-index="3" muted playsinline src="${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(hook6.video)}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:7;pointer-events:none;"></video>`);
    }
  }

  // ستايل dialogue (م١٩) واللوكان ٣ و٤ بدون هدلاين. والنمطان الجديدان (noHook)
  // بدون هوك/هدلاين أصلاً. نُلغي الهدلاين.
  if (captionStyle === "dialogue" || hookStyle === 3 || hookStyle === 4 || hookStyle === 5 || noHook) {
    headlines = [];
  }

  // ───── Headline ─────
  let headlineBlock = "";
  if (headlines && headlines[0]) {
    const text = headlines[0];
    // Wrap rule (matches LiveHeadlineOverlay): respect explicit `\n` from the
    // AI first; otherwise ≤4 words → 1 line, 5–8 → balanced 2 lines,
    // >8 → stacked lines of ≤4 each.
    const wrapWithinMax = (line) => {
      const ws = line.split(/\s+/).filter(Boolean);
      if (ws.length <= 4) return [ws.join(" ")];
      return ws.reduce((a, w) => {
        const last = a[a.length - 1];
        if (last && last.split(" ").length < 4) a[a.length - 1] = last + " " + w;
        else a.push(w);
        return a;
      }, []);
    };
    let lines;
    if (/\r?\n/.test(text)) {
      lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).flatMap(wrapWithinMax);
    } else {
      const words = text.split(/\s+/).filter(Boolean);
      if (words.length <= 4) {
        lines = [words.join(" ")];
      } else if (words.length <= 8) {
        const mid = Math.ceil(words.length / 2);
        lines = [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
      } else {
        lines = wrapWithinMax(text);
      }
    }
    const isLight = headlineStyle === "white" || headlineStyle === "light";
    const isYellow = headlineStyle === "yellow";
    // User transform on top of the per-style anchor: free X (% of width)
    // + scale, plus the existing Y in pixels. We compose them into a CSS
    // transform on the wrapper so the styled position is preserved.
    const xPx = (headlineXPosition || 0) * (W / 100);
    const yPx = (headlineYPosition || 0);
    const sc = (headlineScale && headlineScale > 0) ? headlineScale : 1;
    const userTransform = (xPx === 0 && yPx === 0 && sc === 1)
      ? ""
      : `transform:translate(${xPx.toFixed(0)}px, ${yPx.toFixed(0)}px) scale(${sc.toFixed(3)});transform-origin:${isYellow ? "right center" : "center top"};`;
    // ف١٠: لوك الهوك ٢ يضع العنوان عند تقاطع الفيديوهين (~44%).
    const topPct = hookStyle === 2 ? "44%" : "11.46%";
    const wrapStyle = isYellow
      ? `position:absolute;left:0;right:0;bottom:35.4%;display:flex;flex-direction:column;align-items:flex-end;padding-right:5.5%;gap:0.6%;direction:ltr;z-index:25;${userTransform}`
      : `position:absolute;left:0;right:0;top:${topPct};display:flex;flex-direction:column;align-items:center;gap:0.21%;z-index:25;${userTransform}`;
    const lineSpans = lines.map(l => {
      if (isYellow) {
        return `<span style="display:inline-block;font-size:80px;font-weight:900;color:#000;background:#FFE500;padding:8px 26px;border-radius:6px;direction:rtl;font-family:${fontFamily};">${escapeHtml(l)}</span>`;
      }
      if (isLight) {
        return `<span style="font-size:80px;font-weight:900;color:#000;background:#fff;padding:15px 26px;border-radius:20px;font-family:${fontFamily};box-shadow:0 8px 20px rgba(0,0,0,0.25);">${escapeHtml(l)}</span>`;
      }
      // dark
      return `<span style="position:relative;display:inline-block;font-size:68px;font-weight:700;color:#fff;font-family:${fontFamily};padding:0 8px;background:linear-gradient(transparent 55%, rgba(50,50,50,0.85) 55%, rgba(50,50,50,0.85) 100%);">${escapeHtml(l)}</span>`;
    }).join("");
    headlineBlock = `<div class="clip headline" data-start="0" data-duration="6" data-track-index="4" style="${wrapStyle}">
  ${lineSpans}
</div>`;
  }

  // ───── Audio ─────
  // cut.mp4 already contains the speaker's voice (no `muted` attribute).
  // SFX / music tracks are emitted via `audioBlocks` above.
  const sfxBlocks = audioBlocks;

  // Build a JS object that maps each motion iframe id → { start, dur } so
  // master.html can drive each iframe's internal seek as the master timeline
  // ticks. Without this the HF screenshot capture sees the iframe frozen at
  // t=0 — every motion in the rendered video would just be a static first
  // frame instead of the animated composition the editor preview shows.
  // الموشن المدموج مسبقاً صار <video> لا iframe ⇒ يُستبعد من جسر القيادة.
  // نُبقي نفس الفهرس i (الفلترة بعد map) حتى تبقى المعرّفات مطابقة لـmotionBlocks.
  const motionDriverData = motionsPlan
    .filter(m => m.htmlPath)
    .map((m, i) => ({
      id: `motion-${i}-iframe`, start: m.startSec, dur: m.endSec - m.startSec,
      seekOffset: m.seekOffset || 0,
      _composite: !!(m.compositeFile && m.compositeSig && m.compositeSig === motionSignature(m, m.startSec, m.endSec)),
    }))
    .filter(d => !d._composite);
  // الموشن العلوي المتواصل يُقاد بنفس الجسر — نافذته الفيديو كله.
  if (topMotion?.htmlPath) {
    motionDriverData.push({ id: "topmotion-iframe", start: 0, dur: totalSec, seekOffset: 0 });
  }

  // Kinetic Handoff on #cut for TEMPLATE motions (m14). The template iframe is a
  // transparent overlay; the real #cut does the visible push-in + slide so the
  // cut into the motion scene feels kinetic, mirroring the skill's HANDOFF on
  // #main-video. AI-designed motions (engine !== 'template') and templates flagged
  // noKineticHandoff (circle-pop) are skipped — #cut stays put for them.
  //   T0 = startSec (scene reveal, output time) · SC = endSec (scene cleared).
  const kineticHandoffAnims = (motionsPlan || [])
    .filter(m => m.htmlPath && m.engine === "template" && !m.noKineticHandoff)
    .map(m => {
      const T0 = m.startSec, SC = m.endSec;
      // Single source of timing/geometry shared with the preview (motion-handoff.js)
      // so preview == render exactly. xPercent (not px) so the slide is resolution-
      // independent: HANDOFF_SLIDE_PCT = 80px on a 1080px stage.
      const T = HANDOFF_TIMING;
      const SLIDE = HANDOFF_SLIDE_PCT.toFixed(4);
      const zoomInAt = (T0 - HANDOFF_ZOOM_IN_LEAD).toFixed(3);
      const slideInAt = (T0 - T.slideInDur).toFixed(3);
      const zoomOutAt = (SC + T.zoomOutLag).toFixed(3);
      return [
        // ENTRY: push-in zoom then slide left, slide finishes at the cut (power2.in).
        `tl.to("#cut", { scale: ${HANDOFF_SCALE}, duration: ${T.zoomInDur}, ease: "power2.in", transformOrigin: "center center" }, ${zoomInAt});`,
        `tl.to("#cut", { xPercent: -${SLIDE}, duration: ${T.slideInDur}, ease: "power2.in" }, ${slideInAt});`,
        // EXIT: instant jump to pre-zoomed/shifted-right, then settle back (power2.out).
        `tl.set("#cut", { xPercent: ${SLIDE}, scale: ${HANDOFF_SCALE} }, ${SC.toFixed(3)});`,
        `tl.to("#cut", { xPercent: 0, duration: ${T.slideOutDur}, ease: "power2.out" }, ${SC.toFixed(3)});`,
        `tl.to("#cut", { scale: 1.0, duration: ${T.zoomOutDur}, ease: "power2.out" }, ${zoomOutAt});`,
      ].join("\n  ");
    }).join("\n  ");

  // Speaker-shift tweens: while a split is active, push the cut.mp4 video
  // 25% downward so the speaker's face is visible BELOW the b-roll on the
  // top half (mirroring LiveBrollOverlay's behavior in preview). User
  // explicitly asked for this — without the tween the speaker's face
  // ends up half-covered by the split clip.
  // قاعدة عامة (لكل الأنماط): المتحدث ينزل عند السبلت ويطلع بعده — لكن السبلتات
  // المتجاورة (الملتصقة) تُجمع في "سلسلة" واحدة فالمتحدث ينزل مرة عند بدايتها
  // ويطلع مرة عند نهايتها، بدل ما يطلع/ينزل بين كل سبلتين ملتصقين (يخبط الفيديو).
  // السبلت المنفرد يبقى ينزل/يطلع كالعادة (القاعدة الأصلية محفوظة).
  // نمط «سبلت موشن»: المتكلم نازل سلسلة واحدة من أول الفيديو لآخره (نفس
  // القاعدة الاصطناعية في معاينة VideoPlayer — معاينة==رندر).
  const splitRuns = topMotion?.htmlPath
    ? [{ startSec: 0, endSec: totalSec }]
    : computeSplitRuns(brollsPlan);
  const splitShiftAnims = splitRuns.map((r) => {
    // #11: النزول من تحليل الوجه (meta.splitDropPct) بدل ٢٥٪ ثابتة — يتكيّف مع موضع الوجه.
    const down = (H * (splitDropPct || 0.25)).toFixed(2);
    const startsAtVideoStart = r.startSec < 0.5;
    const endsAtVideoEnd = r.endSec >= totalSec - 0.1;
    // النزول: فوري لو السلسلة تبدأ من بداية الفيديو، وإلا تدريجي.
    const downCmd = startsAtVideoStart
      ? `tl.set("#cut", { y: ${down} }, ${r.startSec.toFixed(3)});`
      : `tl.fromTo("#cut", { y: 0 }, { y: ${down}, duration: ${FADE_SEC}, ease: "power1.out", immediateRender: false }, ${r.startSec.toFixed(3)});`;
    // الطلوع: نتخطّاه لو السلسلة تمتد حتى نهاية الفيديو (يبقى نازل للنهاية).
    const upCmd = endsAtVideoEnd
      ? ""
      : `tl.to("#cut", { y: 0, duration: ${FADE_SEC}, ease: "power1.in", immediateRender: false }, ${(r.endSec - FADE_SEC).toFixed(3)});`;
    return [downCmd, upCmd].filter(Boolean).join("\n  ");
  }).join("\n  ");

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<title>Master Composition</title>
<link href="${GOOGLE_FONTS_URL}" rel="stylesheet" />
<script src="${baseUrl}/motion/hyperframes/lib/gsap.min.js"></script>
<style>
  ${customFontFaces}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #000; font-family: ${fontFamily}; }
  /* Root must fill the stage so percentage-positioned children (caption
     bottom: 23.4%, headline top: 11.46%) resolve against the real frame
     height — without this the root collapses to 0 and all percent offsets
     vanish, hiding every caption and headline in the rendered output. */
  #root { position: absolute; inset: 0; width: ${W}px; height: ${H}px; }
  .clip { will-change: opacity, transform; }
  /* جرين الفيلم — نفس SVG noise المعاينة (VideoPlayer.jsx) حرفياً. */
  .fx-grain { background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.65' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E"); }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${totalSec.toFixed(3)}" data-width="${W}" data-height="${H}">
  <video id="cut" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="0"
         src="${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4"
         style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;transform-origin:center center;${cutFilterStyle}"></video>

${effectsBlocks.join("\n")}

${brollLayerBlock}

${transLayerBlock}

${topMotionBlock}

${captionLayerBlock}

${transitionsHtml}

${motionBlocks}

${captionBlocks.join("\n")}

${(icons || []).map((ic, i) => {
  const id = `icon-${i}`;
  // Colored Iconify sets ship their own palette — don't override with ?color.
  const COLORED = new Set(["fluent-emoji-flat","flat-color-icons","fluent-emoji","noto","twemoji","logos","streamline-emojis","emojione","vscode-icons","openmoji","fxemoji"]);
  const prefix = (ic.iconName || "").split(":")[0];
  const src = COLORED.has(prefix)
    ? `https://api.iconify.design/${encodeURIComponent(ic.iconName)}.svg`
    : `https://api.iconify.design/${encodeURIComponent(ic.iconName)}.svg?color=%23${(ic.color || "#ffffff").replace(/^#/, "")}`;
  return `<img id="${id}" class="clip icon-anim" data-start="${(+ic.time).toFixed(3)}" data-duration="${(+ic.duration).toFixed(3)}" data-track-index="11" src="${src}" alt="" style="position:absolute;left:${(+ic.x).toFixed(2)}%;top:${(+ic.y).toFixed(2)}%;width:${(+ic.size).toFixed(0)}px;height:${(+ic.size).toFixed(0)}px;transform:translate(-50%,-50%);z-index:12;opacity:0;pointer-events:none;" />`;
}).join("\n")}

${/* ووش مع كل أيقونة — يبدأ قبل ظهورها بـICON_WHOOSH_LEAD. مشتقّ من icons.json
     مباشرة (لا من audio_tracks) لأن الأيقونات تُعدَّل من عدة مواضع لا تعيد بناء
     مسارات auto-sfx؛ الاشتقاق هنا يضمن أن الصوت يلاحق الأيقونة دائماً.
     iconWhooshTimes = نفس الدالة التي تستعملها المعاينة ⇒ المعاينة == الرندر. */""}
${iconWhooshTimes(icons).map((at) => {
  const def = SFX_LIBRARY.motionWhoosh;
  return `<audio data-start="${at.toFixed(3)}" data-duration="${def.duration}" data-track-index="26" data-volume="${def.volume}" src="${sfxUrl(def.file, baseUrl)}"></audio>`;
}).join("\n")}

${headlineBlock}

${logoBlock}

${sfxBlocks}
</div>
<script>
  window.__timelines = window.__timelines || {};
  // The master timeline is paused; HyperFrames seeks it per frame. Each
  // caption / hook word's entrance tween is positioned at the clip's
  // absolute data-start so the animation lines up with when HF reveals it.
  const tl = gsap.timeline({ paused: true });
  ${captionAnims.join("\n  ")}
  ${effectsAnims.join("\n  ")}
  ${splitShiftAnims}
  ${kineticHandoffAnims}

  // ── Iframe seek bridge ──
  // HyperFrames seeks the master timeline per frame, but the motion iframes
  // each hold their OWN internal GSAP timeline that the parent runtime
  // doesn't know how to advance. We hook the master tl's onUpdate to push
  // a postMessage seek to every active motion iframe so its internal
  // animation lines up with where HF is in the master timeline.
  const HF_MOTION_DRIVERS = ${JSON.stringify(motionDriverData)};
  function driveMotionIframes(tNow) {
    for (const m of HF_MOTION_DRIVERS) {
      const win = tNow - m.start;
      if (win < 0 || win > m.dur) continue;
      // Template motions mount cutLocal seconds before their scene reveals; add
      // the offset so the iframe's internal CUT lands at the motion's start.
      const local = win + (m.seekOffset || 0);
      const ifr = document.getElementById(m.id);
      if (!ifr || !ifr.contentWindow) continue;
      // Synchronous direct call — the harness exposes its tl + applySeek
      // on the iframe's window. Direct seeks finish before HF takes the
      // screenshot. Fallback to postMessage for iframes still loading.
      try {
        const api = ifr.contentWindow.__HF_MOTION_API;
        if (api && typeof api.applySeek === "function") {
          api.applySeek(local);
        } else {
          ifr.contentWindow.postMessage({ type: "seek", time: local }, "*");
        }
      } catch {
        try { ifr.contentWindow.postMessage({ type: "seek", time: local }, "*"); } catch {}
      }
    }
  }
  // Icon entrance (rise bottom→top, fast then slow) + fade — mirrors the live
  // overlay (LiveIconsOverlay: ENTRANCE_SEC=0.6, RISE=7% of height, power3.out).
  // GSAP manages centering via xPercent/yPercent so the y rise composes with it.
  ${(icons || []).map((ic, i) => {
    const start = +ic.time;
    const dur = +ic.duration;
    const FADE = 0.2;
    const ENTRANCE = 0.6;
    const RISE = Math.round(((videoInfo && videoInfo.height) || 1920) * 0.07);
    return `tl.fromTo("#icon-${i}", { opacity: 0, y: ${RISE}, xPercent: -50, yPercent: -50 }, { opacity: 1, y: 0, xPercent: -50, yPercent: -50, duration: ${ENTRANCE}, ease: "power3.out", immediateRender: false }, ${start.toFixed(3)});\n  tl.to("#icon-${i}", { opacity: 0, duration: ${FADE}, immediateRender: false }, ${(start + dur - FADE).toFixed(3)});`;
  }).join("\n  ")}

  tl.eventCallback("onUpdate", () => driveMotionIframes(tl.time()));
  window.__timelines["main"] = tl;
</script>
</body>
</html>
`;
}

export async function POST(request) {
  try {
    const {
      projectId,
      captionStyle = "creator",
      hookStyle = 1,
      headlineStyle = "dark",
      fontId = DEFAULT_FONT_ID,
      headlineYPosition = 0,
      headlineXPosition = 0,
      headlineScale = 1,
      logoUrl = null,
      logoPosition = "top-left",
      colorSettings = null,
      effectsSettings = null,
      backgroundOverlay = null,
      captionTick = false,
      captionYPosition = 0,
      captionScale = 1,
      captionBlend = "",
      hlText = "#000000",
      hlBg = "#ffffff",
    } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    // تصدير جارٍ لنفس المشروع؟ لا تعِد بناء cut.mp4 / index.html فوقه — الرندر
    // الشغّال يقرأ نفس الملفات، والكتابة عليها أثناء قراءته تُفسد الفيديو الناتج.
    // ليست خطأً: نرجع نجاحاً والعميل يكمل متابعة progress.json كالمعتاد.
    const inFlight = activeRender(projectId);
    if (inFlight) {
      return NextResponse.json({
        success: true,
        engine: "hyperframes",
        alreadyRunning: true,
        queued: inFlight.state === "queued",
        queuePosition: inFlight.position,
      });
    }

    // Resolve base URL from request — same trick we used to fix Remotion
    // ECONNREFUSED. master.html references via absolute URLs so the
    // HyperFrames render's headless Chromium can fetch our /api endpoints.
    const reqUrl = new URL(request.url);
    const baseUrl = process.env.NEXT_PUBLIC_API_URL || `${reqUrl.protocol}//${reqUrl.host}`;

    // Load project data
    const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
    // نفس مصدر المعاينة بالضبط (زر تحسين الصوت) — وإلا سمع المستخدم شيئاً
    // بالمعاينة وخرج غيره في الفيديو النهائي.
    const inputPath = activeInputPath(projectDir, meta);
    const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8").catch(() => "{}")) || meta.videoInfo || {};
    const finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
    const segments = (finalSegments?.segments || []).filter(s => (s.end || 0) > (s.start || 0));
    if (segments.length === 0) {
      return NextResponse.json({ error: "لا يوجد مقاطع محفوظة" }, { status: 400 });
    }
    const captions = await readFile(join(projectDir, "captions.json"), "utf-8").then(JSON.parse).catch(() => []);
    const headlines = await readFile(join(projectDir, "headlines.json"), "utf-8").then(JSON.parse).catch(() => []);
    const motionCodes = await readFile(join(projectDir, "motion_codes.json"), "utf-8").then(JSON.parse).catch(() => []);
    const audioTracks = await readFile(join(projectDir, "audio_tracks.json"), "utf-8").then(JSON.parse).catch(() => []);
    // Custom fonts uploaded by the user — entries persist in fonts.json so
    // the render reads them the same way preview does. Each entry is shaped
    // { id, name, filename } (filename is the saved .ttf/.woff/.woff2 in the
    // project directory).
    const customFonts = await readFile(join(projectDir, "fonts.json"), "utf-8").then(JSON.parse).catch(() => []);
    const icons = await readFile(join(projectDir, "icons.json"), "utf-8").then(JSON.parse).catch(() => []);

    const progressPath = join(projectDir, "progress.json");
    await writeFile(progressPath, JSON.stringify({ progress: 5, status: "rendering", current: 0, total: 0 }));

    // ───── Step A: concatenate kept segments → cut.mp4 ─────
    await writeFile(progressPath, JSON.stringify({ progress: 10, status: "rendering", stage: "concat" }));
    // withBuildSlot: حدّ توازي لمرحلة ffmpeg. تعمل داخل الطلب نفسه (لا بالخلفية)
    // فلا تدخل طابور الرندر؛ بلا حدّ كانت عشرون ضغطة «تصدير» تطلق عشرين ffmpeg معاً.
    await withBuildSlot(() => concatSegments(projectDir, inputPath, segments, videoInfo));

    // ───── Step B: build motion + b-roll plan in output time ─────
    const totalSec = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
    // Use the SAME overlay planner the editor preview + Remotion render
    // use, so render windows are identical across all three rendering paths.
    // ⚠️ fps تخطيط الأوفرلي لازم يطابق المعاينة حرفياً — VideoPlayer يمرّر
    // `project.videoInfo.fps || 30`. لو مرّرنا fps التصدير هنا لاختلف تقريب
    // الإطارات بين الجهتين وانكسرت قاعدة «المعاينة == الرندر». التصدير بـ30
    // يخصّ **ترميز** المخرَج فقط (exportFps)، لا حساب التوقيت.
    const planFps = videoInfo.fps || 30;
    // النمط split-broll: السبلت يغطّي كامل مدة كل مقطع (من المصدر computeOverlayPlan)
    // فتتلاصق وتغطّي الفيديو — والمتحدث يبقى ثابتاً (قاعدة السلاسل بالأسفل).
    const allSplit = meta.mode === "split-broll";
    const plan = computeOverlayPlan({ motionCodes, segments, fps: planFps, allSplit });
    const motionsPlan = plan.motions
      .filter(p => p.m?.type === "motion")
      .map(p => ({ ...p.m, startSec: p.startSec, endSec: p.endSec }));
    // نُبقي شكل خطة computeOverlayPlan كما هو ({ m, startSec, endSec }) — نفس
    // الشكل الذي يستهلكه مسار المعاينة /api/project/broll-layer حرفياً.
    const brollsPlan = plan.brolls.filter(p => p.m?.filename);

    // HyperFrames CLI expects a project DIRECTORY containing index.html +
    // hyperframes.json + meta.json. Build that scaffold inside
    // projects/<id>/hyperframes/ and run the render from there.
    const hfDir = join(projectDir, "hyperframes");
    if (!existsSync(hfDir)) await mkdir(hfDir, { recursive: true });
    const indexPath = join(hfDir, "index.html");
    // بند ٤ (data-driven): نفس قاعدة المعاينة حرفياً — النمطان الجديدان بلا هوك
    // افتراضياً، إلا لو المستخدم فعّله (meta.hookEnabled أو هدلاين موجود).
    // نمط «سبلت موشن»: اجلب واصف الموشن العلوي؛ لو الملف مفقود (فشل step 5
    // ولم يفتح المستخدم المحرر) ولّده الآن — الرندر بلا الطبقة العلوية ناقص.
    let topMotion = null;
    if (meta.mode === "split-motion") {
      topMotion = await readFile(join(projectDir, "topmotion.json"), "utf-8").then(JSON.parse).catch(() => null);
      const tmOk = topMotion?.htmlPath && existsSync(join(projectDir, topMotion.htmlPath));
      if (!tmOk) {
        try {
          topMotion = await generateTopMotion(projectDir, projectId);
          meta.topMotion = topMotion;
          await writeFile(join(projectDir, "meta.json"), JSON.stringify(meta, null, 2), "utf-8");
        } catch (e) {
          console.error("[render] topmotion regeneration failed:", e?.message || e);
          topMotion = null;
        }
      }
    }

    const isOverlayMode = meta.mode === "split-broll" || meta.mode === "broll-only" || meta.mode === "split-motion";
    // العلم الصريح (hookEnabled true/false) يتغلب؛ وإلا نستدل بوجود هدلاين فعلي.
    const hookOn = meta.hookEnabled === true ? true
      : meta.hookEnabled === false ? false
      : !!(headlines && headlines[0]);
    const noHook = isOverlayMode && !hookOn;
    // طبقة الكابشن تُبنى **مرة واحدة هنا**: الـmaster يحتاج أوقات تك الكابشن
    // (كـ<audio>)، وملف caption-layer.html يحتاج نفس الـparts للمرئيات. بناؤها
    // مرتين كان سيفتح باب انحراف الصوت عن الصورة — والمصدر لازم يبقى واحداً.
    const capCustomFont = (customFonts || []).find((f) => f.id === fontId);
    const capFontFamily = capCustomFont
      ? `'${capCustomFont.name.replace(/'/g, "")}', 'IBM Plex Sans Arabic', Arial, sans-serif`
      : getFontFamily(fontId || DEFAULT_FONT_ID);
    const capParts = buildCaptionParts({
      // planFps لا fps التصدير — توقيت الكابشن لازم يطابق المعاينة حرفياً
      // (قاعدة caption parity)، والتصدير بـ30 يخصّ الترميز فقط.
      captions, motionCodes, segments, fps: planFps,
      captionStyle, hookStyle, noHook, fontFamily: capFontFamily,
      captionTick, captionY: captionYPosition, captionScale, captionBlend, hlText, hlBg,
    });
    const html = buildMasterHtml({
      projectId, totalSec, videoInfo, motionsPlan, brollsPlan,
      captions, headlines, headlineStyle, baseUrl, audioTracks,
      fontId, customFonts, captionStyle, hookStyle,
      headlineYPosition, headlineXPosition, headlineScale,
      icons, noHook, allSplit,
      logoUrl, logoPosition, colorSettings, effectsSettings, backgroundOverlay,
      hook5: meta.hook5 || null,
      hook6: meta.hook6 || null,
      splitDropPct: meta.splitDropPct,
      topMotion,
      captionTickTimes: capParts.tickTimes,
      captionBlend,
    });
    // إلحاق توكن الرندر بكل روابط /api/video — Puppeteer بلا كوكي جلسة،
    // والتوكن مربوط بهذا المشروع فقط (انظر middleware).
    //
    // حالتان: (١) الروابط المباشرة `/api/video?…` — لموشن/بيرول/كابشن.
    // (٢) الروابط **المُرمّزة** داخل قيمة معلمة أخرى `%2Fapi%2Fvideo%3F…` —
    // وأهمها embedSrc (فيديو المتحدث cut.mp4 داخل circle-reveal-split). كانت
    // الحالة (٢) تفوت `withRt` القديم (يبحث عن `/api/video?` الحرفي فقط) فيخرج
    // الفيديو المدموج بلا توكن ⇒ الـmiddleware يرفضه ⇒ الدائرة فارغة والمشهد
    // أسود في الرندر بينما المعاينة سليمة. نعالج الشكلين معاً.
    const rt = renderToken(projectId);
    const withRt = (s) => s
      .split("/api/video?").join(`/api/video?rt=${rt}&`)
      .split("%2Fapi%2Fvideo%3F").join(`%2Fapi%2Fvideo%3Frt%3D${rt}%26`);
    await writeFile(indexPath, withRt(html), "utf-8");
    // طبقة البي رول الموحّدة — نفس buildLayerParts الذي يخدم معاينة المحرر،
    // بصيغة sub-composition يحمّلها master عبر data-composition-src.
    const layerParts = buildLayerParts({ projectId, brolls: brollsPlan, totalSec, mediaBase: baseUrl });
    await writeFile(join(hfDir, "broll-layer.html"), withRt(buildSubCompositionHtml({
      parts: layerParts, totalSec,
      W: videoInfo.width || 1080, H: videoInfo.height || 1920,
      gsapSrc: `${baseUrl}/motion/hyperframes/lib/gsap.min.js`,
    })), "utf-8");
    // طبقة الومضات المستقلة — نفس buildTransitionParts الذي تعرضه المعاينة
    // (‎?layer=trans‎)، والدمج يُطبَّق على مضيفها في master لا على الفيديو داخلها.
    await writeFile(join(hfDir, "trans-layer.html"), withRt(buildSubCompositionHtml({
      parts: buildTransitionParts({ brolls: brollsPlan, totalSec, mediaBase: baseUrl }),
      totalSec, compositionId: "trans-layer",
      W: videoInfo.width || 1080, H: videoInfo.height || 1920,
      gsapSrc: `${baseUrl}/motion/hyperframes/lib/gsap.min.js`,
    })), "utf-8");
    // بند ١: طبقة الكابشن الموحّدة — نفس buildCaptionParts الذي يخدم معاينة
    // المحرر (/api/project/caption-layer)، بصيغة sub-composition بوحدات cqh
    // على مسرح W×H (container-type:size على جذرها).
    {
      // capParts مبنيّة أعلاه (مصدر واحد يخدم الـ<audio> بالـmaster والمرئيات هنا).
      await writeFile(join(hfDir, "caption-layer.html"), withRt(buildCaptionSubCompositionHtml({
        parts: capParts, totalSec,
        W: videoInfo.width || 1080, H: videoInfo.height || 1920,
        gsapSrc: `${baseUrl}/motion/hyperframes/lib/gsap.min.js`,
      })), "utf-8");
    }
    await writeFile(join(hfDir, "hyperframes.json"), JSON.stringify({
      $schema: "https://hyperframes.heygen.com/schema/hyperframes.json",
      paths: { blocks: ".", components: ".", assets: "." },
    }, null, 2));
    await writeFile(join(hfDir, "meta.json"), JSON.stringify({
      id: `${projectId}-master`,
      name: `${projectId}-master`,
      createdAt: new Date().toISOString(),
    }, null, 2));

    // ───── Step D: invoke hyperframes render in the background ─────
    const outputPath = join(projectDir, "final_output.mp4");
    const logPath = join(projectDir, "render.log");
    const scriptPath = join(projectDir, "render.sh");
    // Track output mtime BEFORE render — so we can tell apart a real new
    // render from a leftover file from a previous Remotion run. The success
    // check compares the post-render mtime against this token.
    const beforeMtimeMs = existsSync(outputPath)
      ? Math.floor((await stat(outputPath)).mtimeMs)
      : 0;
    // HyperFrames CLI needs both ffmpeg + ffprobe on PATH. We bundle them
    // via npm packages (ffmpeg-static + @ffprobe-installer/ffprobe) so the
    // render works on any dev box without a system ffmpeg install.
    const ffprobeBin = join(process.cwd(), "node_modules", "@ffprobe-installer", process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64" : process.platform + "-" + process.arch);
    const renderScript = [
      '#!/bin/bash',
      `export PATH="${ffmpegStaticDir}:${ffprobeBin}:/usr/local/bin:/opt/homebrew/bin:$PATH"`,
      `cd "${hfDir}"`,
      `echo '{"progress":15,"status":"rendering","stage":"hyperframes"}' > "${progressPath}"`,
      // --workers: عمّال كروم متوازية داخل هذا التصدير. الافتراضي "auto" كان
      // يعطي ١٢.٥ فريم/ث؛ ‎-w 8‎ أعطى ١٦.٧ فريم/ث في قياس فعلي (‎+٣٤٪‎).
      // القيمة تأتي من src/lib/render-queue.js (مقيّدة بعدد النوى، وقابلة
      // للضبط بـ RENDER_WORKERS) حتى تبقى متّسقة مع حدّ التوازي.
      `npx --yes hyperframes@0.5.3 render --output "${outputPath}" --fps ${exportFps(videoInfo.fps)} --workers ${RENDER_WORKERS} > "${logPath}" 2>&1`,
      // Real-success test: file exists AND its mtime is newer than the
      // pre-render stamp. The old Remotion final_output.mp4 lying around
      // would otherwise mask a HyperFrames failure.
      `BEFORE=${beforeMtimeMs || 0}`,
      `if [ -f "${outputPath}" ]; then`,
      `  AFTER=$(stat -f %m "${outputPath}" 2>/dev/null || stat -c %Y "${outputPath}" 2>/dev/null || echo 0)`,
      `  if [ "$AFTER" -gt $((BEFORE / 1000)) ]; then`,
      `    echo '{"progress":100,"status":"success","engine":"hyperframes"}' > "${progressPath}"`,
      `  else`,
      `    echo '{"progress":0,"status":"failed","engine":"hyperframes","reason":"file_not_updated"}' > "${progressPath}"`,
      `  fi`,
      `else`,
      `  echo '{"progress":0,"status":"failed","engine":"hyperframes","reason":"file_missing"}' > "${progressPath}"`,
      `fi`,
    ].join("\n");
    await writeFile(scriptPath, renderScript);

    // ───── الطابور: لا تشغّل رندراً جديداً إن كان الخادم مشغولاً ─────
    // الرندر (كروم بلا واجهة) ≈ ٨٠–٨٥٪ من حمل المعالج. بلا هذا الحدّ كانت كل
    // ضغطة «تصدير» تطلقه فوراً ⇒ عشرون طلباً معاً = نفاد الرام وانهيار الخادم.
    // الطابور داخل العملية الآن؛ استبداله بـ Redis/BullMQ لاحقاً يمسّ
    // src/lib/render-queue.js وحده (بروتوكول progress.json لا يتغيّر).
    const { position } = enqueueRender({
      projectId,
      // إشعار المستخدم بترتيبه — يتحدّث تلقائياً كلما تحرّك الطابور.
      onQueued: (pos) => {
        writeFile(progressPath, JSON.stringify({
          progress: 12, status: "queued", position: pos, engine: "hyperframes",
        })).catch(() => {});
      },
      // spawn منفصل (detached) مثل nohup السابق تماماً: يبقى حياً لو أُعيد
      // تشغيل الخادم. الفرق أننا ننتظر خروجه لنحرّر المكان لمن بعده.
      run: () => new Promise((resolve) => {
        const child = spawn("bash", [scriptPath], { detached: true, stdio: "ignore", env: ENV });
        child.on("error", (e) => { console.error("[render] spawn failed:", e?.message || e); resolve(); });
        child.on("exit", () => resolve());
        child.unref();
      }),
    });

    return NextResponse.json({
      success: true,
      engine: "hyperframes",
      master: "master.html",
      cutDur: totalSec,
      motionCount: motionsPlan.length,
      brollCount: brollsPlan.length,
      audioTrackCount: audioTracks.length,
      captionLines: captions.length,
      headline: !!headlines?.[0],
      queued: position > 0,
      queuePosition: position,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
