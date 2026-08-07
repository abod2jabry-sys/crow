import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { getSessionUser } from "@/lib/auth";
import { denyIfNotOwner } from "@/lib/ownership";
import { readFile, writeFile, readdir, stat, rm } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";


// GET /api/projects → list all projects (lightweight metadata only)
export async function GET(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    if (!existsSync(PROJECTS_ROOT)) {
      return NextResponse.json({ projects: [] });
    }

    const entries = await readdir(PROJECTS_ROOT, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory());

    const projects = await Promise.all(
      dirs.map(async (d) => {
        const projectDir = join(PROJECTS_ROOT, d.name);
        const metaPath = join(projectDir, "meta.json");
        if (!existsSync(metaPath)) return null;

        try {
          const meta = JSON.parse(await readFile(metaPath, "utf-8"));
          // Stat to get last-modified time (more reliable than meta.updatedAt for older projects)
          let mtime = 0;
          try { mtime = (await stat(metaPath)).mtimeMs; } catch {}

          // Quick existence checks for thumbnail / final output
          const hasFinal = existsSync(join(projectDir, "final_output.mp4"));
          const hasInput = existsSync(meta.inputPath || "");

          // Pull the first headline + short transcript excerpt so the client
          // search can match against video CONTENT, not just filename.
          // User feedback: "بكتب مونتاج اولا كم خيار بيطلع مالهم دخل" — the
          // filename-only matcher was useless because filenames are usually
          // raw camera names (IMG_xxxx.MOV). Now we surface the headline and
          // a 200-char transcript snippet so "مونتاج" hits projects ABOUT
          // المونتاج regardless of filename.
          let headline = "";
          try {
            const hl = JSON.parse(await readFile(join(projectDir, "headlines.json"), "utf-8"));
            if (Array.isArray(hl) && hl.length > 0) headline = String(hl[0] || "");
          } catch {}
          let transcriptSnippet = "";
          try {
            const sb = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8"));
            if (Array.isArray(sb)) {
              transcriptSnippet = sb.slice(0, 6).map(b => b.text).filter(Boolean).join(" ").slice(0, 220);
            }
          } catch {}

          // الملكية: المستخدم يشوف مشاريعه فقط؛ الأدمن يشوف الكل
          // (بما فيها القديمة بلا مالك).
          if (user.role !== "admin" && meta.ownerId !== user.id) return null;

          return {
            id: meta.id || d.name,
            fileName: meta.fileName || "بدون اسم",
            fileSize: meta.fileSize || 0,
            createdAt: meta.createdAt || null,
            updatedAt: meta.updatedAt || mtime,
            status: meta.status || "draft",
            mode: meta.mode || "ai",
            currentStep: meta.currentStep ?? 0,
            duration: meta.videoInfo?.duration || 0,
            width: meta.videoInfo?.width || 0,
            height: meta.videoInfo?.height || 0,
            hasFinal,
            hasInput,
            headline,
            transcriptSnippet,
          };
        } catch (e) {
          return null;
        }
      })
    );

    const list = projects
      .filter(Boolean)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    return NextResponse.json({ projects: list, count: list.length });
  } catch (error) {
    console.error("Projects list error:", error);
    return serverError("projects", error);
  }
}

// PATCH /api/projects → إعادة تسمية مشروع { id, name }
export async function PATCH(request) {
  try {
    const body = await request.json();
    const projectId = String(body.id || "");
    const name = String(body.name || "").trim().slice(0, 120);
    if (!projectId || projectId.includes("..") || projectId.includes("/")) {
      return NextResponse.json({ error: "معرف مشروع غير صالح" }, { status: 400 });
    }
    if (!name) {
      return NextResponse.json({ error: "اكتب اسماً للمشروع." }, { status: 400 });
    }
    const metaPath = join(PROJECTS_ROOT, projectId, "meta.json");
    if (!existsSync(metaPath)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }
    const denied = await denyIfNotOwner(NextResponse, request, projectId);
    if (denied) return denied;
    const meta = JSON.parse(await readFile(metaPath, "utf-8"));
    meta.fileName = name;
    meta.updatedAt = Date.now();
    await writeFile(metaPath, JSON.stringify(meta, null, 2));
    return NextResponse.json({ success: true, fileName: name });
  } catch (error) {
    console.error("Project rename error:", error);
    return NextResponse.json({ error: "تعذّرت إعادة التسمية — حاول مرة ثانية." }, { status: 500 });
  }
}

// DELETE /api/projects?id=xxx → remove a project directory
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("id");
    if (!projectId || projectId.includes("..") || projectId.includes("/")) {
      return NextResponse.json({ error: "معرف مشروع غير صالح" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }
    const denied = await denyIfNotOwner(NextResponse, request, projectId);
    if (denied) return denied;
    await rm(projectDir, { recursive: true, force: true });
    return NextResponse.json({ success: true, deleted: projectId });
  } catch (error) {
    console.error("Project delete error:", error);
    return serverError("projects", error);
  }
}
