import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { claudeChat } from "@/lib/claude";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Generate a fully designed HyperFrames composition (HTML) for ONE motion.
// User direction (May 2026): no preset patterns. The AI designs each motion
// from scratch, constrained only by the harness contract:
//   - Stage is a 1080×1920 portrait
//   - HF.boot({ build({ layers, c, params, tl, dur, autoFit }) { ... } })
//     wires palette + Ken Burns + postMessage seek into the parent app
//   - Composition lives at:
//       projects/<id>/hyperframes/motion_<idx>.html
//   - Served via /api/video?id=...&type=file&filename=hyperframes/motion_<idx>.html
//
// The "distribution rule" (how many motions per video, where they go) is
// owned by the existing motion-selection pipeline and is NOT touched here.
// This endpoint only owns the visual design of an INDIVIDUAL motion.

function buildPrompt(motion, segmentText, durationSec, bgSeed, siblingHints) {
  const props = motion?.props || {};
  const desc = motion.motionDescription || props.motionType || "موشن";
  const focal = props.word || props.highlighted || props.title
    || props.text || props.label || props.support || props.mainText
    || (props.number != null ? String(props.number) + (props.suffix || "%") : "")
    || segmentText;

  // Coordination block — when siblings exist (other motions in the same
  // project), the AI is told what they look like so the new design picks up
  // the same visual language (similar typography weights, spacing, layout
  // family) without slavishly copying. User rule: motions in one video
  // should look like a coordinated set, not a random collection.
  const siblingBlock = (siblingHints && siblingHints.length > 0)
    ? `\nالموشنات الأخرى في نفس الفيديو (تنسيق بصري مشترك مطلوب):\n${siblingHints.map((h, i) => `  ${i + 1}. ${h}`).join("\n")}\nالقاعدة: حافظ على نفس عائلة التصميم (وزن الخط، نسب الحركة، أسلوب التظليل) — اختلاف خفيف مسموح، لكن لا يبدو كأنه من فيديو ثاني.\n`
    : "";

  return `أنت مصمم موشن جرافيك حر التفكير. اكتب composition واحد من HyperFrames لمشهد فيديو عمودي ١٠٨٠×١٩٢٠ يستمر ${durationSec.toFixed(2)} ثانية.${siblingBlock}

السياق:
- نص المتحدث في هذا المقطع: «${segmentText || "—"}»
- وصف الموشن المطلوب: «${desc}»
- الكلمة/الرقم البطل (focal): «${focal || "—"}»
- لغة المحتوى: عربية (RTL)
- الخلفية وألوان البالتة محددة من قبل الـ harness عبر bgSeed=${bgSeed}

القواعد التقنية الصارمة:
1) المخرج المسموح فقط: <script> واحد يحوي:
   HF.boot({ build({ layers, c, params, tl, dur, autoFit, W, H }) { /* تصميمك هنا */ } });
2) لا تكتب <html>، <head>، <body>، ولا أي link/script خارجي. الـ HTML والـ harness جاهزان.
3) أنشئ كل عناصر المشهد كـ DOM tree داخل المتغير layers (مثل: const el = document.createElement('div'); ... layers.appendChild(el);)
4) أضف كل الحركات على tl (gsap timeline موقوف، يتقدم بالـ seek). استخدم tl.to / tl.from / tl.fromTo / tl.set
5) استخدم ألوان البالتة من المتغير c: c.text, c.textSub, c.accent, c.highlight, c.highlightText, c.shape, c.tone (light/dark)
6) لا تستورد خطوط — استخدم الخط الافتراضي
7) القياسات بالبيكسل على ١٠٨٠×١٩٢٠. منطقة الأمان: top بين 240 و 1536
8) لا تستخدم setInterval / requestAnimationFrame — كل شيء عبر tl
9) تجنب TypeScript / JSX — JS عادي فقط
10) قاعدة صارمة لتحريك أي قيمة عددية (عداد، نسبة، مؤشر قوس، إلخ): لا تستخدم tl.to(proxy, { value, onUpdate }) لكائن JS عادي — هذا لا يحدث أثناء seek على timeline موقوف. بدله، استخدم tl.eventCallback مع حساب يدوي:
   const easeFn = gsap.parseEase("power2.inOut");
   tl.eventCallback("onUpdate", () => {
     const tNow = tl.time();
     const localT = Math.max(0, Math.min(1, (tNow - START) / DURATION));
     const v = FROM + easeFn(localT) * (TO - FROM);
     // ثم اكتب v للعنصر مثلاً numDiv.textContent = Math.round(v) + "%";
   });
   (هذي القاعدة لازمة لأن المحرر يقرأ playhead الفيديو ويبعث seek، فلازم كل قيمة تنحسب من tl.time() مباشرة)
11) صمّم بحرية: يمكن أن يكون شكل الموشن أي شيء (بطاقة، رقم كبير، نص متحرك، رسوم بيانية، مخطط، اقتباس، مقارنة، سلسلة كلمات، رمز/أيقونة، إلخ). المهم يخدم الرسالة ويجذب البصر.

أعد فقط الـ <script>...</script> بدون أي شرح أو نص خارجي.`;
}

