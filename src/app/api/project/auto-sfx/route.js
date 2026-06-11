// Auto-add sound effects + transition cues to a project. User direction:
// "خليه لوحده يضيف الساوند افكت" — the AI decides where to drop SFX without
// requiring the user to upload anything manually.
//
// Approach: heuristic placement using the bundled stock library in
// public/sounds/. Each track is tagged `library: true` so the live overlay
// + render pipeline serve them from /sounds/<file> instead of the
// per-project audio-tracks/ folder.
//
// Placement rules (no Claude calls needed — keeps cost at zero):
//   1. `riser.wav`   at the start (build-up under the hook caption)
//   2. `whoosh.wav`  0.25s before each motion / broll / split start
//   3. `hit.wav`     at each motion's impact moment (~30% into the clip)
//   4. `shutter1.wav` at the very end of the video (sign-off click)
//
// Existing SFX in audio_tracks.json with `library: true` are replaced; user
// uploads (no library flag) are preserved.

import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { computeOverlayPlan } from "@/lib/overlay-timing";
// File → role/volume table lives in the central registry. `file` stays a
// basename; the overlay/render pipeline resolves the sub-folder via sfxUrl().
import { SFX_LIBRARY } from "@/lib/sfx-library";

export const dynamic = "force-dynamic";

function makeTrack(kind, startSec) {
  const def = SFX_LIBRARY[kind];
  return {
    id: `sfx-${kind}-${Math.round(startSec * 1000)}`,
    filename: def.file,
    library: true,             // tells overlay/render to read from /sounds/
    label: `auto:${kind}`,
    startTime: Math.max(0, +startSec.toFixed(3)),
    duration: def.duration,
    volume: def.volume,
    auto: true,                // marks this entry as AI-placed (re-runnable)
  };
}

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(process.cwd(), "projects", projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    const finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
    const segments = finalSegments?.segments || [];
    if (segments.length === 0) {
      return NextResponse.json({ error: "لا توجد مقاطع محفوظة" }, { status: 400 });
    }
    const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8").catch(() => "{}")) || {};
    const motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8").catch(() => "null")) || [];
    const captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8").catch(() => "null")) || [];

    const totalSec = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
    const fps = videoInfo.fps || 30;
    const plan = computeOverlayPlan({ motionCodes, segments, fps });

    const newTracks = [];

    // 1) Riser under the hook — fades in from t=0. ك٥: غير مشروط — كل هوك
    //    لازم يكون فيه رايزر، حتى لو الكابشن ما عنده endTime.
    newTracks.push(makeTrack("riser", 0));

    // 2) Whoosh 0.25s BEFORE each broll / split starts. (skill-port بند ١:
    //    الموشن صار له motion-in/out بدل whoosh — الـ whoosh للبي رول/السبلت فقط.)
    for (const b of plan.brolls) {
      const swooshStart = b.startSec - 0.25;
      if (swooshStart >= 0 && swooshStart < totalSec - 0.2) {
        newTracks.push(makeTrack("whoosh", swooshStart));
      }
    }

    // 2b) Motion-in / motion-out for every motion (skill-port بند ١).
    //     motion-in builds suspense 1.0s before the scene appears;
    //     motion-out prepares the exit 1.0s before the scene clears.
    for (const m of plan.motions) {
      newTracks.push(makeTrack("motionIn",  Math.max(0, m.startSec - 1.0)));
      newTracks.push(makeTrack("motionOut", Math.max(0, m.endSec   - 1.0)));
    }

    // 3) Impact hit ~30% into each motion (when the focal element lands).
    for (const m of plan.motions) {
      const dur = m.endSec - m.startSec;
      const hitTime = m.startSec + Math.min(0.6, dur * 0.3);
      if (hitTime > 0 && hitTime < totalSec - 0.2) {
        newTracks.push(makeTrack("hit", hitTime));
      }
    }

    // 4) Shutter sign-off at the very end so the cut feels finished.
    if (totalSec > 1) {
      newTracks.push(makeTrack("shutter", Math.max(0, totalSec - 0.3)));
    }

    // Merge: keep manual uploads + replace previous auto entries.
    const tracksPath = join(projectDir, "audio_tracks.json");
    let existing = [];
    try {
      existing = JSON.parse(await readFile(tracksPath, "utf-8"));
    } catch {}
    const userKept = (existing || []).filter(t => !t.auto);
    const merged = [...userKept, ...newTracks];

    await writeFile(tracksPath, JSON.stringify(merged, null, 2), "utf-8");

    return NextResponse.json({
      success: true,
      added: newTracks.length,
      kept: userKept.length,
      total: merged.length,
      summary: newTracks.map(t => ({ kind: t.label, startTime: t.startTime })),
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
