/**
 * Edit a single word's text in the captions + speech_blocks JSON.
 *
 * Usage: user clicks a misrecognized word in TranscriptSidebar, types the
 * correction, and this endpoint persists it. Timing data stays untouched —
 * only the `text`/`content` string changes.
 *
 * Body: { projectId, itemId, wordStartTime, wordEndTime, oldText, newText }
 */

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, wordStartTime, wordEndTime, oldText, newText } = await request.json();
    if (!projectId || newText == null || wordStartTime == null) {
      return NextResponse.json({ error: "مطلوب projectId و newText و wordStartTime" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, String(projectId));
    const EPS = 0.05; // seconds tolerance for matching word timing

    // 1. Update speech_blocks.json (source of truth for words)
    try {
      const p = join(projectDir, "speech_blocks.json");
      const blocks = JSON.parse(await readFile(p, "utf-8"));
      for (const block of blocks) {
        if (!block.words) continue;
        for (const w of block.words) {
          if (
            Math.abs((w.start_time ?? 0) - wordStartTime) < EPS &&
            Math.abs((w.end_time ?? 0) - (wordEndTime ?? wordStartTime)) < EPS
          ) {
            w.content = newText;
          }
        }
        // Rebuild block.text from its words so searches + AI context stay in sync
        if (block.words) block.text = block.words.map((w) => w.content).join(" ");
      }
      await writeFile(p, JSON.stringify(blocks, null, 2));
    } catch (e) {
      console.error("[edit-caption-word] speech_blocks update failed:", e.message);
    }

    // 2. Update captions.json (what Remotion renders)
    try {
      const p = join(projectDir, "captions.json");
      const captions = JSON.parse(await readFile(p, "utf-8"));
      for (const cap of captions) {
        if (!cap.words) continue;
        for (const w of cap.words) {
          // Primary: match by originalStart (speech_blocks original time stored in captions)
          // Fallback: match by text if originalStart not stored (old projects)
          const byOriginalTime =
            w.originalStart != null &&
            Math.abs(w.originalStart - wordStartTime) < EPS;
          const byText =
            w.originalStart == null &&
            oldText != null &&
            w.text === oldText;
          if (byOriginalTime || byText) {
            w.text = newText;
          }
        }
        cap.text = (cap.words || []).map((w) => w.text).join(" ");
      }
      await writeFile(p, JSON.stringify(captions, null, 2));
    } catch (e) {
      console.error("[edit-caption-word] captions update failed:", e.message);
    }

    // 3. Update segments_decision.json text (used when rebuilding captions)
    try {
      const p = join(projectDir, "segments_decision.json");
      const decisions = JSON.parse(await readFile(p, "utf-8"));
      if (oldText && newText) {
        for (const d of decisions) {
          if (d.text && d.text.includes(oldText)) {
            d.text = d.text.replace(oldText, newText);
          }
        }
        await writeFile(p, JSON.stringify(decisions, null, 2));
      }
    } catch (e) {}

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("edit-caption-word error:", err);
    return serverError("project/edit-caption-word", err);
  }
}
