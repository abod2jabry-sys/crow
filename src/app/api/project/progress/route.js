import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("id");
    
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    const progressPath = join(projectDir, "progress.json");

    if (!existsSync(progressPath)) {
      return NextResponse.json({ progress: 0, status: "pending" });
    }

    const data = JSON.parse(await readFile(progressPath, "utf-8"));
    return NextResponse.json(data);
  } catch (err) {
    return serverError("project/progress", err);
  }
}
