// خدمة ملفات البودكاست (المقطع المؤطّر للمعاينة) — GET ?id=&name=
// تدعم Range requests حتى يعمل الـ seek في مشغّل الفيديو.
import { PROJECTS_ROOT } from "@/lib/storage";
import { createReadStream, existsSync, statSync } from "fs";
import { join, basename } from "path";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  const name = searchParams.get("name");
  if (!id || !name) return new Response("id و name مطلوبين", { status: 400 });
  // أمان: id لازم يكون معرّف بسيط (لا مسارات/تراجع) — يمنع قراءة ملفات عشوائية.
  if (String(id).includes("..") || String(id).includes("/") || String(id).includes("\\")) {
    return new Response("id غير صالح", { status: 400 });
  }
  // أمان: اسم ملف فقط (لا مسارات).
  const safeName = basename(name);
  const path = join(PROJECTS_ROOT, "podcasts", String(id), safeName);
  if (!existsSync(path)) return new Response("غير موجود", { status: 404 });

  const stat = statSync(path);
  const total = stat.size;
  const range = request.headers.get("range");
  const type = safeName.endsWith(".mp4") ? "video/mp4" : "application/octet-stream";

  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    const start = m ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? parseInt(m[2], 10) : total - 1;
    const chunkSize = end - start + 1;
    const stream = createReadStream(path, { start, end });
    return new Response(stream, {
      status: 206,
      headers: {
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunkSize),
        "Content-Type": type,
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response(createReadStream(path), {
    headers: { "Content-Length": String(total), "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" },
  });
}
