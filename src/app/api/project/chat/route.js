// م٢: حفظ/استرجاع محادثة الشات على السيرفر (projects/<id>/chat.json) حتى لا
// تضيع عند إعادة فتح المشروع.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { writeJsonAtomic } from "@/lib/project-lock";

function chatPath(projectId) {
  return join(PROJECTS_ROOT, String(projectId), "chat.json");
}

export async function GET(request) {
  try {
    const projectId = new URL(request.url).searchParams.get("id");
    if (!projectId) return NextResponse.json({ error: "id مطلوب" }, { status: 400 });
    const p = chatPath(projectId);
    if (!existsSync(p)) return NextResponse.json({ messages: [] });
    const messages = JSON.parse(await readFile(p, "utf-8").catch(() => "[]")) || [];
    return NextResponse.json({ messages: Array.isArray(messages) ? messages : [] });
  } catch (err) {
    return NextResponse.json({ messages: [], error: err?.message || String(err) });
  }
}

export async function POST(request) {
  try {
    const { projectId, messages } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    const projectDir = join(PROJECTS_ROOT, String(projectId));
    if (!existsSync(projectDir)) return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    const safe = Array.isArray(messages) ? messages.slice(-100) : [];
    await writeJsonAtomic(chatPath(projectId), safe);
    return NextResponse.json({ success: true, count: safe.length });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
