// Idea-shelf storage. The shelf is a per-project staging area where the
// user collects clips/images they want to keep around before deciding
// where to place them. Same panel accepts:
//   - Search results from Pexels / Wikipedia / Commons
//   - Files the user dropped from their device (uploaded → upload-broll → URL)
//
// We persist server-side (was localStorage) so the AI agent can read it and
// pick from the user's curated set when a relevant clip exists, before
// falling back to a fresh web search.
//
// shelf.json schema (array):
//   [{ id, url, thumbnail, title, source, kind, duration?, attribution?,
//      width?, height?, addedAt }]

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile, rename, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";

const MAX_ITEMS = 60;

function shelfPath(projectId) {
  return join(PROJECTS_ROOT, projectId, "shelf.json");
}

async function readShelf(projectId) {
  try {
    const raw = await readFile(shelfPath(projectId), "utf-8");
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

async function writeShelf(projectId, items) {
  const p = shelfPath(projectId);
  // Ensure the project dir exists (defensive — caller passes a valid id).
  const dir = join(PROJECTS_ROOT, projectId);
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  const tmp = p + ".tmp";
  await writeFile(tmp, JSON.stringify(items.slice(0, MAX_ITEMS), null, 2));
  await rename(tmp, p);
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("projectId") || searchParams.get("id");
  if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
  const shelf = await readShelf(projectId);
  return NextResponse.json({ shelf });
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, action } = body;
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    let shelf = await readShelf(projectId);

    if (action === "add" && body.item) {
      // Dedup by URL — never insert the same thing twice.
      if (!body.item.url) return NextResponse.json({ error: "url مطلوب" }, { status: 400 });
      if (!shelf.some((s) => s.url === body.item.url)) {
        shelf.unshift({
          ...body.item,
          id: body.item.id || `shelf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          addedAt: Date.now(),
        });
        await writeShelf(projectId, shelf);
      }
      return NextResponse.json({ success: true, shelf });
    }

    if (action === "remove" && body.url) {
      shelf = shelf.filter((s) => s.url !== body.url);
      await writeShelf(projectId, shelf);
      return NextResponse.json({ success: true, shelf });
    }

    if (action === "clear") {
      await writeShelf(projectId, []);
      return NextResponse.json({ success: true, shelf: [] });
    }

    if (action === "replace" && Array.isArray(body.shelf)) {
      await writeShelf(projectId, body.shelf);
      return NextResponse.json({ success: true, shelf: body.shelf });
    }

    return NextResponse.json({ error: "action غير مدعومة" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
