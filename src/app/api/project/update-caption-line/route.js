/**
 * Update a single caption line's text (or delete it).
 *
 * Body: { projectId, captionIndex, newText }
 *   - captionIndex: 0-based index into captions.json array
 *   - newText: new text string (empty string = delete the line)
 *
 * Timing stays intact. Words are redistributed evenly across the
 * original start→end window.
 */

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, captionIndex, newText } = await request.json();
    if (!projectId || captionIndex == null || newText == null) {
      return NextResponse.json({ error: "مطلوب projectId و captionIndex و newText" }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, String(projectId));
    const captionsPath = join(projectDir, "captions.json");

    const captions = JSON.parse(await readFile(captionsPath, "utf-8"));

    if (captionIndex < 0 || captionIndex >= captions.length) {
      return NextResponse.json({ error: "captionIndex خارج النطاق" }, { status: 400 });
    }

    const trimmed = newText.trim();

    // Delete line if empty
    if (!trimmed) {
      captions.splice(captionIndex, 1);
      await writeFile(captionsPath, JSON.stringify(captions, null, 2));
      return NextResponse.json({ success: true, deleted: true, captions });
    }

    const cap = captions[captionIndex];
    const startTime = cap.startTime ?? cap.start ?? 0;
    const endTime = cap.endTime ?? cap.end ?? startTime + 1;
    const duration = Math.max(endTime - startTime, 0.1);

    // Rebuild words array from new text — distribute timing evenly
    const newWords = trimmed.split(/\s+/).filter(Boolean);
    const wordDur = duration / newWords.length;

    cap.text = trimmed;
    cap.words = newWords.map((word, i) => ({
      text: word,
      globalStart: startTime + i * wordDur,
      globalEnd: startTime + (i + 1) * wordDur,
    }));

    await writeFile(captionsPath, JSON.stringify(captions, null, 2));
    return NextResponse.json({ success: true, captions });
  } catch (err) {
    console.error("update-caption-line error:", err);
    return serverError("project/update-caption-line", err);
  }
}
