import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { denyIfNotOwner } from "@/lib/ownership";
import { writeFile, readFile, mkdir } from "fs/promises";
import { join } from "path";
import { SFX_LIBRARY } from "@/lib/sfx-library";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const formData = await request.formData();
    const projectId = formData.get("projectId");
    const file = formData.get("file");
    const startTime = parseFloat(formData.get("startTime") || "0");
    const volume = parseFloat(formData.get("volume") || "0.5");
    const duration = parseFloat(formData.get("duration") || "5");
    const label = formData.get("label") || "مؤثر صوتي";

    if (!projectId || !file) {
      return NextResponse.json({ error: "projectId و file مطلوبين" }, { status: 400 });
    }
    // multipart لا تمرّ ببوابة الملكية بالـmiddleware (تقرأ JSON فقط) — نفحص هنا.
    const denied = await denyIfNotOwner(NextResponse, request, String(projectId));
    if (denied) return denied;

    const projectDir = join(PROJECTS_ROOT, projectId);
    const audioDir = join(projectDir, "audio-tracks");
    await mkdir(audioDir, { recursive: true });

    // Save file
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const ext = file.name.split(".").pop() || "mp3";
    const filename = `audio_${Date.now()}.${ext}`;
    await writeFile(join(audioDir, filename), buffer);

    // Load or create audio tracks list
    const tracksPath = join(projectDir, "audio_tracks.json");
    let tracks = [];
    try {
      tracks = JSON.parse(await readFile(tracksPath, "utf-8"));
    } catch (e) {}

    tracks.push({
      id: `audio-${Date.now()}`,
      filename,
      label,
      startTime,
      duration,
      volume,
      originalName: file.name,
    });

    await writeFile(tracksPath, JSON.stringify(tracks, null, 2));

    return NextResponse.json({ success: true, tracks });
  } catch (err) {
    console.error("Upload audio error:", err);
    return serverError("project/upload-audio", err);
  }
}

// Update audio track (volume, startTime, duration, delete)
export async function PATCH(request) {
  try {
    const { projectId, trackId, volume, startTime, duration, action, kind } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(PROJECTS_ROOT, projectId);
    const tracksPath = join(projectDir, "audio_tracks.json");
    let tracks = [];
    try {
      tracks = JSON.parse(await readFile(tracksPath, "utf-8"));
    } catch (e) {}

    // إضافة مؤثر من مكتبة الموقع (يستعمله شات الـ AI) — نفس شكل مسارات auto-sfx.
    if (action === "add-library") {
      const def = SFX_LIBRARY[kind];
      if (!def) return NextResponse.json({ error: "نوع مؤثر غير معروف" }, { status: 400 });
      tracks.push({
        id: `sfx-chat-${kind}-${Date.now()}`,
        filename: def.file,
        library: true,
        label: `chat:${kind}`,
        startTime: Math.max(0, +(+startTime || 0).toFixed(3)),
        duration: def.duration,
        volume: volume != null ? Math.max(0, Math.min(1, +volume)) : def.volume,
      });
      await writeFile(tracksPath, JSON.stringify(tracks, null, 2));
      return NextResponse.json({ success: true, tracks });
    }

    if (action === "delete") {
      tracks = tracks.filter(t => t.id !== trackId);
    } else {
      const track = tracks.find(t => t.id === trackId);
      if (track) {
        if (volume !== undefined) track.volume = volume;
        if (startTime !== undefined) track.startTime = startTime;
        if (duration !== undefined) track.duration = duration;
      }
    }

    await writeFile(tracksPath, JSON.stringify(tracks, null, 2));
    return NextResponse.json({ success: true, tracks });
  } catch (err) {
    return serverError("project/upload-audio", err);
  }
}
