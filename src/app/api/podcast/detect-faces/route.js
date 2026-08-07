// كشف الوجوه الثابتة في فيديو مقطع (P1.2) — يُستخدم في المرحلة ٢ (واجهة
// "كم ضيف يظهر؟" وربط الوجوه). المرحلة ١ تستدعي detectFaces inline من clip.
// المدخل: { videoPath } مطلق، أو { projectId, filename }.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { join } from "path";
import { existsSync } from "fs";
import { detectFaces } from "@/lib/podcast";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(request) {
  try {
    const { videoPath, projectId, filename, samples } = await request.json();
    let path = videoPath;
    if (!path && projectId && filename) {
      path = join(PROJECTS_ROOT, String(projectId), filename);
    }
    if (!path || !existsSync(path)) {
      return NextResponse.json({ error: "ملف الفيديو غير موجود" }, { status: 400 });
    }
    const result = await detectFaces(path, samples || 20);
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return serverError("podcast/detect-faces", err);
  }
}
