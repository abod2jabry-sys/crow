import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { denyIfNotOwner } from "@/lib/ownership";
import { writeFile, readFile, rename, unlink } from "fs/promises";
import { join } from "path";
import { existsSync, createWriteStream } from "fs";
import { pipeline } from "stream/promises";
import { exec } from "child_process";

export const dynamic = "force-dynamic";

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const FFMPEG_ENV = {
  ...process.env,
  PATH: `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH || ""}`,
};

// User rule: "اساسا لقطات البي رول بدي ياها بدون صوت" — strip the audio
// stream out of every uploaded broll/split clip. Keeping the video stream
// untouched (-c:v copy) means this is fast and lossless. If ffmpeg fails
// for any reason we keep the original file (the live overlay still passes
// muted on the <video>, but the render reads the file's audio track too).
async function stripAudio(filePath) {
  const ext = (filePath.split(".").pop() || "mp4").toLowerCase();
  if (!["mp4", "mov", "webm", "mkv", "m4v"].includes(ext)) return; // image
  const tmpOut = filePath + ".na.mp4";
  await new Promise((resolve) => {
    exec(
      `ffmpeg -y -i "${filePath}" -an -c:v copy "${tmpOut}"`,
      { env: FFMPEG_ENV, maxBuffer: 50 * 1024 * 1024 },
      (err) => {
        if (err) { try { unlink(tmpOut).catch(() => {}); } catch {} return resolve(false); }
        rename(tmpOut, filePath).then(() => resolve(true)).catch(() => resolve(false));
      }
    );
  });
}

// Atomic JSON write — prevents concurrent-write corruption of motion_codes.json
async function atomicWriteJSON(filePath, data) {
  const tmp = filePath + ".tmp";
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, filePath);
}

