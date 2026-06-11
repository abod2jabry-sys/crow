import { NextResponse } from "next/server";
import { readFile, writeFile, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { buildMotionTemplate, isKnownTemplate } from "@/lib/motion-builder";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// edit-motion-text — change the words shown inside a TEMPLATE motion from the AI
// chat ("عدّل الكلمة الفلانية لكذا" / "خلي النص يقول كذا"). Updates the motion's
// templateProps words, pins templateOverride so the choice + edited words survive
// future rebuilds (and the no-repeat variety pass), then rebuilds the composition.
//
// Input: { projectId, motionIndex, find?, replace?, newText? }
//   - newText: replace the whole headline with these words.
//   - find/replace: swap one matching word (exact, tatweel-insensitive, or substring).

export async function POST(request) {
  try {
    const { projectId, motionIndex, find, replace, newText } = await request.json();
    if (!projectId || motionIndex == null) {
      return NextResponse.json({ error: "projectId و motionIndex مطلوبين" }, { status: 400 });
    }
    // Share the same per-project lock as build-motion-template so edits and builds
    // never interleave their motion_codes.json writes.
    return await withProjectLock(projectId, () => editOne(projectId, motionIndex, { find, replace, newText }));
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}

async function editOne(projectId, motionIndex, { find, replace, newText }) {
  try {
    const projectDir = join(process.cwd(), "projects", projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    if (!existsSync(motionPath)) {
      return NextResponse.json({ error: "motion_codes.json غير موجود" }, { status: 404 });
    }

    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    const motion = motionCodes[motionIndex];
    if (!motion || motion.type !== "motion") {
      return NextResponse.json({ error: "الفهرس لا يشير لموشن" }, { status: 400 });
    }
    if (motion.critical || motion.engine === "critical") {
      return NextResponse.json({ error: "نص اللحظة الحرجة يأتي من الكابشن المنطوق — يُعدّل من تبويب التفريغ، مو من هنا." }, { status: 200 });
    }
    const template = motion.template;
    if (!template || !isKnownTemplate(template)) {
      return NextResponse.json({ error: "هذا الموشن غير مبني من قالب قابل لتعديل النص." }, { status: 200 });
    }

    const cfg = { ...(motion.templateProps || {}) };
    const wordsKey = template === "circle-pop" ? "headline_words" : "words";
    let words = Array.isArray(cfg[wordsKey]) ? [...cfg[wordsKey]] : [];
    const stripTatweel = (s) => String(s).replace(/ـ/g, "");

    if (newText != null && String(newText).trim()) {
      words = String(newText).trim().split(/\s+/).filter(Boolean);
    } else if (find != null) {
      const f = stripTatweel(find).trim();
      let changed = false;
      words = words.map((w) => {
        if (changed) return w;
        const bare = stripTatweel(w);
        if (bare === f || bare.includes(f)) { changed = true; return replace != null ? String(replace) : w; }
        return w;
      });
      if (!changed) {
        return NextResponse.json({
          error: `ما لقيت كلمة «${find}» في الموشن. كلماته الحالية: «${words.join(" ")}»`,
        }, { status: 200 });
      }
    } else {
      return NextResponse.json({ error: "محتاج newText أو find/replace" }, { status: 400 });
    }

    if (!words.length) {
      return NextResponse.json({ error: "النص الجديد فاضي" }, { status: 200 });
    }
    cfg[wordsKey] = words;
    if (cfg.highlight_idx != null && cfg.highlight_idx >= words.length) cfg.highlight_idx = words.length - 1;

    // Rebuild the composition with the edited words.
    let built;
    try {
      built = await buildMotionTemplate(template, cfg);
    } catch (e) {
      return NextResponse.json({ error: "فشل إعادة بناء الموشن: " + (e.message || String(e)) }, { status: 502 });
    }

    const outDir = join(projectDir, "hyperframes");
    if (!existsSync(outDir)) await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, `motion_${motionIndex}.html`), built.html, "utf-8");

    const t = built.timing;
    motion.templateOverride = template; // pin: edited text + template survive rebuilds/variety
    motion.templateProps = cfg;
    motion.htmlPath = `hyperframes/motion_${motionIndex}.html`;
    motion.htmlGeneratedAt = Date.now();
    motion.engine = "template";
    motion.template = template;
    motion.cutLocal = t.cutLocal;
    motion.clearedLocal = t.clearedLocal;
    motion.noKineticHandoff = t.noKineticHandoff;
    motion.seekOffset = t.seekOffset;
    motion.customDuration = t.visibleDuration;
    await writeJsonAtomic(motionPath, motionCodes);

    return NextResponse.json({ success: true, motionIndex, template, words, wordsText: words.join(" ") });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
