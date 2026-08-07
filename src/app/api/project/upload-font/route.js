// User-uploaded fonts. The user can drop a .ttf / .otf / .woff / .woff2
// here to use it for caption + headline; the same font is then registered
// in master.html via @font-face at render time so the final video matches
// the editor preview.
//
// fonts.json schema:
//   [{ id: "custom-...", name: "MyFont", filename: "saved.ttf" }]

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { denyIfNotOwner } from "@/lib/ownership";
import { readFile, writeFile, rename, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";

const ALLOWED_EXT = new Set(["ttf", "otf", "woff", "woff2"]);

async function atomicWriteJSON(filePath, data) {
  const tmp = filePath + ".tmp";
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, filePath);
}

export async function POST(request) {
  try {
    const formData = await request.formData();
    const projectId = formData.get("projectId");
    const file = formData.get("file");
    const explicitName = (formData.get("name") || "").toString().trim();

    if (!projectId || !file) {
      return NextResponse.json({ error: "projectId و file مطلوبين" }, { status: 400 });
    }
    // multipart لا تمرّ ببوابة الملكية بالـmiddleware (تقرأ JSON فقط) — نفحص هنا.
    const denied = await denyIfNotOwner(NextResponse, request, String(projectId));
    if (denied) return denied;

    const origName = file.name || "custom-font";
    const ext = (origName.split(".").pop() || "").toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      return NextResponse.json({
        error: "نوع الملف غير مدعوم. الأنواع المقبولة: ttf, otf, woff, woff2",
      }, { status: 400 });
    }

    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    // Save the font under a stable, ASCII-safe filename so HTML/@font-face
    // src=url(...) doesn't have to URL-encode anything weird.
    const sanitized = origName.replace(/[^A-Za-z0-9_.-]/g, "_");
    const filename = `font_${Date.now()}_${sanitized}`;
    const filePath = join(projectDir, filename);
    const buffer = Buffer.from(await file.arrayBuffer());
    await writeFile(filePath, buffer);

    // The display name shown in the picker. Default to the original
    // filename without extension so "Cairo-Bold.ttf" reads as "Cairo-Bold".
    const displayName = explicitName || origName.replace(/\.[^/.]+$/, "");

    const fontsPath = join(projectDir, "fonts.json");
    let fonts = [];
    try {
      fonts = JSON.parse(await readFile(fontsPath, "utf-8"));
      if (!Array.isArray(fonts)) fonts = [];
    } catch {}

    const entry = {
      id: `custom-${Date.now()}`,
      name: displayName,
      filename,
    };
    fonts.push(entry);
    await atomicWriteJSON(fontsPath, fonts);

    return NextResponse.json({ success: true, font: entry, fonts });
  } catch (err) {
    return NextResponse.json({ error: err.message || String(err) }, { status: 500 });
  }
}

// DELETE /api/project/upload-font?id=<projectId>&fontId=<id> — remove a
// previously uploaded font. The file on disk is left in place (cheap;
// avoids race conditions if another request is mid-render).
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("id");
    const fontId = searchParams.get("fontId");
    if (!projectId || !fontId) {
      return NextResponse.json({ error: "id و fontId مطلوبين" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, projectId);
    const fontsPath = join(projectDir, "fonts.json");
    let fonts = [];
    try { fonts = JSON.parse(await readFile(fontsPath, "utf-8")); } catch {}
    const filtered = fonts.filter((f) => f.id !== fontId);
    await atomicWriteJSON(fontsPath, filtered);
    return NextResponse.json({ success: true, fonts: filtered });
  } catch (err) {
    return NextResponse.json({ error: err.message || String(err) }, { status: 500 });
  }
}
