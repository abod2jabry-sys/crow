import { NextResponse } from "next/server";
import { writeFile, readFile, mkdir } from "fs/promises";
import { join } from "path";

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

    const projectDir = join(process.cwd(), "projects", projectId);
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
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

// Update audio track (volume, startTime, duration, delete)
export async function PATCH(request) {
  try {
    const { projectId, trackId, volume, startTime, duration, action } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(process.cwd(), "projects", projectId);
    const tracksPath = join(projectDir, "audio_tracks.json");
    let tracks = [];
    try {
      tracks = JSON.parse(await readFile(tracksPath, "utf-8"));
    } catch (e) {}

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
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
