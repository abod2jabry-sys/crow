import { NextResponse } from "next/server";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { suggestHeadline } from "../../process/ai-helpers";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, headline, enableHook, disableHook } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(process.cwd(), "projects", projectId);

    // بند ٤: تفعيل الهوك on-demand لمشاريع split/broll-only — يولّد هدلاين عبر
    // suggestHeadline (يكتب headlines.json بنفسه) ويرفع علم meta.hookEnabled،
    // فيظهر الهوك فوراً في المعاينة والرندر (كلاهما يقرأ نفس القاعدة).
    if (enableHook || disableHook) {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      let hl = [];
      if (enableHook) {
        try { hl = JSON.parse(await readFile(join(projectDir, "headlines.json"), "utf-8")); } catch {}
        if (!hl[0]) {
          const segData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
          hl = await suggestHeadline(projectId, segData.segments || []);
        }
        meta.hookEnabled = true;
      } else {
        meta.hookEnabled = false;
      }
      await writeFile(join(projectDir, "meta.json"), JSON.stringify(meta, null, 2));
      return NextResponse.json({ success: true, hookEnabled: !!enableHook, headlines: hl });
    }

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
