// #11: حساب نزول المتحدث في السبلت من **موضع وجهه عمودياً** (بدل نسبة ثابتة).
// يكشف الوجه في input.mp4 عبر detect_faces.py، يأخذ centerY للوجه الأقوى، يحوّله
// لنسبة نزول عبر splitDropFromFaceCenterY، ويخزّنها في meta.splitDropPct ليقرأها
// كلٌّ من المعاينة (VideoPlayer) والرندر (render-hyperframes) — فيتطابق النزول.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { detectFaces } from "@/lib/podcast";
import { splitDropFromFaceCenterY } from "@/lib/overlay-timing";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    const projectDir = join(PROJECTS_ROOT, String(projectId));
    const metaPath = join(projectDir, "meta.json");
    if (!existsSync(metaPath)) return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });

    const meta = JSON.parse(await readFile(metaPath, "utf-8"));
    const inputPath = meta.inputPath || join(projectDir, "input.mp4");
    if (!existsSync(inputPath)) return NextResponse.json({ error: "الفيديو غير موجود" }, { status: 404 });

    const data = await detectFaces(inputPath, 24);
    const faces = data?.faces || [];
    // الوجه الأقوى (الأكثر ظهوراً عبر العيّنات) = المتحدث.
    const main = faces.length ? faces.reduce((a, b) => (b.count > a.count ? b : a)) : null;
    const faceCenterY = main?.centerY ?? null;
    const splitDropPct = splitDropFromFaceCenterY(faceCenterY);

    meta.splitDropPct = splitDropPct;
    meta.splitFaceCenterY = faceCenterY;
    await writeFile(metaPath, JSON.stringify(meta, null, 2));

    return NextResponse.json({ splitDropPct, faceCenterY, facesFound: faces.length });
  } catch (err) {
    console.error("[detect-split-face]", err);
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
