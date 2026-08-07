// بيانات بودكاست للمقترحات (meta + clips). GET ?id=<podcastId>.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { denyIfNotOwner } from "@/lib/ownership";
import { readFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  const denied = await denyIfNotOwner(NextResponse, request, id, "podcast");
  if (denied) return denied;
  const dir = join(PROJECTS_ROOT, "podcasts", String(id));
  try {
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf-8"));
    let clips = [];
    try { clips = JSON.parse(await readFile(join(dir, "clips.json"), "utf-8")); } catch {}
    return NextResponse.json({ meta, clips });
  } catch {
    return NextResponse.json({ error: "البودكاست غير موجود" }, { status: 404 });
  }
}
