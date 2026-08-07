import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { writeFile, readFile, rename } from "fs/promises";
import { withProjectLock } from "@/lib/project-lock";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";

// Atomic write: write to .tmp first, then rename. Prevents the classic
// corruption where a concurrent writer's partial bytes merge with ours.
async function atomicWriteJSON(filePath, data) {
  const tmp = filePath + ".tmp";
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, filePath);
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, motionIndex, customStartTime, customDuration, type: newType, motionCodes: newMotionCodes, action, transform, transition } = body;

    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    const motionPath = join(projectDir, "motion_codes.json");

    if (!existsSync(motionPath)) {
      return NextResponse.json({ error: "ملف motion_codes غير موجود" }, { status: 404 });
    }

    // إصلاح السباق: كل المسارات هنا read-modify-write على motion_codes —
    // نسلسلها تحت قفل المشروع (الكتابة ذرّية أصلاً عبر atomicWriteJSON).
    return await withProjectLock(projectId, async () => {
    // Bulk replace mode (used by AI to remove items)
    if (Array.isArray(newMotionCodes)) {
      await atomicWriteJSON(motionPath, newMotionCodes);
      return NextResponse.json({ success: true, motionCodes: newMotionCodes });
    }

    // Delete mode
    if (action === "delete" && motionIndex !== undefined) {
      const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
      motionCodes.splice(motionIndex, 1);
      await atomicWriteJSON(motionPath, motionCodes);
      return NextResponse.json({ success: true, motionCodes });
    }

    if (motionIndex === undefined) {
      return NextResponse.json({ error: "motionIndex مطلوب" }, { status: 400 });
    }

    const motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    if (motionIndex < 0 || motionIndex >= motionCodes.length) {
      return NextResponse.json({ error: "motionIndex خارج النطاق" }, { status: 400 });
    }

    // Update type (broll <-> split conversion)
    if (newType && (newType === 'broll' || newType === 'split' || newType === 'motion')) {
      motionCodes[motionIndex].type = newType;
    }

    // Update transition (per-broll flash preset). "none" is a valid value to
    // disable the entry flash. We do not validate the string here so legacy
    // / future preset ids work without code edits.
    if (typeof transition === "string") {
      motionCodes[motionIndex].transition = transition;
    }

    // Update timing
    if (customStartTime !== undefined) {
      motionCodes[motionIndex].customStartTime = parseFloat(customStartTime);
    }
    if (customDuration !== undefined) {
      motionCodes[motionIndex].customDuration = Math.max(0.5, parseFloat(customDuration));
    }
    // Update visual transform (scale / X / Y / rotate). User asked: "بدي
    // امكانية بتحريك اللقطات الموجود في التايم لاين كبيرول اكبرها او صغرها".
    // We store sane bounds so a stray slider can't push a clip off-screen
    // permanently. clamp scale to [0.2, 3], offsets to [-100, 100] (% of
    // stage), rotation to [-180, 180].
    if (transform && typeof transform === "object") {
      const cur = motionCodes[motionIndex].transform || {};
      const clamp = (v, lo, hi, fallback) => {
        const n = parseFloat(v);
        if (Number.isNaN(n)) return fallback;
        return Math.min(hi, Math.max(lo, n));
      };
      motionCodes[motionIndex].transform = {
        scale:   transform.scale   !== undefined ? clamp(transform.scale,   0.2,    3, cur.scale ?? 1) : (cur.scale ?? 1),
        offsetX: transform.offsetX !== undefined ? clamp(transform.offsetX, -100, 100, cur.offsetX ?? 0) : (cur.offsetX ?? 0),
        offsetY: transform.offsetY !== undefined ? clamp(transform.offsetY, -100, 100, cur.offsetY ?? 0) : (cur.offsetY ?? 0),
        rotate:  transform.rotate  !== undefined ? clamp(transform.rotate,  -180, 180, cur.rotate ?? 0) : (cur.rotate ?? 0),
      };
    }

    // Recalculate segmentIndex based on new startTime
    if (customStartTime !== undefined) {
      try {
        const finalData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
        const segs = finalData.segments || [];
        const st = parseFloat(customStartTime);
        const matchIdx = segs.findIndex(s => s.start <= st && s.end >= st);
        if (matchIdx >= 0) {
          motionCodes[motionIndex].segmentIndex = matchIdx;
        } else {
          // Find closest
          let bestDist = Infinity;
          let bestIdx = 0;
          segs.forEach((s, i) => {
            const dist = Math.min(Math.abs(s.start - st), Math.abs(s.end - st));
            if (dist < bestDist) { bestDist = dist; bestIdx = i; }
          });
          motionCodes[motionIndex].segmentIndex = bestIdx;
        }
      } catch(e) {}
    }

    await atomicWriteJSON(motionPath, motionCodes);

    return NextResponse.json({
      success: true,
      updated: {
        customStartTime: motionCodes[motionIndex].customStartTime,
        customDuration: motionCodes[motionIndex].customDuration,
        segmentIndex: motionCodes[motionIndex].segmentIndex,
      }
    });
    }); // نهاية withProjectLock
  } catch (err) {
    return serverError("project/update-broll", err);
  }
}
