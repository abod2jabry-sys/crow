// Pre-composite a motion that embeds a *speaker* video (sceneVideo templates,
// today only circle-reveal-split) into a flat .mp4, so the master render can
// place it as an ordinary <video> clip instead of an <iframe>.
//
// ═══ لماذا هذا موجود أصلاً ═══
// محرّك hyperframes لا «يشغّل» الفيديو أثناء الرندر: `injectVideoFramesBatch`
// (في hyperframes/dist/cli.js) يفكّ كل إطار خارج المتصفح إلى PNG، يحقنه
// كـ<img class="__render_frame__"> بجانب الفيديو، يخفي الفيديو الحقيقي، ثم
// `await Promise.all(pendingDecodes)` قبل التقاط اللقطة. لهذا الفيديو الأساسي
// مثالي دائماً.
// لكنه يمسح `document.querySelectorAll("video[data-start]")` = **المستند الأعلى
// فقط**. وفيديو المتحدث داخل iframe الموشن غير مرئي لهذا المسار، فيظل يعتمد على
// بحث حيّ (currentTime=x في شيم motion-builder) بلا انتظار حدث `seeked` ⇒
// اللقطة تُلتقط أحياناً قبل فكّ الإطار ⇒ **إطار أسود أو دائرة فارغة**.
// (مؤكَّد بصرياً على مشروع 736578ca عند ~16.5ث و~22ث.)
//
// ولا يوجد حل أخف: كل محوّلات المحرّك (gsap/animejs/lottie/waapi) عقدها متزامن،
// فما فيه hook غير متزامن نعلّق عليه انتظار الفيديو.
//
// ═══ المفتاح الحاسم ═══
// نحمّل motion_N.html **كمستند رئيسي مباشرة، بلا iframe**. عندها يصبح
//   <video class="hf-scene-video clip" data-start data-duration>
// (وهي سمات موجودة في القالب أصلاً) مرئياً لمسار الـPNG فيديره المحرّك بنفسه.
// لو رُندر داخل iframe لفشل بنفس العطب.
//
// الشيم لا يتدخّل هنا: `syncScene` يخرج فوراً حين لا يوجد بارامتر embedSrc
// في الـURL (وهو غياب مضمون لأن المحرّك يحمّل index.html بلا query).
//
// ═══ البصمة ═══
// نخزّن بصمة = القالب + النصوص + النافذة + htmlGeneratedAt. تطابقها ⇒ نعيد
// استعمال الملف الجاهز (صفر وقت إضافي على التصدير). تغيّرها (تعديل كلمة مثلاً)
// ⇒ نعيد البناء. هكذا لا يتكرر عطب «تعديل الكلمة لا يظهر بالرندر».

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { existsSync } from "fs";
import { readFile, writeFile, mkdir, stat } from "fs/promises";
import { join } from "path";
import { createHash } from "crypto";
import { spawn } from "child_process";
import { computeOverlayPlan } from "@/lib/overlay-timing";

export const dynamic = "force-dynamic";

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const ffmpegBin = join(ffmpegStaticDir, "ffmpeg");
const ffprobeBin = join(
  process.cwd(), "node_modules", "@ffprobe-installer",
  process.platform === "darwin" && process.arch === "arm64"
    ? "darwin-arm64" : process.platform + "-" + process.arch
);

// القوالب المؤهَّلة: فيها فيديو متحدث مدموج يغذّيه المضيف (sceneVideo).
// قوالب bgVideo تملك أصلاً فيديو داخلياً صغيراً (~7MB) يُقرأ خطّياً فخطر
// السباق فيها منخفض — تُضاف هنا بسطر واحد لو ظهر تعليق فيها لاحقاً.
const PRECOMPOSITE_TEMPLATES = new Set(["circle-reveal-split"]);

export function motionSignature(m, startSec, endSec) {
  return createHash("sha1").update(JSON.stringify({
    t: m.template,
    p: m.templateProps || null,
    g: m.htmlGeneratedAt || 0,
    w: [Number(startSec).toFixed(3), Number(endSec).toFixed(3)],
    o: m.seekOffset || 0,
  })).digest("hex").slice(0, 16);
}

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, {
      cwd,
      env: { ...process.env, PATH: `${ffmpegStaticDir}:${ffprobeBin}:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH || ""}` },
    });
    let err = "";
    p.stderr.on("data", (d) => { err += d.toString().slice(0, 2000); });
    p.on("close", (code) => resolve({ code, err }));
    p.on("error", (e) => resolve({ code: -1, err: String(e) }));
  });
}

