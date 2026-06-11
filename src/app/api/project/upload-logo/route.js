/**
 * Upload a logo image — saves it as a plain file in the project directory
 * WITHOUT adding it to motion_codes.json. The previous flow reused
 * /api/project/upload-broll, which registered the logo as a broll clip and
 * caused it to appear on the timeline. This endpoint keeps logos out of
 * motion data entirely: the editor just stores the path in meta.json /
 * state and the Remotion composition renders it as a corner overlay.
 */

import { NextResponse } from "next/server";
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
    const projectDir = join(process.cwd(), "projects", String(projectId));
    const buffer = Buffer.from(await file.arrayBuffer());
    const ext = (file.name.split(".").pop() || "png").toLowerCase();
    const filename = `logo.${ext}`;
    const filePath = join(projectDir, filename);
    await writeFile(filePath, buffer);
    return NextResponse.json({ success: true, filename });
  } catch (err) {
    console.error("upload-logo error:", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
