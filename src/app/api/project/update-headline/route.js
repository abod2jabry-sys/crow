import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, headline } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(process.cwd(), "projects", projectId);

    // Update headlines.json — put the edited headline as first
    let headlines = [];
    try { headlines = JSON.parse(await readFile(join(projectDir, "headlines.json"), "utf-8")); } catch(e) {}
    headlines[0] = headline || "";
    await writeFile(join(projectDir, "headlines.json"), JSON.stringify(headlines, null, 2));

    // Update meta
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      meta.headlines = headlines;
      await writeFile(join(projectDir, "meta.json"), JSON.stringify(meta, null, 2));
    } catch(e) {}

    return NextResponse.json({ success: true, headline: headlines[0] });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
