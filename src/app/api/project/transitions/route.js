import { NextResponse } from "next/server";
import { writeFile, readFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, transitions } = await request.json();
    if (!projectId || !Array.isArray(transitions)) {
      return NextResponse.json({ error: "projectId و transitions مطلوبين" }, { status: 400 });
    }
    const projectDir = join(process.cwd(), "projects", projectId);
    await writeFile(join(projectDir, "transitions.json"), JSON.stringify(transitions, null, 2));
    return NextResponse.json({ success: true, transitions });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("id");
    if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
    const path = join(process.cwd(), "projects", projectId, "transitions.json");
    try {
      const data = JSON.parse(await readFile(path, "utf-8"));
      return NextResponse.json({ transitions: data });
    } catch (e) {
      return NextResponse.json({ transitions: [] });
    }
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
