import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { chargeOrDeny } from "@/lib/charge-server";
import { readFile } from "fs/promises";
import { join } from "path";
import { suggestHeadline } from "../../process/ai-helpers";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const { projectId, headline, enableHook, disableHook } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(PROJECTS_ROOT, projectId);

    // إصلاح السباق: meta.json يكتبه أيضاً update-timeline وusedPexelsIds —
    // كل تعديلات هذا الـ route تحت قفل المشروع وبكتابة ذرّية.
    return await withProjectLock(projectId, async () => {

    // بند ٤: تفعيل الهوك on-demand لمشاريع split/broll-only — يولّد هدلاين عبر
    // suggestHeadline (يكتب headlines.json بنفسه) ويرفع علم meta.hookEnabled،
    // فيظهر الهوك فوراً في المعاينة والرندر (كلاهما يقرأ نفس القاعدة).
    if (enableHook || disableHook) {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      let hl = [];
      if (enableHook) {
        try { hl = JSON.parse(await readFile(join(projectDir, "headlines.json"), "utf-8")); } catch {}
        if (!hl[0]) {
          // خصم كردت الهدلاين هنا فقط — حيث يُستدعى الـAI فعلاً. إعادة تفعيل
          // الهوك على هدلاين مولّد سابقاً مجانية (ما فيها تكلفة علينا).
          const denied = chargeOrDeny(request, "headline", String(projectId));
          if (denied) return denied;
          const segData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
          hl = await suggestHeadline(projectId, segData.segments || []);
        }
        meta.hookEnabled = true;
      } else {
        meta.hookEnabled = false;
      }
      await writeJsonAtomic(join(projectDir, "meta.json"), meta);
      return NextResponse.json({ success: true, hookEnabled: !!enableHook, headlines: hl });
    }

    // Update headlines.json — put the edited headline as first
    let headlines = [];
    try { headlines = JSON.parse(await readFile(join(projectDir, "headlines.json"), "utf-8")); } catch(e) {}
    headlines[0] = headline || "";
    await writeJsonAtomic(join(projectDir, "headlines.json"), headlines);

    // Update meta
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      meta.headlines = headlines;
      await writeJsonAtomic(join(projectDir, "meta.json"), meta);
    } catch(e) {}

    return NextResponse.json({ success: true, headline: headlines[0] });
    }); // نهاية withProjectLock
  } catch (err) {
    return serverError("project/update-headline", err);
  }
}