export async function POST(request) {
  try {
    const formData = await request.formData();
    const projectId = formData.get("projectId");
    const motionIndex = parseInt(formData.get("motionIndex"));
    const file = formData.get("file");
    const videoUrl = formData.get("videoUrl"); // Support downloading from URL (Pexels)
    const startTime = parseFloat(formData.get("startTime") || "0");
    const duration = parseFloat(formData.get("duration") || "3");
    // Accept explicit overlay type (split vs broll). Chat/agent actions use this
    // to spawn a split clip; default is full-screen broll.
    const reqType = formData.get("type");
    const overlayType = reqType === "split" ? "split" : "broll";
    // shelfOnly=1 → save the file but DO NOT insert it into motion_codes.json.
    // Used by the gallery upload flow so dragged-in files land in the shelf
    // for staging instead of immediately appearing on the timeline.
    const shelfOnly = formData.get("shelfOnly") === "1";

    if (!projectId || (!file && !videoUrl)) {
      return NextResponse.json({ error: "projectId و (file أو videoUrl) مطلوبين" }, { status: 400 });
    }
    // بوابة الملكية المركزية بالـmiddleware تقرأ أجسام JSON فقط — والطلب هنا
    // multipart، فلولا هذا الفحص يقدر أي مستخدم مسجّل يكتب في مشروع غيره.
    const denied = await denyIfNotOwner(NextResponse, request, String(projectId));
    if (denied) return denied;

    const projectDir = join(PROJECTS_ROOT, projectId);
    let filename;
    let filePath;
    let description;

    if (videoUrl) {
      // Download from URL. Could be a Pexels stock VIDEO or a still IMAGE
      // from Wikipedia/Commons/Pexels Photos (the new add_image tool uses
      // the same upload route). Sniff the URL to pick the right extension
      // and skip the audio-strip pass for images.
      const dlRes = await fetch(videoUrl);
      if (!dlRes.ok) throw new Error("فشل تحميل الملف من المصدر");
      // Detect by extension first; fall back to Content-Type.
      const urlPath = (() => { try { return new URL(videoUrl).pathname.toLowerCase(); } catch { return videoUrl.toLowerCase(); } })();
      const ctype = (dlRes.headers.get("content-type") || "").toLowerCase();
      const isImg = /\.(jpe?g|png|webp|gif)(\?|$)/.test(urlPath) || ctype.startsWith("image/");
      const ext = (() => {
        const m = urlPath.match(/\.([a-z0-9]{2,4})(\?|$)/);
        if (m) return m[1];
        if (ctype.includes("jpeg")) return "jpg";
        if (ctype.includes("png")) return "png";
        if (ctype.includes("webp")) return "webp";
        return isImg ? "jpg" : "mp4";
      })();
      filename = `stock_broll_${Date.now()}.${ext}`;
      filePath = join(projectDir, filename);
      description = isImg ? "صورة (Wikipedia/Commons/Pexels)" : "لقطة Pexels Stock";
      await pipeline(dlRes.body, createWriteStream(filePath));
    } else {
      // Upload from file
      const buffer = Buffer.from(await file.arrayBuffer());
      const ext = (file.name.split(".").pop() || "mp4").toLowerCase();
      filename = `custom_broll_${Date.now()}.${ext}`;
      filePath = join(projectDir, filename);
      description = "لقطة مرفوعة: " + file.name;
      await writeFile(filePath, buffer);
    }

    // Strip audio from the saved file so it never bleeds into the render
    // mix. User rule (May 2026): broll is always silent — the speaker
    // voice from cut.mp4 is the only audio that should play during a
    // broll/split window.
    await stripAudio(filePath);

    // Shelf-only path — caller just wants the file saved + URL returned,
    // no motion_codes mutation. The gallery panel uses this so a dropped
    // file lands in the shelf instead of the timeline.
    if (shelfOnly) {
      return NextResponse.json({ success: true, filename, shelfOnly: true });
    }

    // Update or add to motion_codes.json
    const motionPath = join(projectDir, "motion_codes.json");
    let motionCodes = [];
    if (existsSync(motionPath)) {
      motionCodes = JSON.parse(await readFile(motionPath, "utf-8"));
    }

    // Find the final_segment that matches the startTime (for Remotion rendering)
    let segmentIndex = 0;
    try {
      const finalData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
      const segs = finalData.segments || [];
      // Find segment that contains this time in original coordinates
      const matchIdx = segs.findIndex(s => s.start <= startTime && s.end >= startTime);
      if (matchIdx >= 0) segmentIndex = matchIdx;
      else {
        // Find closest segment
        segs.sort((a, b) => Math.abs(a.start - startTime) - Math.abs(b.start - startTime));
        if (segs.length > 0) segmentIndex = segs.indexOf(segs[0]) >= 0 ? segs.indexOf(segs[0]) : 0;
      }
    } catch(e) {}

    // سقف مدة اللقطة المرفوعة: حتى 5ث (سبلت الهوك يحتاج تغطية الهوك كله بدل 2ث
    // قصيرة). كشف التداخل يبقى على نافذة MAX_OVERLAY_SEC الأضيق.
    const MAX_OVERLAY_SEC = 2;
    const MAX_UPLOAD_SEC = 5;
    const cappedDuration = Math.min(duration, MAX_UPLOAD_SEC);

    // Overlap detection: compute effective time range of every existing overlay,
    // reject this upload (or auto-shift) if it would collide.
    const rangeFor = (mc, segs) => {
      if (mc.customStartTime != null) {
        const s = mc.customStartTime;
        const d = Math.min(mc.customDuration || MAX_OVERLAY_SEC, MAX_OVERLAY_SEC);
        return [s, s + d];
      }
      const seg = segs[mc.segmentIndex];
      if (!seg) return null;
      const s = seg.start || 0;
      const segDur = (seg.end || s) - s;
      return [s, s + Math.min(segDur, MAX_OVERLAY_SEC)];
    };

    // Overlap resolution strategy:
    //   - If the overlapping slot is AI-generated (aiGenerated: true OR from Pexels),
    //     auto-REPLACE it — user's upload wins over a placeholder clip.
    //   - If the overlapping slot is a previous user upload (uploaded: true), reject
    //     so we don't silently destroy their earlier work.
    // This matches the natural flow: AI places suggestions → user overrides specific ones.
    let replaceIdx = -1;
    try {
      const finalData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
      const segs = finalData.segments || [];
      const newRange = [startTime, startTime + cappedDuration];
      for (let idx = 0; idx < motionCodes.length; idx++) {
        if (!isNaN(motionIndex) && idx === motionIndex) continue; // editing same slot
        const mc = motionCodes[idx];
        const r = rangeFor(mc, segs);
        if (!r) continue;
        const overlaps = !(newRange[1] <= r[0] || newRange[0] >= r[1]);
        if (!overlaps) continue;

        // User already uploaded something here — preserve it
        if (mc.uploaded) {
          return NextResponse.json({
            error: "هذا الوقت يحتوي على لقطة رفعتها سابقاً. احذفها أولاً إذا كنت تريد استبدالها.",
            overlap: true,
            conflictIndex: idx,
          }, { status: 409 });
        }
        // Otherwise it's an AI placeholder — take over the slot
        replaceIdx = idx;
        break;
      }
    } catch (e) {}

    const newBroll = {
      type: overlayType,
      filename: filename,
      thumbnail: null,
      segmentIndex: segmentIndex,
      brollKeywords: "",
      motionDescription: description || "لقطة مرفوعة",
      customStartTime: startTime,
      customDuration: cappedDuration,
      uploaded: true,
    };

    if (!isNaN(motionIndex) && motionIndex < motionCodes.length) {
      // Explicit replace by index
      motionCodes[motionIndex] = { ...motionCodes[motionIndex], ...newBroll };
    } else if (replaceIdx >= 0) {
      // Auto-replace the overlapping AI clip
      motionCodes[replaceIdx] = { ...motionCodes[replaceIdx], ...newBroll };
    } else {
      // Add new
      motionCodes.push(newBroll);
    }

    await atomicWriteJSON(motionPath, motionCodes);
    return NextResponse.json({ success: true, filename, segmentIndex });
  } catch (err) {
    return serverError("project/upload-broll", err);
  }
}
