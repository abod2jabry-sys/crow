/**
 * Upload a logo image — saves it as a plain file in the project directory
 * WITHOUT adding it to motion_codes.json. The previous flow reused
 * /api/project/upload-broll, which registered the logo as a broll clip and
 * caused it to appear on the timeline. This endpoint keeps logos out of
 * motion data entirely: the editor just stores the path in meta.json /
 * state and the Remotion composition renders it as a corner overlay.
 */

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { denyIfNotOwner } from "@/lib/ownership";
import { writeFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const formData = await request.formData();
    const projectId = formData.get("projectId");
    const file = formData.get("file");
    if (!projectId || !file) {
      return NextResponse.json({ error: "projectId و file مطلوبين" }, { status: 400 });
    }
    // multipart لا تمرّ ببوابة الملكية بالـmiddleware (تقرأ JSON فقط) — نفحص هنا.
    const denied = await denyIfNotOwner(NextResponse, request, String(projectId));
    if (denied) return denied;

    const projectDir = join(PROJECTS_ROOT, String(projectId));
    const buffer = Buffer.from(await file.arrayBuffer());
    // الامتداد يجي من اسم ملف العميل — لولا التعقيم يقدر يحمل «/../» فيكتب
    // خارج مجلد المشروع. نقبل صور فقط.
    const rawExt = (String(file.name || "").split(".").pop() || "png").toLowerCase();
    const ext = ["png", "jpg", "jpeg", "webp", "svg"].includes(rawExt) ? rawExt : "png";
    const filename = `logo.${ext}`;
    const filePath = join(projectDir, filename);
    await writeFile(filePath, buffer);
    return NextResponse.json({ success: true, filename });
  } catch (err) {
    console.error("upload-logo error:", err);
    return serverError("project/upload-logo", err);
  }
}
