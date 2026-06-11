import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { join } from "path";
import { existsSync, statSync } from "fs";

export const dynamic = "force-dynamic";


export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");

  if (!projectId) {
    return NextResponse.json({ error: "مطلوب معرف المشروع" }, { status: 400 });
  }

  const projectDir = join(process.cwd(), "projects", projectId);
  const metaPath = join(projectDir, "meta.json");

  if (!existsSync(metaPath)) {
    return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
  }

  const meta = JSON.parse(await readFile(metaPath, "utf-8"));

  // Gather all available data
  const result = { ...meta };

  const files = [
    ["video_info.json", "videoInfo"],
    ["silences.json", "silences"],
    ["speech_blocks.json", "speechBlocks"],
    ["segments_decision.json", "decisions"],
    ["final_segments.json", "segmentData"],
    ["captions.json", "captions"],
    ["headlines.json", "headlines"],
    ["motion_codes.json", "motionCodes"],
    ["audio_tracks.json", "audioTracks"],
    ["transitions.json", "transitions"],
    ["key_point.json", "keyPoint"],
    ["icons.json", "icons"],
    ["fonts.json", "customFonts"],
    ["shelf.json", "shelf"],
  ];

  for (const [filename, key] of files) {
    const path = join(projectDir, filename);
    if (existsSync(path)) {
      result[key] = JSON.parse(await readFile(path, "utf-8"));
    }
  }

  // Rendered output persistence (user ask): if the final render exists on
  // disk, surface its URL so the editor can restore the preview view after
  // a page refresh instead of dropping back to the cut-only view.
  const renderedPath = join(projectDir, "final_output.mp4");
  if (existsSync(renderedPath)) {
    const stat = statSync(renderedPath);
    result.renderedOutput = {
      url: `/api/video?id=${projectId}&type=file&filename=final_output.mp4`,
      // Use mtime so the cache buster only changes when the file actually
      // changes — avoids re-fetching the same video on every project refresh.
      mtime: stat.mtimeMs,
      size: stat.size,
    };
  }

  return NextResponse.json(result);
}
