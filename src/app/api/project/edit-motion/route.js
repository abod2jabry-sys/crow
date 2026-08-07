import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { withProjectLock } from "@/lib/project-lock";
import { internalHeaders } from "@/lib/internal-key";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// تعديل موشن مولّد بالـ AI (نص أو صورة) ثم إعادة توليد الـ HTML بالنص/الصورة
// الجديدة. الموشن الـ AI ليس قالباً، فلا يصلح له edit-motion-text (المخصّص
// للقوالب) — هذا مساره. يُحدّث props حسب نوع الموشن، يكتب motion_codes، ثم
// يستدعي generate-motion-html ليُعاد بناء الـ motion_N.html (معاينة == رندر).
export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "bad json" }, { status: 400 }); }
  const { projectId, motionIndex, newText, imageSearch, imageUrl } = body || {};
  if (!projectId || motionIndex == null) {
    return NextResponse.json({ error: "projectId و motionIndex مطلوبين" }, { status: 400 });
  }
  const reqUrl = new URL(request.url);
  const base = `${reqUrl.protocol}//${reqUrl.host}`;

  return await withProjectLock(projectId, async () => {
    const projectDir = join(PROJECTS_ROOT, projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    if (!existsSync(motionPath)) {
      return NextResponse.json({ error: "motion_codes.json غير موجود" }, { status: 404 });
    }
    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    const motion = motionCodes[motionIndex];
    if (!motion || motion.type !== "motion") {
      return NextResponse.json({ error: "الفهرس لا يشير لموشن" }, { status: 400 });
    }

    const props = motion.props || (motion.props = {});
    const mt = props.motionType || motion.motionType || "";
    let changed = false;

    // ── تعديل النص ── نحدّث الحقل النصي الأساسي حسب نوع الموشن + نجعل الوصف هو
    // النص المطلوب، فالـ HTML المُعاد توليده يعرض النص الجديد حرفياً.
    if (newText != null && String(newText).trim()) {
      const t = String(newText).trim();
      const words = t.split(/\s+/).filter(Boolean);
      if (mt === "counter" || mt === "gauge" || mt === "progress_bar") {
        props.label = t;
      } else if (mt === "big_word") {
        props.word = words[0] || t;
        if (words.length > 1) props.subtext = words.slice(1).join(" ");
      } else if (mt === "typewriter" || mt === "quote") {
        props.text = t;
      } else if (mt === "kinetic") {
        props.words = words.map((w) => ({ text: w, highlight: false }));
      } else if (mt === "reveal_text" || mt === "phase") {
        const key = mt === "phase" ? "phases" : "lines";
        props[key] = words.length > 3
          ? [{ text: words.slice(0, Math.ceil(words.length / 2)).join(" "), highlight: false },
             { text: words.slice(Math.ceil(words.length / 2)).join(" "), highlight: true }]
          : [{ text: t, highlight: true }];
      } else if (mt === "list") {
        props.items = t.split(/[،\n,]+/).map((s) => s.trim()).filter(Boolean);
      } else {
        props.label = t; // افتراضي
      }
      motion.motionDescription = t; // الوصف = النص المطلوب → يقود إعادة التصميم بدقّة
      changed = true;
    }

    // ── تبديل الصورة ──
    if (imageUrl) { props.imageUrl = imageUrl; delete props.imageSearch; changed = true; }
    else if (imageSearch) { props.imageSearch = imageSearch; delete props.imageUrl; changed = true; }

    if (!changed) {
      return NextResponse.json({ error: "محتاج newText أو imageSearch/imageUrl" }, { status: 400 });
    }

    motion.props = props;
    await writeFile(motionPath, JSON.stringify(motionCodes, null, 2), "utf-8");

    // أعد توليد الـ HTML بالنص/الصورة الجديدة عبر نفس مسار التوليد (معاينة==رندر).
    let gd = {};
    try {
      const g = await fetch(`${base}/api/project/generate-motion-html`, {
        method: "POST",
        headers: internalHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ projectId, motionIndex }),
      });
      gd = await g.json().catch(() => ({}));
      if (!g.ok) {
        return NextResponse.json({ error: "فشل إعادة توليد الموشن: " + (gd.error || g.status) }, { status: 502 });
      }
    } catch (e) {
      return NextResponse.json({ error: "فشل إعادة توليد الموشن: " + (e.message || String(e)) }, { status: 502 });
    }

    return NextResponse.json({ success: true, motionIndex, motionType: mt, htmlPath: gd.htmlPath, props });
  });
}
