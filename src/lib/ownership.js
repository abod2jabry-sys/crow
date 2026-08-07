// ملكية المشاريع — كل مشروع يحمل ownerId في meta.json.
// السياسة: المالك أو الأدمن فقط. مشروع قديم بلا ownerId = للأدمن فقط.
// الاستدعاءات الداخلية (بايبلاين) تمرّ بالمفتاح الداخلي.
import { PROJECTS_ROOT } from "@/lib/storage";
import { readFile } from "fs/promises";
import { join } from "path";
import { getSessionUser } from "./auth";
import { getInternalKey, INTERNAL_HEADER } from "./internal-key";

async function readOwnerId(dir) {
  try {
    const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf-8"));
    return meta.ownerId || null;
  } catch {
    return null;
  }
}

// يتحقق من صلاحية الوصول لمشروع. يرجع:
//   { ok:true, user?, internal? } أو { ok:false, status, error }
// kind: "project" (projects/<id>) أو "podcast" (projects/podcasts/<id>)
export async function canAccess(request, id, kind = "project") {
  if (!id || String(id).includes("..") || String(id).includes("/")) {
    return { ok: false, status: 400, error: "معرف غير صالح" };
  }
  if (request.headers.get(INTERNAL_HEADER) === getInternalKey()) {
    return { ok: true, internal: true };
  }
  const user = getSessionUser(request);
  if (!user) return { ok: false, status: 401, error: "سجّل دخولك أولاً." };
  if (user.role === "admin") return { ok: true, user };

  const base =
    kind === "podcast"
      ? join(PROJECTS_ROOT, "podcasts", String(id))
      : join(PROJECTS_ROOT, String(id));
  const ownerId = await readOwnerId(base);
  if (ownerId && ownerId === user.id) return { ok: true, user };
  // بلا مالك (مشروع قديم) أو مالك مختلف: ما نكشف وجوده — 404 ودّي.
  return { ok: false, status: 404, error: "المشروع غير موجود" };
}

// اختصار للمسارات: يرجع NextResponse خطأ أو null لو مسموح.
export async function denyIfNotOwner(NextResponse, request, id, kind = "project") {
  const a = await canAccess(request, id, kind);
  if (a.ok) return null;
  return NextResponse.json({ error: a.error }, { status: a.status });
}
