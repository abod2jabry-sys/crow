// بيانات لبسنق (meta) لصفحة النتيجة. GET ?id=<lipsyncId>.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  const dir = join(PROJECTS_ROOT, "lipsync", String(id));
  try {
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf-8"));
    return NextResponse.json({ meta });
  } catch {
    return NextResponse.json({ error: "اللبسنق غير موجود" }, { status: 404 });
  }
}