export async function POST(request) {
  try {
    const { projectId, motionIndex, force = false } = await request.json();
    // نفس أصل السيرفر — القالب يحمّل gsap/أصوله عبره أثناء الرندر.
    const reqUrl = new URL(request.url);
    const baseUrl = `${reqUrl.protocol}//${reqUrl.host}`;
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });

    const motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8").catch(() => "null")) || [];
    const finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8").catch(() => "null"));
    const segments = finalSegments?.segments || [];
    if (!segments.length) return NextResponse.json({ error: "لا توجد مقاطع محفوظة" }, { status: 400 });
    const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8").catch(() => "{}")) || {};
    const fps = videoInfo.fps || 30;

    // نفس مصدر توقيت الرندر/المعاينة — لا حساب مستقل (المعاينة == الرندر).
    const plan = computeOverlayPlan({ motionCodes, segments, fps });
    const planned = plan.motions.filter((p) => p.m?.type === "motion");

    // أي الموشنات مؤهَّلة؟ (فهرس واحد لو طُلب، وإلا كلها)
    const targets = [];
    planned.forEach((p) => {
      const idx = motionCodes.indexOf(p.m);
      if (motionIndex != null && idx !== motionIndex) return;
      if (!PRECOMPOSITE_TEMPLATES.has(p.m?.template)) return;
      if (!p.m?.htmlPath) return;
      targets.push({ m: p.m, idx, startSec: p.startSec, endSec: p.endSec });
    });

    if (!targets.length) {
      return NextResponse.json({ ok: true, built: 0, skipped: "لا يوجد موشن مؤهَّل" });
    }

    const cutPath = join(projectDir, "cut.mp4");
    if (!existsSync(cutPath)) {
      return NextResponse.json({ error: "cut.mp4 غير موجود — احفظ المشروع أولاً" }, { status: 400 });
    }

    const results = [];
    for (const t of targets) {
      const sig = motionSignature(t.m, t.startSec, t.endSec);
      const outName = `motion_${t.idx}_composite.mp4`;
      const outPath = join(projectDir, "hyperframes", outName);

      // كاش: نفس البصمة + الملف موجود ⇒ لا عمل (صفر وقت على التصدير).
      if (!force && t.m.compositeSig === sig && existsSync(outPath)) {
        results.push({ idx: t.idx, cached: true, file: outName });
        continue;
      }

      const winDur = Math.max(0.5, t.endSec - t.startSec);
      const workDir = join(projectDir, "motion-composite", String(t.idx));
      await mkdir(workDir, { recursive: true });

      // ١) قصّ نافذة المتحدث من cut.mp4 ⇒ يبدأ الفيديو من 0 داخل المشهد،
      //    فلا نحتاج إزاحة داخل المحرّك (وهو لا يدعم trim للمصدر أصلاً).
      //    إعادة الترميز (لا -c copy) ضرورية: النسخ يقصّ على أقرب keyframe
      //    فينزاح المحتوى عن اللحظة المطلوبة.
      const scenePath = join(workDir, "scene.mp4");
      const trim = await run(ffmpegBin, [
        "-y", "-ss", t.startSec.toFixed(3), "-t", winDur.toFixed(3),
        "-i", cutPath, "-an",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", scenePath,
      ]);
      if (trim.code !== 0 || !existsSync(scenePath)) {
        results.push({ idx: t.idx, error: "فشل قصّ مشهد المتحدث", detail: trim.err.slice(-300) });
        continue;
      }

      // ٢) index.html = نفس motion_N.html بلا أي iframe، مع تعبئة مصدر الفيديو
      //    وضبط نافذته. المحرّك يرى <video ... class="clip" data-start> فيتولّى
      //    فكّ إطاراته إلى PNG وانتظارها — وهذا كل الغرض.
      let html = await readFile(join(projectDir, t.m.htmlPath), "utf-8");
      const before = html;
      html = html.replace(
        /<video([^>]*\bclass="[^"]*hf-scene-video[^"]*"[^>]*)>/,
        (mm, attrs) => {
          let a = attrs
            .replace(/\ssrc="[^"]*"/g, "")
            .replace(/\sdata-start="[^"]*"/g, "")
            .replace(/\sdata-duration="[^"]*"/g, "");
          return `<video${a} src="scene.mp4" data-start="0" data-duration="${winDur.toFixed(3)}">`;
        }
      );
      if (html === before) {
        results.push({ idx: t.idx, error: "لم يُعثر على عنصر hf-scene-video في HTML الموشن" });
        continue;
      }
      // القالب يشير لأصوله بمسارات ويب مطلقة (gsap، صور الخلفية…) بينما
      // FileServer الخاص بالمحرّك يخدم مجلد الرندر فقط ⇒ 404 فيموت gsap
      // ولا تُهيّأ التركيبة إطلاقاً. نوجّه كل `/motion/...` لسيرفر التطبيق
      // (نفس ما يفعله رندر الـmaster عبر baseUrl).
      // التوين الحامل (30ث) يُضاف في motion-builder ليبقى التايم لاين حيّاً حين
      // يقوده الـmaster بعد نهاية القالب. هنا يضرّ: المحرّك يأخذ مدة التركيبة من
      // tl.duration() فتصير ~38.6ث بدل نافذة الموشن ⇒ ملف طويل فارغ.
      // نزيله من نسخة البناء المسبق فقط (المسار العادي يبقى كما هو).
      html = html.replace(/^\s*tl\.to\(\{\},\s*\{\s*duration:\s*30\s*\}\s*,\s*tl\.duration\(\)\s*\+\s*0\.1\s*\);\s*$/m,
        "      /* holder tween removed for pre-composite (would inflate duration) */");

      html = html.split('"/motion/').join(`"${baseUrl}/motion/`);
      html = html.split("url(/motion/").join(`url(${baseUrl}/motion/`);
      html = html.split("url('/motion/").join(`url('${baseUrl}/motion/`);
      html = html.split('url("/motion/').join(`url("${baseUrl}/motion/`);

      await writeFile(join(workDir, "index.html"), html, "utf-8");
      await writeFile(join(workDir, "hyperframes.json"), JSON.stringify({
        $schema: "https://hyperframes.heygen.com/schema/hyperframes.json",
        paths: { blocks: ".", components: ".", assets: "." },
      }, null, 2), "utf-8");
      await writeFile(join(workDir, "meta.json"), JSON.stringify({
        id: `${projectId}-motion-${t.idx}`,
        name: `${projectId}-motion-${t.idx}`,
        createdAt: new Date().toISOString(),
      }, null, 2), "utf-8");

      // ٣) رندر المشهد وحده إلى mp4.
      await mkdir(join(projectDir, "hyperframes"), { recursive: true });
      const before2 = existsSync(outPath) ? Math.floor((await stat(outPath)).mtimeMs) : 0;
      const r = await run("npx", [
        "--yes", "hyperframes@0.5.3", "render",
        "--output", outPath, "--fps", String(fps),
      ], workDir);
      const okFile = existsSync(outPath) && Math.floor((await stat(outPath)).mtimeMs) > before2;
      if (r.code !== 0 || !okFile) {
        results.push({ idx: t.idx, error: "فشل رندر المشهد", detail: r.err.slice(-400) });
        continue;
      }

      // ٤) اختم البصمة على الموشن ليعرف الرندر أن الملف مطابق لمحتواه الحالي.
      t.m.compositeFile = `hyperframes/${outName}`;
      t.m.compositeSig = sig;
      t.m.compositeDur = +winDur.toFixed(3);
      results.push({ idx: t.idx, built: true, file: outName, dur: +winDur.toFixed(3) });
    }

    if (results.some((r) => r.built)) {
      await writeFile(join(projectDir, "motion_codes.json"), JSON.stringify(motionCodes, null, 2), "utf-8");
    }

    return NextResponse.json({
      ok: true,
      built: results.filter((r) => r.built).length,
      cached: results.filter((r) => r.cached).length,
      results,
    });
  } catch (err) {
    console.error("prebuild-motion-video error:", err);
    return serverError("project/prebuild-motion-video", err);
  }
}
