// إنشاء مشروع عادي من نتيجة اللبسنق (نمط podcast/clip action=editor).
// المدخل: { lipsyncId, mode? }. يرجّع { projectId } → العميل يروح /processing/<projectId>.
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { getSessionUser } from "@/lib/auth";
import { mkdir, writeFile, readFile, stat, copyFile } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { v4 as uuidv4 } from "uuid";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const lipsyncDir = (id) => join(PROJECTS_ROOT, "lipsync", String(id));
const ALLOWED_MODES = ["ai", "split-broll", "broll-only", "split-motion"];

export async function POST(request) {
  try {
    const { lipsyncId, mode: reqMode } = await request.json();
    if (!lipsyncId) return NextResponse.json({ error: "lipsyncId مطلوب" }, { status: 400 });
    const mode = ALLOWED_MODES.includes(reqMode) ? reqMode : "ai";

    const ldir = lipsyncDir(lipsyncId);
    const resultPath = join(ldir, "result.mp4");
    if (!existsSync(resultPath)) return NextResponse.json({ error: "النتيجة غير جاهزة" }, { status: 404 });
    let lmeta = {};
    try { lmeta = JSON.parse(await readFile(join(ldir, "meta.json"), "utf-8")); } catch {}

    const projectId = uuidv4().split("-")[0];
    const projectDir = join(PROJECTS_ROOT, projectId);
    await mkdir(projectDir, { recursive: true });
    const inputPath = join(projectDir, "input.mp4");
    await copyFile(resultPath, inputPath);
    const st = await stat(inputPath);

    const fileName = "لبسنق.mp4";
    const projMeta = {
      id: projectId,
      ownerId: getSessionUser(request)?.id || null,
      fileName,
      fileSize: st.size,
      inputPath,
      inputExt: "mp4",
      createdAt: new Date().toISOString(),
      status: "uploaded",
      currentStep: 0,
      mode,
      source: { kind: "lipsync", lipsyncId, audioDuration: lmeta.audioDuration || null },
    };
    await writeFile(join(projectDir, "meta.json"), JSON.stringify(projMeta, null, 2));

    return NextResponse.json({ projectId, fileName });
  } catch (err) {
    console.error("[lipsync clip]", err);
    return serverError("lipsync/clip", err);
  }
}
