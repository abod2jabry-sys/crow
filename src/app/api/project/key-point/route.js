import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { writeFile, readFile, unlink } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

// POST: Save (replace) the single key point. Body: { projectId, time, text, duration }
export async function POST(request) {
  try {
    const { projectId, time, text, duration } = await request.json();
    if (!projectId || time == null || !text) {
      return NextResponse.json({ error: "projectId, time, text مطلوبين" }, { status: 400 });
    }
    // Limit to 5 words max
    const words = text.trim().split(/\s+/).slice(0, 5);
    const keyPoint = {
      time: parseFloat(time),
      text: words.join(" "),
      duration: parseFloat(duration) || 4,
    };
    const projectDir = join(PROJECTS_ROOT, projectId);
    await writeFile(join(projectDir, "key_point.json"), JSON.stringify(keyPoint, null, 2));
    return NextResponse.json({ success: true, keyPoint });
  } catch (err) {
    return serverError("project/key-point", err);
  }
}

// DELETE: Remove the key point
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("id");
    if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
    const path = join(PROJECTS_ROOT, projectId, "key_point.json");
    try { await unlink(path); } catch (e) {}
    return NextResponse.json({ success: true });
  } catch (err) {
    return serverError("project/key-point", err);
  }
}

// GET: Fetch the key point
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("id");
    if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
    const path = join(PROJECTS_ROOT, projectId, "key_point.json");
    try {
      const data = JSON.parse(await readFile(path, "utf-8"));
      return NextResponse.json({ keyPoint: data });
    } catch (e) {
      return NextResponse.json({ keyPoint: null });
    }
  } catch (err) {
    return serverError("project/key-point", err);
  }
}
