import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { generateTopMotion } from "@/lib/topmotion";

export const dynamic = "force-dynamic";
export const maxDuration = 800; // توليد الذكاء لكل مشهد أبطأ من الحتمي

// توليد/إعادة توليد الموشن العلوي المتواصل (نمط «سبلت موشن»).
// يُستدعى تلقائياً من المعاينة لو الملف مفقود، أو يدوياً لإعادة التصميم.
export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, projectId);
    const metaPath = join(projectDir, "meta.json");
    if (!existsSync(metaPath)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    const descriptor = await generateTopMotion(projectDir, projectId);

    // انعكاس الحالة في meta حتى تصل للمحرر مع project payload.
    const meta = JSON.parse(await readFile(metaPath, "utf-8"));
    meta.topMotion = descriptor;
    await writeFile(metaPath, JSON.stringify(meta, null, 2), "utf-8");

    return NextResponse.json({ success: true, ...descriptor });
  } catch (err) {
    console.error("[generate-topmotion]", err);
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
