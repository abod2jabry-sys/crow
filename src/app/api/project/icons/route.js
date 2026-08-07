import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { writeFile, readFile, unlink, mkdir } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";

export const dynamic = "force-dynamic";

// Icons collection per project — line-md animated SVGs from Iconify.
// Schema:
//   { id: "ic_xxx", iconName: "line-md:phone", time: 4.2, duration: 2.5,
//     x: 50, y: 30, size: 96, color: "#ffffff" | null }
// x/y are percentages of the 1080x1920 stage (center-origin friendly).
// size is the icon's px box on the 1920-tall stage; live preview converts
// via cqh units so it scales with the player.

async function ensureDir(d) { if (!existsSync(d)) await mkdir(d, { recursive: true }); }

function iconsPath(projectId) {
  return join(PROJECTS_ROOT, projectId, "icons.json");
}

async function loadIcons(projectId) {
  try {
    const txt = await readFile(iconsPath(projectId), "utf-8");
    const arr = JSON.parse(txt);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

async function saveIcons(projectId, arr) {
  const projectDir = join(PROJECTS_ROOT, projectId);
  await ensureDir(projectDir);
  await writeFile(iconsPath(projectId), JSON.stringify(arr, null, 2));
}

function normalizeIcon(raw, existing) {
  const id = raw.id || existing?.id || `ic_${Math.random().toString(36).slice(2, 9)}`;
  return {
    id,
    iconName: String(raw.iconName ?? existing?.iconName ?? "line-md:star").trim(),
    time: Number.isFinite(+raw.time) ? +raw.time : (existing?.time ?? 0),
    duration: Math.max(0.3, +raw.duration || existing?.duration || 2.5),
    x: clamp(+raw.x ?? existing?.x ?? 50, 0, 100),
    y: clamp(+raw.y ?? existing?.y ?? 28, 0, 100),
    size: Math.round(clamp(+raw.size ?? existing?.size ?? 120, 24, 600)),
    color: raw.color ?? existing?.color ?? "#ffffff",
  };
}

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}

// GET /api/project/icons?id=PROJECT
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  const icons = await loadIcons(projectId);
  return NextResponse.json({ icons });
}

// POST /api/project/icons
//   Body: { projectId, icon: {...} }       → add or upsert
//   Body: { projectId, icons: [...] }      → bulk replace
//   Body: { projectId, action: "delete", id } → delete by id
export async function POST(request) {
  try {
    const body = await request.json();
    const { projectId, icon, icons: bulk, action, id } = body;
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    if (Array.isArray(bulk)) {
      const normalized = bulk.map((r) => normalizeIcon(r));
      await saveIcons(projectId, normalized);
      return NextResponse.json({ success: true, icons: normalized });
    }

    const current = await loadIcons(projectId);

    if (action === "delete") {
      if (!id) return NextResponse.json({ error: "id مطلوب للحذف" }, { status: 400 });
      const next = current.filter((x) => x.id !== id);
      await saveIcons(projectId, next);
      return NextResponse.json({ success: true, icons: next });
    }

    if (icon && typeof icon === "object") {
      const idx = icon.id ? current.findIndex((x) => x.id === icon.id) : -1;
      const next = [...current];
      if (idx >= 0) {
        next[idx] = normalizeIcon(icon, current[idx]);
      } else {
        next.push(normalizeIcon(icon));
      }
      await saveIcons(projectId, next);
      return NextResponse.json({ success: true, icons: next });
    }

    return NextResponse.json({ error: "لا يوجد icon أو icons" }, { status: 400 });
  } catch (err) {
    return serverError("project/icons", err);
  }
}

// DELETE /api/project/icons?id=PROJECT
export async function DELETE(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get("id");
  if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
  try { await unlink(iconsPath(projectId)); } catch {}
  return NextResponse.json({ success: true });
}
