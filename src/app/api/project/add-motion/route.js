// Append a brand-new motion entry to motion_codes.json — used by the AI
// agent's `add_motion` tool. The pre-existing /regenerate-motion only
// updates an EXISTING index, so when the agent tried to "add" a new motion
// it passed motionIndex = motionCodes.length and the regenerate route
// rejected it with "index خارج النطاق". User reported "تاكد اذا قلتله ضيف
// موشن معين ينفذ لاني مو جالس ينفذ" — this endpoint is the fix.
//
// What this does:
//   1. Loads motion_codes.json + final_segments.json
//   2. Builds a new motion entry pinned to the requested segmentIndex
//   3. Rejects the addition if it would overlap an existing overlay
//      (motion / broll / split) — agent prompt already warns Claude, this is
//      the server-side guard so the user never sees two clips fight.
//   4. Writes the new entry, returns its index so the client can trigger
//      generate-motion-html for the AI HTML body.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile, rename } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { computeOverlayPlan, MOTION_DEFAULT_SEC } from "@/lib/overlay-timing";
import { isKnownTemplate } from "@/lib/motion-builder";

export const dynamic = "force-dynamic";

async function atomicWriteJSON(filePath, data) {
  const tmp = filePath + ".tmp";
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, filePath);
}

export async function POST(request) {
  try {
    const body = await request.json();
    const {
      projectId,
      segmentIndex,
      motionType = "list",
      motionDescription = "موشن جرافكس",
      customStartTime,
      customDuration,
      templateOverride, // مكتبة الموشن: قالب مثبّت (مثل gold-price)
      templateProps,    // نص/إعدادات القالب (words, highlight_idx …)
    } = body;

    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    const motionPath = join(projectDir, "motion_codes.json");
    const segmentsPath = join(projectDir, "final_segments.json");
    const videoInfoPath = join(projectDir, "video_info.json");

    if (!existsSync(motionPath) || !existsSync(segmentsPath)) {
      return NextResponse.json({ error: "ملفات المشروع غير مكتملة" }, { status: 404 });
    }

    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    const finalData = JSON.parse(await readFile(segmentsPath, "utf-8"));
    const segments = finalData?.segments || [];
    const fps = await readFile(videoInfoPath, "utf-8")
      .then((t) => JSON.parse(t).fps || 30)
      .catch(() => 30);

    // ك٦: لا نرفض الفهرس الخارج عن النطاق — نصلّحه (clamp) حتى يُضاف الموشن
    // فعلاً بدل ما يفشل. والهوك (0/1) ممنوع → ننقله لأول مقطع صالح (2).
    if (segments.length < 1) {
      return NextResponse.json({ error: "لا توجد مقاطع بعد" }, { status: 400 });
    }
    let segIdx = Number(segmentIndex);
    // إفلات من مكتبة الموشن يمرّر customStartTime بلا segmentIndex — نشتق
    // المقطع من الوقت (نفس منطق update-broll) بدل الافتراضي الثابت (٢) الذي
    // كان يجعل كل الموشنات المضافة تُثبَّت على أول مقطع = نفس الثانية.
    if (Number.isNaN(segIdx) && customStartTime != null) {
      const st = Number(customStartTime);
      let idx = segments.findIndex((s) => s.start <= st && s.end >= st);
      if (idx < 0) {
        let bestDist = Infinity;
        segments.forEach((s, i) => {
          const dist = Math.min(Math.abs(s.start - st), Math.abs(s.end - st));
          if (dist < bestDist) { bestDist = dist; idx = i; }
        });
      }
      segIdx = idx;
    }
    if (Number.isNaN(segIdx)) segIdx = 2;
    if (segIdx >= segments.length) segIdx = segments.length - 1;
    if (segIdx < 0) segIdx = 0;
    if (segIdx <= 1) {
      // الهوك محجوز — انقل لأول مقطع غير هوك بدل الرفض.
      if (segments.length <= 2) {
        return NextResponse.json({ error: "الفيديو قصير جداً — كله هوك، ما فيه مكان للموشن" }, { status: 400 });
      }
      segIdx = 2;
    }

    const seg = segments[segIdx];
    const startTime = (customStartTime != null && customStartTime > 0)
      ? Number(customStartTime)
      : (seg.start || 0);
    const duration = (customDuration != null && customDuration > 0)
      ? Math.min(Number(customDuration), MOTION_DEFAULT_SEC)
      : MOTION_DEFAULT_SEC;

    // Build a candidate motion that mirrors the shape generate-motion-html
    // expects (segmentIndex + props.bgSeed + motionType). htmlPath is left
    // empty so HyperframesMotionOverlay's auto-generation hook fires and
    // produces the AI-designed HTML on first preview.
    const candidate = {
      type: "motion",
      segmentIndex: segIdx,
      motionType,
      motionDescription,
      customStartTime: startTime,
      customDuration: duration,
      props: {
        motionType,
        bgSeed: motionCodes[0]?.props?.bgSeed ?? segIdx,
      },
      addedBy: templateOverride ? "motion-library" : "ai-agent",
    };

    // مكتبة الموشن: قالب مثبّت يفوز على اختيار الـselector ويبقى عبر إعادة
    // البناء/تنوّع القوالب (build-motion-template يقرأ templateOverride).
    if (templateOverride && isKnownTemplate(templateOverride)) {
      candidate.templateOverride = templateOverride;
      if (templateProps && typeof templateProps === "object") {
        candidate.templateProps = templateProps;
      }
    }

    // Overlap guard: simulate what the planner WOULD do if we added this
    // entry. If the planner drops it (collides with motion, too short
    // after shrinking, or no kept-segment overlap) we refuse — the agent
    // is supposed to pick a free slot, not paint over existing overlays.
    const simulated = [...motionCodes, candidate];
    const plan = computeOverlayPlan({ motionCodes: simulated, segments, fps });
    const newKey = `motion|${candidate.filename || ""}|${candidate.segmentIndex}`;
    const dropped = plan.dropped.find((d) => d.key === newKey);
    const collidesWith = plan.motions.find((m) => m.m === candidate)
      ? null
      : plan.motions.find((m) => {
        const candStart = startTime;
        const candEnd = startTime + duration;
        return !(m.endSec <= candStart || m.startSec >= candEnd);
      });
    if (dropped) {
      return NextResponse.json({
        error: `لن يظهر الموشن في الرندر (${dropped.reason}) — اختر segmentIndex مختلفاً`,
      }, { status: 409 });
    }
    if (collidesWith) {
      return NextResponse.json({
        error: "هذا الوقت فيه موشن آخر — اختر segmentIndex بعيد عنه أو احذف القديم",
        conflict: true,
      }, { status: 409 });
    }

    motionCodes.push(candidate);
    await atomicWriteJSON(motionPath, motionCodes);

    return NextResponse.json({
      success: true,
      motionIndex: motionCodes.length - 1,
      motion: candidate,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message || String(err) }, { status: 500 });
  }
}
