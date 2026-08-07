// تتبّع تقدّم معالجة بودكاست (polling). GET ?id=<podcastId>.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  const path = join(PROJECTS_ROOT, "podcasts", String(id), "progress.json");
  try {
    const data = JSON.parse(await readFile(path, "utf-8"));
    return NextResponse.json(data);
  } catch {
    return NextResponse.json({ progress: 0, status: "unknown" });
  }
}