export async function POST(request) {
  try {
    const { projectId, motionIndex } = await request.json();
    if (!projectId || motionIndex === undefined || motionIndex === null) {
      return NextResponse.json({ error: "projectId و motionIndex مطلوبين" }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    const segPath = join(projectDir, "final_segments.json");
    if (!existsSync(motionPath)) {
      return NextResponse.json({ error: "motion_codes.json غير موجود" }, { status: 404 });
    }

    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    if (motionIndex < 0 || motionIndex >= motionCodes.length) {
      return NextResponse.json({ error: "index خارج النطاق" }, { status: 400 });
    }
    const motion = motionCodes[motionIndex];
    if (motion.type !== "motion") {
      return NextResponse.json({ error: "الفهرس لا يشير لموشن" }, { status: 400 });
    }

    // Resolve the segment that contains this motion to grab its spoken text
    // (gives the AI real context to design around).
    let segmentText = "";
    let durationSec = 3.0;
    if (motion.customDuration && motion.customDuration > 0) durationSec = motion.customDuration;
    if (existsSync(segPath)) {
      const segData = JSON.parse(await readFile(segPath, "utf-8"));
      const segs = segData.segments || [];
      let seg = null;
      if (motion.originalStartTime != null) {
        seg = segs.find(s => motion.originalStartTime >= s.start && motion.originalStartTime <= s.end);
      }
      if (!seg && motion.segmentIndex != null) seg = segs[motion.segmentIndex];
      if (seg) segmentText = seg.text || "";
    }

    // Coordinate with sibling motions: pin bgSeed to the FIRST motion's
    // seed (so all motions in a project share the same palette family).
    // Sibling hints give the AI a glimpse of prior motion designs so the
    // new one doesn't visually contradict them.
    const firstMotion = motionCodes.find(m => m?.type === "motion");
    const sharedSeed = firstMotion?.props?.bgSeed ?? motion?.props?.bgSeed ?? motion.segmentIndex ?? motionIndex;
    const bgSeed = sharedSeed;
    const siblingHints = motionCodes
      .filter((m, i) => i !== motionIndex && m?.type === "motion" && m.motionDescription)
      .slice(0, 3)
      .map(m => {
        const f = m?.props?.word || m?.props?.highlighted || m?.props?.title || m?.props?.label || (m?.props?.number != null ? String(m.props.number) + (m.props.suffix || "%") : "—");
        return `وصف: «${m.motionDescription}» / focal: «${f}»`;
      });
    const prompt = buildPrompt(motion, segmentText, durationSec, bgSeed, siblingHints);

    let aiText = "";
    try {
      aiText = await claudeChat(prompt, {
        max_tokens: 4000,
        temperature: 0.85,
        model: process.env.MOTION_DESIGN_MODEL || undefined,
      });
    } catch (e) {
      return NextResponse.json({ error: "فشل توليد التصميم: " + (e.message || String(e)) }, { status: 502 });
    }

    // Extract the raw JS body. The AI sometimes wraps in ```js ... ``` fences,
    // sometimes in <script>…</script>, sometimes BOTH or nests <script>. We
    // strip all wrappers and rebuild a single <script> tag ourselves.
    let body = aiText.trim();
    // Remove markdown fences first.
    body = body.replace(/^```[a-z]*\s*\n?/i, "").replace(/```\s*$/i, "");
    // Pull the inside of the OUTERMOST <script>…</script> if any. Use the
    // last </script> in the response so we cover the case where the AI
    // emitted <script><script>… (a frequent quirk).
    const firstOpen = body.search(/<script\b[^>]*>/i);
    const lastClose = body.lastIndexOf("</script>");
    if (firstOpen !== -1 && lastClose !== -1 && lastClose > firstOpen) {
      // Strip every <script ...> tag inside the slice, keeping pure JS.
      body = body.slice(firstOpen, lastClose);
      body = body.replace(/<script\b[^>]*>/gi, "");
    }
    body = body.trim();
    const inlineScript = `<script>\n${body}\n</script>`;

    const focal = motion?.props?.word || motion?.props?.highlighted || motion?.props?.title || "motion";
    // Bake the params into the page so the harness picks them up regardless
    // of how the iframe URL is composed by the editor.
    const bakedParams = `<script>HF_BAKED_PARAMS = ${JSON.stringify({ bgSeed, duration: durationSec })};</script>`;
    const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=1080,initial-scale=1" />
<title>Motion ${motionIndex} — ${focal.toString().slice(0, 32)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; background: transparent; overflow: hidden; font-family: 'IBM Plex Sans Arabic', 'Cairo', system-ui, Arial, sans-serif; }
</style>
${bakedParams}
<script src="/motion/hyperframes/lib/gsap.min.js"></script>
<script src="/motion/hyperframes/lib/harness.js"></script>
</head>
<body>
${inlineScript}
</body>
</html>
`;

    const outDir = join(projectDir, "hyperframes");
    if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
    const outPath = join(outDir, `motion_${motionIndex}.html`);
    await writeFile(outPath, html, "utf-8");

    // Stamp the motion entry so the overlay knows it has a custom design.
    motion.htmlPath = `hyperframes/motion_${motionIndex}.html`;
    motion.htmlGeneratedAt = Date.now();
    await writeFile(motionPath, JSON.stringify(motionCodes, null, 2), "utf-8");

    return NextResponse.json({
      success: true,
      htmlPath: motion.htmlPath,
      bytes: html.length,
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
