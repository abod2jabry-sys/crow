// Phase 3: HyperFrames-native render path. Replaces the Remotion CLI as
// the export engine. The flow:
//   1. ffmpeg concatenates kept segments → projects/<id>/cut.mp4
//   2. Generate projects/<id>/hyperframes/master.html — a full HyperFrames
//      composition that references cut.mp4 + each AI-designed motion HTML
//      + caption/headline/broll DOM overlays + audio.
//   3. Run `npx hyperframes render` on master.html → final_output.mp4
//
// The render.sh script that the export panel polls is written here so the
// existing UI works without changes — only the npx command swaps.

import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { mkdir, readFile, writeFile, unlink, stat } from "fs/promises";
import { join } from "path";
import { exec } from "child_process";
import { computeOverlayPlan, computeSplitRuns } from "@/lib/overlay-timing";
import { buildLayerParts, buildSubCompositionHtml, computeTransitionPlan } from "@/lib/broll-layer";
import { HANDOFF_TIMING, HANDOFF_ZOOM_IN_LEAD, HANDOFF_SLIDE_PCT, HANDOFF_SCALE } from "@/lib/motion-handoff";
import { FONTS, getFontFamily, DEFAULT_FONT_ID, GOOGLE_FONTS_URL } from "@/lib/fonts";
import { buildDialogueLines } from "@/lib/dialogue-pairs";
import { ACCUM, stretchEmph, buildHookLines } from "@/lib/accum-hook";
import { sfxUrl } from "@/lib/sfx-library";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

const ffmpegStaticDir = join(process.cwd(), "node_modules", "ffmpeg-static");
const EXTRA_PATH = `${ffmpegStaticDir}:/usr/local/bin:/opt/homebrew/bin`;
const ENV = { ...process.env, PATH: `${EXTRA_PATH}:${process.env.PATH || "/usr/bin:/bin"}` };

function runCmd(cmd, opts = {}) {
  return new Promise((resolve) => {
    exec(cmd, { maxBuffer: 50 * 1024 * 1024, env: ENV, ...opts }, (err, stdout, stderr) => {
      resolve({ stdout, stderr, error: err });
    });
  });
}

// Step A — concatenate kept segments into a single MP4 with frame-accurate
// cuts. ffmpeg's concat demuxer does this without re-encoding when all
// inputs share the same codec — but our segments come from a single file
// so we re-encode the whole timeline to enforce uniform timing.
async function concatSegments(projectDir, inputPath, segments, videoInfo) {
  const concatList = join(projectDir, "concat_list.txt");
  const cutPath = join(projectDir, "cut.mp4");
  // Generate one trimmed clip per segment then concat. This is simpler and
  // safer than a single ffmpeg with -filter_complex over many segments.
  const partPaths = [];
  // Pre-roll seek: jump to a keyframe ~0.5s BEFORE the cut, then let ffmpeg
  // decode forward to the precise -ss time after -i. This is the textbook
  // ffmpeg pattern for sample-accurate cuts that still benefits from fast
  // keyframe-aligned input seeks.
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const part = join(projectDir, `cut_part_${i}.mp4`);
    partPaths.push(part);
    const dur = (s.end - s.start).toFixed(3);
    const preRoll = Math.max(0, s.start - 0.5).toFixed(3);
    const fineSeek = (s.start - parseFloat(preRoll)).toFixed(3);
    // -ss preRoll  : fast keyframe seek before -i
    // -ss fineSeek : sample-accurate trim after -i
    // -t dur       : duration on output
    // Re-encode video + audio with constant frame rate and matching
    // sample rate so the concat demuxer can stitch parts losslessly.
    const fps = (videoInfo.fps || 30);
    // -map 0:v:0 -map 0:a:0 → explicit first video + first audio. The
    // user's iPhone .mov inputs ship with 3-4 audio streams (one stereo
    // mic track + multi-channel metadata). Without explicit mapping
    // ffmpeg sometimes picks the wrong one and the rendered audio
    // sounds wrong / out-of-sync with the original.
    const cmd = `ffmpeg -y -ss ${preRoll} -i "${inputPath}" -ss ${fineSeek} -t ${dur} -map 0:v:0 -map 0:a:0 -r ${fps} -vf "fps=${fps}" -c:v libx264 -preset slow -crf 14 -c:a aac -b:a 192k -ar 48000 -ac 2 -movflags +faststart "${part}"`;
    const r = await runCmd(cmd);
    if (r.error) throw new Error(`ffmpeg part ${i} failed: ${r.stderr?.slice(-400)}`);
  }
  const list = partPaths.map(p => `file '${p}'`).join("\n");
  await writeFile(concatList, list);
  // -fflags +genpts ensures monotonic timestamps after concat. Re-encode
  // is intentional here too — copying often produces non-monotonic
  // timestamps when parts come from accurate-seek input.
  const fps = videoInfo.fps || 30;
  const concatCmd = `ffmpeg -y -fflags +genpts -f concat -safe 0 -i "${concatList}" -r ${fps} -c:v libx264 -preset slow -crf 14 -c:a aac -b:a 192k -ar 48000 -ac 2 -movflags +faststart "${cutPath}"`;
  const r = await runCmd(concatCmd);
  if (r.error) throw new Error(`ffmpeg concat failed: ${r.stderr?.slice(-400)}`);
  // Cleanup parts + list
  await Promise.all(partPaths.map(p => unlink(p).catch(() => {})));
  await unlink(concatList).catch(() => {});
  return cutPath;
}

// Mirror of the caption sub-line splitter we use in LiveCaptionsOverlay —
// keep them in lock-step so render and preview show identical sub-lines.
function splitIntoSubLines(cap, maxWords = 4) {
  const words = (cap.words || []).map(w => ({
    content: w.text || w.content,
    outStart: w.globalStart ?? w.startTime ?? cap.startTime,
    outEnd: w.globalEnd ?? w.endTime ?? cap.endTime,
  }));
  if (words.length === 0) return [{ ...cap, words: [], outStart: cap.startTime, outEnd: cap.endTime }];
  const sentenceEnd = (t) => /[؟?!.؛]$/.test(t || "");
  const softBreak = (t) => /[،,]$/.test(t || "");
  const lines = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    lines.push({
      text: buf.map(w => w.content).join(" "),
      outStart: buf[0].outStart,
      outEnd: buf[buf.length - 1].outEnd,
      words: [...buf],
    });
    buf = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    buf.push(w);
    if (sentenceEnd(w.content)) { flush(); continue; }
    if (softBreak(w.content) && buf.length >= 2 && words.length - i - 1 >= 2) { flush(); continue; }
    if (next && next.outStart - w.outEnd >= 0.25 && buf.length >= 2) { flush(); continue; }
    // طلب المستخدم: حد maxWords صارم — لا يتجاوز أبداً (كان فيه استثناء يسمح
    // بكلمة خامسة لتفادي سطر بكلمة يتيمة؛ أُزيل عشان الكونتنت ≤4 دايماً).
    if (buf.length >= maxWords) {
      flush();
    }
  }
  flush();
  // Bridge tiny gaps + pad the final line — MUST stay byte-identical to
  // LiveCaptionsOverlay.splitIntoSubLines so the rendered caption windows ==
  // the live preview (golden rule: preview == render). Previously render cut
  // each sub-line at its last word's end while the preview bridged small gaps,
  // so in the MP4 captions blinked off during micro-pauses and felt like they
  // "stuck"/lagged versus the smooth preview.
  const MAX_BRIDGE = 0.25, TAIL_PAD = 0.08;
  for (let j = 0; j < lines.length - 1; j++) {
    const gap = lines[j + 1].outStart - lines[j].outEnd;
    if (gap > 0 && gap < MAX_BRIDGE) lines[j].outEnd = lines[j + 1].outStart;
    else if (gap > 0) lines[j].outEnd = lines[j].outEnd + TAIL_PAD;
  }
  if (lines.length) {
    const last = lines[lines.length - 1];
    const capEnd = cap.outEnd ?? cap.endTime;
    last.outEnd = Math.min(capEnd ?? last.outEnd + TAIL_PAD, last.outEnd + TAIL_PAD);
  }
  return lines;
}

// User report: in the rendered video, captions overlapped each other —
// the previous sub-line stayed on screen while the next one started.
// In live preview only ONE sub-line is "active" at a time (the seek
// finder picks the latest match), but in HF render every clip with a
// data-start/data-duration window plays for that whole window. So if two
// adjacent sub-lines have outStart_n < outEnd_(n-1), they paint together.
// Clamp every line's end to the next line's start so each sub-line owns
// its own window, no overlap.
function clampNoOverlap(lines) {
  const TAIL_PAD = 0.0;
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].outEnd > lines[i + 1].outStart) {
      lines[i].outEnd = Math.max(lines[i].outStart + 0.1, lines[i + 1].outStart - TAIL_PAD);
    }
  }
  return lines;
}

const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));

// Step B — generate master.html: a HyperFrames composition gluing cut.mp4
// + AI motion iframes + caption/headline/broll overlays + audio.
function buildMasterHtml({ projectId, totalSec, videoInfo, motionsPlan, brollsPlan, captions, headlines, headlineStyle, baseUrl, audioTracks, fontId, customFonts, captionStyle, hookStyle = 1, headlineYPosition = 0, headlineXPosition = 0, headlineScale = 1, icons = [], noHook = false, allSplit = false }) {
  const W = videoInfo.width || 1080;
  const H = videoInfo.height || 1920;
  // Resolve user-selected font. Custom uploaded fonts win over built-in
  // Google Fonts: when the user has uploaded a font it should be the one
  // applied to caption + headline everywhere.
  const customFont = (customFonts || []).find((f) => f.id === fontId);
  const fontFamily = customFont
    ? `'${customFont.name.replace(/'/g, "")}', 'IBM Plex Sans Arabic', Arial, sans-serif`
    : getFontFamily(fontId || DEFAULT_FONT_ID);
  // @font-face entries for custom uploads — load each from /api/video so the
  // headless Chromium fetches them through our existing project file route.
  const customFontFaces = (customFonts || []).map((f) => `@font-face { font-family: '${f.name.replace(/'/g, "")}'; src: url('${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(f.filename)}'); font-display: swap; }`).join("\n");

  // ───── Motion clips ─────
  const motionBlocks = motionsPlan
    .filter(m => m.htmlPath)
    .map((m, i) => {
      let src = `${baseUrl}/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(m.htmlPath)}`;
      // Stage B (sceneVideo, e.g. circle-reveal-split): feed the embedded speaker
      // video the rendered cut.mp4 + the output time aligned to this motion's
      // start, and exact=1 so the shim seeks it frame-accurately during render.
      if (m.sceneVideo) {
        const embedSrc = `${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4`;
        src += `&embedSrc=${encodeURIComponent(embedSrc)}&embedBase=${m.startSec.toFixed(3)}&exact=1`;
      }
      return `<div id="motion-${i}" class="clip clip-motion" data-start="${m.startSec.toFixed(3)}" data-duration="${(m.endSec - m.startSec).toFixed(3)}" data-track-index="2" style="position:absolute;inset:0;z-index:30;">
  <iframe id="motion-${i}-iframe" src="${src}" style="position:absolute;inset:0;width:100%;height:100%;border:none;background:transparent;" sandbox="allow-scripts allow-same-origin"></iframe>
</div>`;
    }).join("\n");

  // ───── طبقة البي رول/السبلت الموحّدة ─────
  // كل مرئيات البي رول/السبلت + ومضات الترانزيشن تعيش في sub-composition
  // واحدة (broll-layer.html) يبنيها src/lib/broll-layer.js — **نفس الملف**
  // الذي تعرضه معاينة المحرر في iframe (طلب المستخدم: "اللقطات بنفس طريقة
  // الموشن"). المحرك يحمّلها عبر data-composition-src ويضبط فيديوهاتها
  // فريم-بفريم كـ clips من الدرجة الأولى — بدل <video autoplay loop> داخل
  // div مؤقّت (مخالف لقواعد HF، وكان يجعل لقطات الرندر تختلف عن المعاينة).
  const FADE_SEC = 0.18;
  const brollLayerBlock = (brollsPlan || []).some((b) => b.m?.filename)
    ? `<div id="broll-layer-host" data-composition-id="broll-layer" data-composition-src="broll-layer.html" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="1" style="position:absolute;inset:0;z-index:20;"></div>`
    : "";
  // صوت الترانزيشن يُمكسج من master (HF يدمج <audio> أعلى مستوى) — التوقيت من
  // نفس computeTransitionPlan الذي يرسم الومضات داخل الطبقة (مصدر واحد).
  const transitionsHtml = computeTransitionPlan(brollsPlan, totalSec)
    .filter((t) => t.kind === "video")
    .map((t) => [
      `<audio data-start="${t.entryStart.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="24" data-volume="0.7" src="${baseUrl}${t.file}"></audio>`,
      `<audio data-start="${t.exitStart.toFixed(3)}" data-duration="${t.dur.toFixed(3)}" data-track-index="24" data-volume="0.7" src="${baseUrl}${t.file}"></audio>`,
    ].join("\n")).join("\n");

  // ───── User-uploaded audio tracks (sfx/music) ─────
  const audioBlocks = (audioTracks || [])
    .filter(t => t.filename)
    .map((t, i) => {
      // Library tracks (auto-SFX) ship with the app; user uploads go via
      // the per-project audiotrack route.
      const src = t.library
        ? sfxUrl(t.filename, baseUrl)
        : `${baseUrl}/api/video?id=${projectId}&type=audiotrack&filename=${encodeURIComponent(t.filename)}`;
      const start = (t.startTime || 0).toFixed(3);
      const dur = (t.duration || 5).toFixed(3);
      const vol = (t.volume != null ? t.volume : 0.5);
      return `<audio id="sfx-${i}" data-start="${start}" data-duration="${dur}" data-track-index="5" data-volume="${vol}" src="${src}"></audio>`;
    }).join("\n");

  // ───── Captions ─────
  // Split each caption into sub-lines (≤4 words) like the live preview.
  // Each clip + word gets a unique id (HF requires it for the timeline to
  // track elements). The animation depends on captionStyle:
  //   creator (default) → per-word stagger + blur ramp (matches preview)
  //   netflix           → single line on a translucent dark pill, no per-word anim
  //   wordbyword        → one big word at a time
  // The hook (caption[0]) ALWAYS uses the per-word drop-in style so the
  // opening line lands with impact regardless of caption style.
  // First pass: build a flat list of every sub-line we'll render so we can
  // clamp adjacent windows and prevent the overlap bug the user reported
  // ("الكابشن متداخل ببعضه في الفديو المرندر"). Each entry is annotated with
  // its style so the second pass picks the right rendering path.
  const captionBlocks = [];
  const captionAnims = [];
  let capCounter = 0;

  // م١٩: ستايل Dialogue — أسطر بأزواج (سطرين معاً)، يطبّق على كل الكابشن
  // (بما فيها الهوك) بدون هدلاين. نفس helper المعاينة → الشكل متطابق.
  if (captionStyle === "dialogue") {
    const outCapsForDialogue = (captions || []).map((cap) => ({
      text: cap.text,
      outStart: cap.startTime,
      outEnd: cap.endTime,
      words: (cap.words || []).map((w) => ({
        content: w.text || w.content,
        outStart: w.globalStart ?? cap.startTime,
        outEnd: w.globalEnd ?? cap.endTime,
      })),
    }));
    const dLines = buildDialogueLines(outCapsForDialogue, 0.4);
    dLines.forEach((l) => {
      const id = `cap-dlg-${capCounter++}`;
      const bottomPx = l.slot === 0 ? 540 : 420; // مسرح 1920
      // كل سطر يظهر عند وقته الخاص (lineStart) ويبقى حتى pairEnd.
      const dur = Math.max(0.3, l.pairEnd - l.lineStart);
      captionBlocks.push(`<div id="${id}" class="clip cap-dlg" data-start="${l.lineStart.toFixed(3)}" data-duration="${dur.toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;width:88%;bottom:${bottomPx}px;text-align:center;font-size:88px;font-weight:900;line-height:1.0;color:${l.color};text-shadow:0 7px 0 rgba(0,0,0,0.92);direction:rtl;z-index:25;font-family:${fontFamily};">${escapeHtml(l.text)}</div>`);
      const from = l.enter === "right" ? "{ x: -260, opacity: 0 }" : "{ y: 110, opacity: 0 }";
      // ف١٣: حركة أبطأ وأطول (1.8s) بنهاية بطيئة.
      captionAnims.push(`tl.fromTo("#${id}", ${from}, { x: 0, y: 0, opacity: 1, duration: 1.8, ease: "expo.out", immediateRender: false }, ${l.lineStart.toFixed(3)});`);
    });
  } else {
  const flatLines = [];
  (captions || []).forEach((cap, capIdx) => {
    if (capIdx === 0 && !noHook && hookStyle === 4) return;   // accumulating hook built separately below
    if (capIdx === 0 && !noHook) {
      // Hook: render words one at a time. Each word is its own "sub-line"
      // for clamp purposes so a slow speaker doesn't trail one word into
      // the next.
      // م١٢: اللوك ٣ يعرض أول ٧ كلمات فقط (شاشة سوداء مركزية)، ثم تختفي.
      const hookWords = hookStyle === 3 ? (cap.words || []).slice(0, 7) : (cap.words || []);
      hookWords.forEach((w, wi) => {
        const next = hookWords[wi + 1];
        const start = w.globalStart ?? cap.startTime;
        const end = next ? (next.globalStart ?? w.globalEnd) : (w.globalEnd ?? cap.endTime);
        flatLines.push({ kind: "hook", outStart: start, outEnd: end, word: w });
      });
      return;
    }
    if (captionStyle === "wordbyword") {
      (cap.words || []).forEach((w, wi) => {
        const next = (cap.words || [])[wi + 1];
        const start = w.globalStart ?? cap.startTime;
        const end = next ? (next.globalStart ?? w.globalEnd) : (w.globalEnd ?? cap.endTime);
        flatLines.push({ kind: "wbw", outStart: start, outEnd: end, word: w });
      });
      return;
    }
    if (captionStyle === "netflix") {
      const subs = splitIntoSubLines(cap, 6);
      subs.forEach((sub) => flatLines.push({ kind: "nf", outStart: sub.outStart, outEnd: sub.outEnd, sub }));
      return;
    }
    const subs = splitIntoSubLines(cap, 4);
    subs.forEach((sub) => flatLines.push({ kind: "creator", outStart: sub.outStart, outEnd: sub.outEnd, sub }));
  });
  // Clamp each line's end to the next one's start — the fix for caption
  // overlap in the rendered MP4.
  clampNoOverlap(flatLines);

  // Every caption clip's container id + window end, so we can force an INSTANT
  // hide at its end (below). Without it, the HF runtime cross-fades clips at
  // their boundary and the previous sentence lingers (faded) while the next one
  // appears — the "الجملة ما اختفت قبل اللي بعدها" bug. An explicit opacity:0 at
  // the clamped end (= next clip's start) gives a hard hand-off.
  const capClips = [];
  flatLines.forEach((line) => {
    const start = line.outStart;
    const end = line.outEnd;
    if (line.kind === "hook") {
      const w = line.word;
      const id = `cap-hook-${capCounter++}`;
      const wid = `${id}-w`;
      capClips.push({ id, end });
      if (hookStyle === 3) {
        // م١٢ اللوك ٣: الكلمة في منتصف الشاشة، أكبر، بدون خلفية (ف١١).
        captionBlocks.push(`<div id="${id}" class="clip cap-hook3" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="4" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;direction:rtl;z-index:26;">
  <span id="${wid}" style="display:inline-block;font-size:134px;font-weight:900;color:#fff;text-shadow:0 4px 24px rgba(0,0,0,0.9),0 2px 8px rgba(0,0,0,0.7);font-family:${fontFamily};white-space:nowrap;">${escapeHtml(w.text || w.content)}</span>
</div>`);
        captionAnims.push(`tl.fromTo("#${wid}", { scale: 0.8, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.14, ease: "power2.out", immediateRender: false }, ${start.toFixed(3)});`);
        // ف١٤: صوت (hit) مع كل كلمة في هوك الشاشة السوداء.
        captionBlocks.push(`<audio data-start="${start.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.5" src="${sfxUrl("hit2.mp3", baseUrl)}"></audio>`);
        return;
      }
      captionBlocks.push(`<div id="${id}" class="clip cap-hook" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;right:6%;bottom:20.8%;text-align:center;z-index:25;">
  <span id="${wid}" style="display:inline-block;font-size:90px;font-weight:700;color:#fff;text-shadow:0 4px 24px rgba(0,0,0,0.85),0 2px 8px rgba(0,0,0,0.6);font-family:${fontFamily};opacity:0;">${escapeHtml(w.text || w.content)}</span>
</div>`);
      captionAnims.push(`tl.fromTo("#${wid}", { y: 50, opacity: 0 }, { y: 0, opacity: 1, duration: 0.15, ease: "expo.out", immediateRender: false }, ${start.toFixed(3)});`);
      // ك٥: صوت (hit) مع كل كلمة في كابشن الهوك (لوك 1/2).
      captionBlocks.push(`<audio data-start="${start.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.5" src="${sfxUrl("hit2.mp3", baseUrl)}"></audio>`);
      return;
    }

    if (line.kind === "wbw") {
      const w = line.word;
      const id = `cap-wbw-${capCounter++}`;
      const wid = `${id}-w`;
      capClips.push({ id, end });
      captionBlocks.push(`<div id="${id}" class="clip cap-wbw" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;right:6%;bottom:23.4%;text-align:center;z-index:24;">
  <span id="${wid}" style="display:inline-block;font-size:124px;font-weight:900;color:#fff;text-shadow:0 4px 24px rgba(0,0,0,0.85),0 2px 8px rgba(0,0,0,0.6);font-family:${fontFamily};opacity:0;">${escapeHtml(w.content || w.text || "")}</span>
</div>`);
      captionAnims.push(`tl.fromTo("#${wid}", { scale: 0.85, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.12, ease: "power2.out", immediateRender: false }, ${start.toFixed(3)});`);
      return;
    }

    if (line.kind === "nf") {
      const sub = line.sub;
      const id = `cap-nf-${capCounter++}`;
      capClips.push({ id, end });
      captionBlocks.push(`<div id="${id}" class="clip cap-nf" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;right:6%;bottom:23.4%;text-align:center;z-index:24;direction:rtl;">
  <span style="display:inline-block;font-size:64px;font-weight:700;color:#fff;background:rgba(0,0,0,0.65);padding:12px 28px;border-radius:14px;font-family:${fontFamily};max-width:85%;line-height:1.2;">${escapeHtml(sub.text)}</span>
</div>`);
      return;
    }

    // creator style (per-word stagger)
    const sub = line.sub;
    const id = `cap-line-${capCounter++}`;
    capClips.push({ id, end });
    // opacity:0 default is REQUIRED: HF renders by seeking the GSAP timeline, and
    // the per-word fromTo uses immediateRender:false — so a word whose tween hasn't
    // started yet would otherwise paint at its natural opacity (1) and be visible
    // before its turn. The live preview hides un-started words (opacity 0), so
    // without this the render showed the whole line at once / words out of order
    // ("بتظهر/تختفي كلمة كلمة" غلط). Hidden-by-default → the stagger reveals each
    // word in turn, matching preview; the line still hides as a whole via tl.set.
    const wordSpans = (sub.words || []).map((w, wi) => `<span id="${id}-w${wi}" style="display:inline-block;font-size:72px;font-weight:700;color:#fff;text-shadow:0 4px 24px rgba(0,0,0,0.85),0 2px 8px rgba(0,0,0,0.6);font-family:${fontFamily};margin:0 6px;white-space:nowrap;opacity:0;">${escapeHtml(w.content)}</span>`).join("");
    captionBlocks.push(`<div id="${id}" class="clip cap-line" data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-track-index="3" style="position:absolute;left:6%;right:6%;bottom:23.4%;text-align:center;z-index:24;direction:rtl;">
  ${wordSpans}
</div>`);
    const wordCount = (sub.words || []).length;
    const stagger = wordCount > 1 ? (0.3 / wordCount) : 0;
    for (let wi = 0; wi < wordCount; wi++) {
      const wordTime = start + wi * stagger;
      // Faster entrance (0.4s, was 1.0s): the slow fade let the next line ghost
      // in while the previous was still on screen. Snappy fade = clean hand-off.
      captionAnims.push(`tl.fromTo("#${id}-w${wi}", { y: 60, opacity: 0, filter: "blur(8px)" }, { y: 0, opacity: 1, filter: "blur(0px)", duration: 0.4, ease: "power3.out", immediateRender: false }, ${wordTime.toFixed(3)});`);
    }
  });
  // Hard hand-off: hide each caption clip the instant its window ends (= the next
  // clip's start, since clampNoOverlap made them adjacent). Overrides any default
  // cross-fade so the previous sentence is fully gone before the next appears.
  capClips.forEach(({ id, end }) => {
    captionAnims.push(`tl.set("#${id}", { opacity: 0 }, ${end.toFixed(3)});`);
  });
  } // end else (non-dialogue caption styles)

  // م١٢ اللوك ٣: شاشة سوداء شفافة 45% فوق الفيديو طوال نافذة الهوك (أول ٧
  // كلمات) ثم تختفي. تُضاف مرة واحدة مع fade-in/out.
  if (!noHook && hookStyle === 3 && captions && captions[0] && (captions[0].words || []).length) {
    const ws = (captions[0].words || []).slice(0, 7);
    const hs = ws[0].globalStart ?? captions[0].startTime ?? 0;
    const he = (ws[ws.length - 1].globalEnd ?? captions[0].endTime ?? hs + 1);
    const FADE = 0.25;
    captionBlocks.push(`<div id="hook3-screen" class="clip" data-start="${Math.max(0, hs - FADE).toFixed(3)}" data-duration="${(he - hs + 2 * FADE).toFixed(3)}" data-track-index="2" style="position:absolute;inset:0;background:#000;opacity:0;z-index:25;"></div>`);
    captionAnims.push(`tl.fromTo("#hook3-screen", { opacity: 0 }, { opacity: 0.60, duration: ${FADE}, ease: "power1.out", immediateRender: false }, ${hs.toFixed(3)});`);
    // ك٥: الرايزر يأتي من auto-sfx (audio_tracks) لكل الهوكات — لا نكرّره هنا.
    captionAnims.push(`tl.to("#hook3-screen", { opacity: 0, duration: ${FADE}, ease: "power1.in", immediateRender: false }, ${he.toFixed(3)});`);
  }

  // م١٦: Critical Moment — black screen (0.85) + word-by-word (180px) + hit2 per
  // word, for motions flagged `critical`. Words + timing come from the caption
  // timestamps inside the motion window — identical to LiveCriticalMomentOverlay
  // so preview == render. Each word div carries its own data-start window, so HF
  // shows exactly one word at a time (no manual hide needed).
  {
    const allWords = [];
    for (const cap of (captions || [])) {
      for (const w of (cap.words || [])) {
        const outStart = w.globalStart ?? w.startTime ?? cap.startTime;
        const outEnd = w.globalEnd ?? w.endTime ?? cap.endTime;
        if (outStart == null) continue;
        allWords.push({ content: w.text || w.content, outStart, outEnd });
      }
    }
    allWords.sort((a, b) => a.outStart - b.outStart);
    (motionsPlan || []).filter((m) => m.critical).forEach((m, mi) => {
      const ws = allWords
        .filter((w) => w.content && w.outStart >= m.startSec - 0.05 && w.outStart < m.endSec)
        .slice(0, 7);
      if (!ws.length) return;
      const cs = ws[0].outStart;
      const ce = ws[ws.length - 1].outEnd;
      const FADE_IN = 0.25, FADE_OUT = 0.20;
      captionBlocks.push(`<div id="crit-${mi}-screen" class="clip" data-start="${Math.max(0, cs - FADE_IN).toFixed(3)}" data-duration="${(ce - cs + FADE_IN + FADE_OUT).toFixed(3)}" data-track-index="2" style="position:absolute;inset:0;background:#000;opacity:0;z-index:25;"></div>`);
      captionAnims.push(`tl.fromTo("#crit-${mi}-screen", { opacity: 0 }, { opacity: 0.85, duration: ${FADE_IN}, ease: "power2.out", immediateRender: false }, ${cs.toFixed(3)});`);
      captionAnims.push(`tl.to("#crit-${mi}-screen", { opacity: 0, duration: ${FADE_OUT}, ease: "power2.in", immediateRender: false }, ${ce.toFixed(3)});`);
      ws.forEach((w, wi) => {
        const next = ws[wi + 1];
        const start = w.outStart;
        const end = next ? next.outStart : (w.outEnd ?? ce);
        const id = `crit-${mi}-w${wi}`;
        captionBlocks.push(`<div id="${id}" class="clip" data-start="${start.toFixed(3)}" data-duration="${Math.max(0.05, end - start).toFixed(3)}" data-track-index="4" style="position:absolute;top:41.7%;left:6%;right:6%;display:flex;align-items:center;justify-content:center;direction:rtl;z-index:26;">
  <span id="${id}-s" style="display:inline-block;font-size:180px;font-weight:900;color:#fff;text-shadow:0 6px 30px rgba(0,0,0,0.95),0 2px 10px rgba(0,0,0,0.8);font-family:${fontFamily};white-space:nowrap;">${escapeHtml(w.content)}</span>
</div>`);
        captionAnims.push(`tl.fromTo("#${id}-s", { y: 25, opacity: 0, filter: "blur(3px)" }, { y: 0, opacity: 1, filter: "blur(0px)", duration: 0.18, ease: "power3.out", immediateRender: false }, ${start.toFixed(3)});`);
        captionBlocks.push(`<audio data-start="${start.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.45" src="${sfxUrl("hit2.mp3", baseUrl)}"></audio>`);
      });
    });
  }

  // ───── hookStyle 4: accumulating hook (mirrors LiveAccumHookOverlay) ─────
  if (!noHook && hookStyle === 4) {
    const accum = buildHookLines((captions || [])[0]);
    if (accum) {
      const cqhToPx = (c) => (c / 100) * H;
      const risePx = cqhToPx(ACCUM.RISE_CQH);
      const sidePadPct = ACCUM.SIDE_PAD_PCT;
      const end = accum.end;
      const blockEnd = end + ACCUM.BLOCK_OUT;

      const linesHtml = accum.lines.map((line, li) => {
        const basePx = cqhToPx(line.big ? ACCUM.FONT_BIG_CQH : ACCUM.FONT_SMALL_CQH).toFixed(1);
        const spans = line.words.map((w, wi) => {
          const txt = w.emph ? stretchEmph(w.content) : w.content;
          const color = w.emph ? "#FFD700" : "#fff";
          const ls = w.emph ? "0.02em" : "normal";
          return `<span id="ah-${li}-${wi}" style="display:inline-block;font-weight:900;line-height:1.08;-webkit-text-stroke:1px currentColor;paint-order:stroke fill;color:${color};letter-spacing:${ls};white-space:nowrap;opacity:0;transform:translateY(${risePx.toFixed(1)}px);filter:blur(8px);">${escapeHtml(txt)}</span>`;
        }).join("");
        return `<div class="ah-line" data-base="${basePx}px" style="font-size:${basePx}px;display:flex;flex-direction:row;justify-content:flex-start;gap:0.32em;direction:rtl;max-width:100%;white-space:nowrap;">${spans}</div>`;
      }).join("");

      // mix-blend-mode lives on the WRAPPER (its z-index makes it a stacking
      // context; the blend must be here to reach #cut behind it, not on the lines).
      captionBlocks.push(`<div id="accum-hook" data-start="0" data-duration="${blockEnd.toFixed(3)}" data-track-index="3" style="position:absolute;left:0;right:0;bottom:${ACCUM.BOTTOM_PCT}%;display:flex;flex-direction:column;align-items:flex-start;gap:0.18em;padding:0 ${sidePadPct}%;direction:rtl;z-index:25;mix-blend-mode:difference;">${linesHtml}</div>`);
      // edge motion-blur during the opening zoom — a duplicate, blurred, edge-
      // masked copy of cut.mp4 (renders reliably in HF; backdrop-filter doesn't).
      captionBlocks.push(`<video id="cut-edge" data-start="0" data-duration="${(ACCUM.EDGE_DUR + 0.25).toFixed(3)}" data-track-index="27" muted playsinline src="${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:6;pointer-events:none;opacity:0;transform-origin:center center;filter:blur(${ACCUM.EDGE_BLUR_PX}px);-webkit-mask-image:radial-gradient(ellipse 70% 70% at 50% 50%,transparent 36%,#000 78%);mask-image:radial-gradient(ellipse 70% 70% at 50% 50%,transparent 36%,#000 78%);"></video>`);

      // per-word: quick fade/de-blur + long slow rise (power4.out tail) until hook end
      accum.lines.forEach((line, li) => {
        line.words.forEach((w, wi) => {
          const ws = w.outStart;
          const riseDur = Math.max(0.9, end - ws);
          captionAnims.push(`tl.fromTo("#ah-${li}-${wi}", { opacity: 0, filter: "blur(8px)" }, { opacity: 1, filter: "blur(0px)", duration: ${ACCUM.WORD_FADE}, ease: "power2.out", immediateRender: false }, ${ws.toFixed(3)});`);
          captionAnims.push(`tl.fromTo("#ah-${li}-${wi}", { y: ${risePx.toFixed(1)} }, { y: 0, duration: ${riseDur.toFixed(3)}, ease: "power4.out", immediateRender: false }, ${ws.toFixed(3)});`);
          // SFX with each word (HF plays the <audio> at its data-start)
          captionBlocks.push(`<audio data-start="${ws.toFixed(3)}" data-duration="0.30" data-track-index="24" data-volume="0.45" src="${sfxUrl("hit2.mp3", baseUrl)}"></audio>`);
        });
      });
      // whole block leaves at once after the hook ends
      captionAnims.push(`tl.to("#accum-hook", { opacity: 0, duration: ${ACCUM.BLOCK_OUT}, ease: "power1.in", immediateRender: false }, ${end.toFixed(3)});`);
      // opening zoom-out (fast→slow) on #cut + the blur layer
      captionAnims.push(`tl.set("#cut", { scale: ${ACCUM.ZOOM_FROM} }, 0);`);
      captionAnims.push(`tl.to("#cut", { scale: 1, duration: ${ACCUM.ZOOM_DUR}, ease: "expo.out" }, 0);`);
      captionAnims.push(`tl.set("#cut-edge", { scale: ${ACCUM.ZOOM_FROM}, opacity: 1 }, 0);`);
      captionAnims.push(`tl.to("#cut-edge", { scale: 1, duration: ${ACCUM.ZOOM_DUR}, ease: "expo.out" }, 0);`);
      captionAnims.push(`tl.to("#cut-edge", { opacity: 0, duration: ${ACCUM.EDGE_DUR}, ease: "power2.out" }, 0);`);
      // auto-fit lines into the safe area (runs in the HF browser before frame 0)
      captionAnims.push(`(function(){var hk=document.getElementById("accum-hook");function fit(){if(!hk)return;var cs=getComputedStyle(hk);var m=(hk.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight))*0.98;hk.querySelectorAll(".ah-line").forEach(function(l){l.style.fontSize=l.dataset.base;var fs=parseFloat(getComputedStyle(l).fontSize),g=0;while(l.scrollWidth>m&&fs>8&&g++<600){fs-=1;l.style.fontSize=fs+"px";}});}fit();if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fit);})();`);
    }
  }

  // ستايل dialogue (م١٩) واللوكان ٣ و٤ بدون هدلاين. والنمطان الجديدان (noHook)
  // بدون هوك/هدلاين أصلاً. نُلغي الهدلاين.
  if (captionStyle === "dialogue" || hookStyle === 3 || hookStyle === 4 || noHook) {
    headlines = [];
  }

  // ───── Headline ─────
  let headlineBlock = "";
  if (headlines && headlines[0]) {
    const text = headlines[0];
    // Wrap rule (matches LiveHeadlineOverlay): respect explicit `\n` from the
    // AI first; otherwise ≤4 words → 1 line, 5–8 → balanced 2 lines,
    // >8 → stacked lines of ≤4 each.
    const wrapWithinMax = (line) => {
      const ws = line.split(/\s+/).filter(Boolean);
      if (ws.length <= 4) return [ws.join(" ")];
      return ws.reduce((a, w) => {
        const last = a[a.length - 1];
        if (last && last.split(" ").length < 4) a[a.length - 1] = last + " " + w;
        else a.push(w);
        return a;
      }, []);
    };
    let lines;
    if (/\r?\n/.test(text)) {
      lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).flatMap(wrapWithinMax);
    } else {
      const words = text.split(/\s+/).filter(Boolean);
      if (words.length <= 4) {
        lines = [words.join(" ")];
      } else if (words.length <= 8) {
        const mid = Math.ceil(words.length / 2);
        lines = [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
      } else {
        lines = wrapWithinMax(text);
      }
    }
    const isLight = headlineStyle === "white" || headlineStyle === "light";
    const isYellow = headlineStyle === "yellow";
    // User transform on top of the per-style anchor: free X (% of width)
    // + scale, plus the existing Y in pixels. We compose them into a CSS
    // transform on the wrapper so the styled position is preserved.
    const xPx = (headlineXPosition || 0) * (W / 100);
    const yPx = (headlineYPosition || 0);
    const sc = (headlineScale && headlineScale > 0) ? headlineScale : 1;
    const userTransform = (xPx === 0 && yPx === 0 && sc === 1)
      ? ""
      : `transform:translate(${xPx.toFixed(0)}px, ${yPx.toFixed(0)}px) scale(${sc.toFixed(3)});transform-origin:${isYellow ? "right center" : "center top"};`;
    // ف١٠: لوك الهوك ٢ يضع العنوان عند تقاطع الفيديوهين (~44%).
    const topPct = hookStyle === 2 ? "44%" : "11.46%";
    const wrapStyle = isYellow
      ? `position:absolute;left:0;right:0;bottom:35.4%;display:flex;flex-direction:column;align-items:flex-end;padding-right:5.5%;gap:0.6%;direction:ltr;z-index:25;${userTransform}`
      : `position:absolute;left:0;right:0;top:${topPct};display:flex;flex-direction:column;align-items:center;gap:0.21%;z-index:25;${userTransform}`;
    const lineSpans = lines.map(l => {
      if (isYellow) {
        return `<span style="display:inline-block;font-size:80px;font-weight:900;color:#000;background:#FFE500;padding:8px 26px;border-radius:6px;direction:rtl;font-family:${fontFamily};">${escapeHtml(l)}</span>`;
      }
      if (isLight) {
        return `<span style="font-size:80px;font-weight:900;color:#000;background:#fff;padding:15px 26px;border-radius:20px;font-family:${fontFamily};box-shadow:0 8px 20px rgba(0,0,0,0.25);">${escapeHtml(l)}</span>`;
      }
      // dark
      return `<span style="position:relative;display:inline-block;font-size:68px;font-weight:700;color:#fff;font-family:${fontFamily};padding:0 8px;background:linear-gradient(transparent 55%, rgba(50,50,50,0.85) 55%, rgba(50,50,50,0.85) 100%);">${escapeHtml(l)}</span>`;
    }).join("");
    headlineBlock = `<div class="clip headline" data-start="0" data-duration="6" data-track-index="4" style="${wrapStyle}">
  ${lineSpans}
</div>`;
  }

  // ───── Audio ─────
  // cut.mp4 already contains the speaker's voice (no `muted` attribute).
  // SFX / music tracks are emitted via `audioBlocks` above.
  const sfxBlocks = audioBlocks;

  // Build a JS object that maps each motion iframe id → { start, dur } so
  // master.html can drive each iframe's internal seek as the master timeline
  // ticks. Without this the HF screenshot capture sees the iframe frozen at
  // t=0 — every motion in the rendered video would just be a static first
  // frame instead of the animated composition the editor preview shows.
  const motionDriverData = motionsPlan
    .filter(m => m.htmlPath)
    .map((m, i) => ({ id: `motion-${i}-iframe`, start: m.startSec, dur: m.endSec - m.startSec, seekOffset: m.seekOffset || 0 }));

  // Kinetic Handoff on #cut for TEMPLATE motions (m14). The template iframe is a
  // transparent overlay; the real #cut does the visible push-in + slide so the
  // cut into the motion scene feels kinetic, mirroring the skill's HANDOFF on
  // #main-video. AI-designed motions (engine !== 'template') and templates flagged
  // noKineticHandoff (circle-pop) are skipped — #cut stays put for them.
  //   T0 = startSec (scene reveal, output time) · SC = endSec (scene cleared).
  const kineticHandoffAnims = (motionsPlan || [])
    .filter(m => m.htmlPath && m.engine === "template" && !m.noKineticHandoff)
    .map(m => {
      const T0 = m.startSec, SC = m.endSec;
      // Single source of timing/geometry shared with the preview (motion-handoff.js)
      // so preview == render exactly. xPercent (not px) so the slide is resolution-
      // independent: HANDOFF_SLIDE_PCT = 80px on a 1080px stage.
      const T = HANDOFF_TIMING;
      const SLIDE = HANDOFF_SLIDE_PCT.toFixed(4);
      const zoomInAt = (T0 - HANDOFF_ZOOM_IN_LEAD).toFixed(3);
      const slideInAt = (T0 - T.slideInDur).toFixed(3);
      const zoomOutAt = (SC + T.zoomOutLag).toFixed(3);
      return [
        // ENTRY: push-in zoom then slide left, slide finishes at the cut (power2.in).
        `tl.to("#cut", { scale: ${HANDOFF_SCALE}, duration: ${T.zoomInDur}, ease: "power2.in", transformOrigin: "center center" }, ${zoomInAt});`,
        `tl.to("#cut", { xPercent: -${SLIDE}, duration: ${T.slideInDur}, ease: "power2.in" }, ${slideInAt});`,
        // EXIT: instant jump to pre-zoomed/shifted-right, then settle back (power2.out).
        `tl.set("#cut", { xPercent: ${SLIDE}, scale: ${HANDOFF_SCALE} }, ${SC.toFixed(3)});`,
        `tl.to("#cut", { xPercent: 0, duration: ${T.slideOutDur}, ease: "power2.out" }, ${SC.toFixed(3)});`,
        `tl.to("#cut", { scale: 1.0, duration: ${T.zoomOutDur}, ease: "power2.out" }, ${zoomOutAt});`,
      ].join("\n  ");
    }).join("\n  ");

  // Speaker-shift tweens: while a split is active, push the cut.mp4 video
  // 25% downward so the speaker's face is visible BELOW the b-roll on the
  // top half (mirroring LiveBrollOverlay's behavior in preview). User
  // explicitly asked for this — without the tween the speaker's face
  // ends up half-covered by the split clip.
  // قاعدة عامة (لكل الأنماط): المتحدث ينزل عند السبلت ويطلع بعده — لكن السبلتات
  // المتجاورة (الملتصقة) تُجمع في "سلسلة" واحدة فالمتحدث ينزل مرة عند بدايتها
  // ويطلع مرة عند نهايتها، بدل ما يطلع/ينزل بين كل سبلتين ملتصقين (يخبط الفيديو).
  // السبلت المنفرد يبقى ينزل/يطلع كالعادة (القاعدة الأصلية محفوظة).
  const splitRuns = computeSplitRuns(brollsPlan);
  const splitShiftAnims = splitRuns.map((r) => {
    const down = (H * 0.25).toFixed(2);
    const startsAtVideoStart = r.startSec < 0.5;
    const endsAtVideoEnd = r.endSec >= totalSec - 0.1;
    // النزول: فوري لو السلسلة تبدأ من بداية الفيديو، وإلا تدريجي.
    const downCmd = startsAtVideoStart
      ? `tl.set("#cut", { y: ${down} }, ${r.startSec.toFixed(3)});`
      : `tl.fromTo("#cut", { y: 0 }, { y: ${down}, duration: ${FADE_SEC}, ease: "power1.out", immediateRender: false }, ${r.startSec.toFixed(3)});`;
    // الطلوع: نتخطّاه لو السلسلة تمتد حتى نهاية الفيديو (يبقى نازل للنهاية).
    const upCmd = endsAtVideoEnd
      ? ""
      : `tl.to("#cut", { y: 0, duration: ${FADE_SEC}, ease: "power1.in", immediateRender: false }, ${(r.endSec - FADE_SEC).toFixed(3)});`;
    return [downCmd, upCmd].filter(Boolean).join("\n  ");
  }).join("\n  ");

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<title>Master Composition</title>
<link href="${GOOGLE_FONTS_URL}" rel="stylesheet" />
<script src="${baseUrl}/motion/hyperframes/lib/gsap.min.js"></script>
<style>
  ${customFontFaces}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #000; font-family: ${fontFamily}; }
  /* Root must fill the stage so percentage-positioned children (caption
     bottom: 23.4%, headline top: 11.46%) resolve against the real frame
     height — without this the root collapses to 0 and all percent offsets
     vanish, hiding every caption and headline in the rendered output. */
  #root { position: absolute; inset: 0; width: ${W}px; height: ${H}px; }
  .clip { will-change: opacity, transform; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${totalSec.toFixed(3)}" data-width="${W}" data-height="${H}">
  <video id="cut" data-start="0" data-duration="${totalSec.toFixed(3)}" data-track-index="0"
         src="${baseUrl}/api/video?id=${projectId}&type=file&filename=cut.mp4"
         style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0;transform-origin:center center;"></video>

${brollLayerBlock}

${transitionsHtml}

${motionBlocks}

${captionBlocks.join("\n")}

${(icons || []).map((ic, i) => {
  const id = `icon-${i}`;
  // Colored Iconify sets ship their own palette — don't override with ?color.
  const COLORED = new Set(["fluent-emoji-flat","flat-color-icons","fluent-emoji","noto","twemoji","logos","streamline-emojis","emojione","vscode-icons","openmoji","fxemoji"]);
  const prefix = (ic.iconName || "").split(":")[0];
  const src = COLORED.has(prefix)
    ? `https://api.iconify.design/${encodeURIComponent(ic.iconName)}.svg`
    : `https://api.iconify.design/${encodeURIComponent(ic.iconName)}.svg?color=%23${(ic.color || "#ffffff").replace(/^#/, "")}`;
  return `<img id="${id}" class="clip icon-anim" data-start="${(+ic.time).toFixed(3)}" data-duration="${(+ic.duration).toFixed(3)}" data-track-index="11" src="${src}" alt="" style="position:absolute;left:${(+ic.x).toFixed(2)}%;top:${(+ic.y).toFixed(2)}%;width:${(+ic.size).toFixed(0)}px;height:${(+ic.size).toFixed(0)}px;transform:translate(-50%,-50%);z-index:12;opacity:0;pointer-events:none;" />`;
}).join("\n")}

${headlineBlock}

${sfxBlocks}
</div>
<script>
  window.__timelines = window.__timelines || {};
  // The master timeline is paused; HyperFrames seeks it per frame. Each
  // caption / hook word's entrance tween is positioned at the clip's
  // absolute data-start so the animation lines up with when HF reveals it.
  const tl = gsap.timeline({ paused: true });
  ${captionAnims.join("\n  ")}
  ${splitShiftAnims}
  ${kineticHandoffAnims}

  // ── Iframe seek bridge ──
  // HyperFrames seeks the master timeline per frame, but the motion iframes
  // each hold their OWN internal GSAP timeline that the parent runtime
  // doesn't know how to advance. We hook the master tl's onUpdate to push
  // a postMessage seek to every active motion iframe so its internal
  // animation lines up with where HF is in the master timeline.
  const HF_MOTION_DRIVERS = ${JSON.stringify(motionDriverData)};
  function driveMotionIframes(tNow) {
    for (const m of HF_MOTION_DRIVERS) {
      const win = tNow - m.start;
      if (win < 0 || win > m.dur) continue;
      // Template motions mount cutLocal seconds before their scene reveals; add
      // the offset so the iframe's internal CUT lands at the motion's start.
      const local = win + (m.seekOffset || 0);
      const ifr = document.getElementById(m.id);
      if (!ifr || !ifr.contentWindow) continue;
      // Synchronous direct call — the harness exposes its tl + applySeek
      // on the iframe's window. Direct seeks finish before HF takes the
      // screenshot. Fallback to postMessage for iframes still loading.
      try {
        const api = ifr.contentWindow.__HF_MOTION_API;
        if (api && typeof api.applySeek === "function") {
          api.applySeek(local);
        } else {
          ifr.contentWindow.postMessage({ type: "seek", time: local }, "*");
        }
      } catch {
        try { ifr.contentWindow.postMessage({ type: "seek", time: local }, "*"); } catch {}
      }
    }
  }
  // Icon fade-in / fade-out tweens — match the live overlay's 0.2s ramps.
  ${(icons || []).map((ic, i) => {
    const start = +ic.time;
    const dur = +ic.duration;
    const FADE = 0.2;
    return `tl.fromTo("#icon-${i}", { opacity: 0 }, { opacity: 1, duration: ${FADE}, immediateRender: false }, ${start.toFixed(3)});\n  tl.to("#icon-${i}", { opacity: 0, duration: ${FADE}, immediateRender: false }, ${(start + dur - FADE).toFixed(3)});`;
  }).join("\n  ")}

  tl.eventCallback("onUpdate", () => driveMotionIframes(tl.time()));
  window.__timelines["main"] = tl;
</script>
</body>
</html>
`;
}

export async function POST(request) {
  try {
    const {
      projectId,
      captionStyle = "creator",
      hookStyle = 1,
      headlineStyle = "dark",
      fontId = DEFAULT_FONT_ID,
      headlineYPosition = 0,
      headlineXPosition = 0,
      headlineScale = 1,
    } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(process.cwd(), "projects", projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    // Resolve base URL from request — same trick we used to fix Remotion
    // ECONNREFUSED. master.html references via absolute URLs so the
    // HyperFrames render's headless Chromium can fetch our /api endpoints.
    const reqUrl = new URL(request.url);
    const baseUrl = process.env.NEXT_PUBLIC_API_URL || `${reqUrl.protocol}//${reqUrl.host}`;

    // Load project data
    const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
    const inputPath = meta.inputPath;
    const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8").catch(() => "{}")) || meta.videoInfo || {};
    const finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
    const segments = (finalSegments?.segments || []).filter(s => (s.end || 0) > (s.start || 0));
    if (segments.length === 0) {
      return NextResponse.json({ error: "لا يوجد مقاطع محفوظة" }, { status: 400 });
    }
    const captions = await readFile(join(projectDir, "captions.json"), "utf-8").then(JSON.parse).catch(() => []);
    const headlines = await readFile(join(projectDir, "headlines.json"), "utf-8").then(JSON.parse).catch(() => []);
    const motionCodes = await readFile(join(projectDir, "motion_codes.json"), "utf-8").then(JSON.parse).catch(() => []);
    const audioTracks = await readFile(join(projectDir, "audio_tracks.json"), "utf-8").then(JSON.parse).catch(() => []);
    // Custom fonts uploaded by the user — entries persist in fonts.json so
    // the render reads them the same way preview does. Each entry is shaped
    // { id, name, filename } (filename is the saved .ttf/.woff/.woff2 in the
    // project directory).
    const customFonts = await readFile(join(projectDir, "fonts.json"), "utf-8").then(JSON.parse).catch(() => []);
    const icons = await readFile(join(projectDir, "icons.json"), "utf-8").then(JSON.parse).catch(() => []);

    const progressPath = join(projectDir, "progress.json");
    await writeFile(progressPath, JSON.stringify({ progress: 5, status: "rendering", current: 0, total: 0 }));

    // ───── Step A: concatenate kept segments → cut.mp4 ─────
    await writeFile(progressPath, JSON.stringify({ progress: 10, status: "rendering", stage: "concat" }));
    await concatSegments(projectDir, inputPath, segments, videoInfo);

    // ───── Step B: build motion + b-roll plan in output time ─────
    const totalSec = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
    // Use the SAME overlay planner the editor preview + Remotion render
    // use, so render windows are identical across all three rendering paths.
    const fps = videoInfo.fps || 30;
    // النمط split-broll: السبلت يغطّي كامل مدة كل مقطع (من المصدر computeOverlayPlan)
    // فتتلاصق وتغطّي الفيديو — والمتحدث يبقى ثابتاً (قاعدة السلاسل بالأسفل).
    const allSplit = meta.mode === "split-broll";
    const plan = computeOverlayPlan({ motionCodes, segments, fps, allSplit });
    const motionsPlan = plan.motions
      .filter(p => p.m?.type === "motion")
      .map(p => ({ ...p.m, startSec: p.startSec, endSec: p.endSec }));
    // نُبقي شكل خطة computeOverlayPlan كما هو ({ m, startSec, endSec }) — نفس
    // الشكل الذي يستهلكه مسار المعاينة /api/project/broll-layer حرفياً.
    const brollsPlan = plan.brolls.filter(p => p.m?.filename);

    // HyperFrames CLI expects a project DIRECTORY containing index.html +
    // hyperframes.json + meta.json. Build that scaffold inside
    // projects/<id>/hyperframes/ and run the render from there.
    const hfDir = join(projectDir, "hyperframes");
    if (!existsSync(hfDir)) await mkdir(hfDir, { recursive: true });
    const indexPath = join(hfDir, "index.html");
    // بند ٤ (data-driven): نفس قاعدة المعاينة حرفياً — النمطان الجديدان بلا هوك
    // افتراضياً، إلا لو المستخدم فعّله (meta.hookEnabled أو هدلاين موجود).
    const isOverlayMode = meta.mode === "split-broll" || meta.mode === "broll-only";
    // العلم الصريح (hookEnabled true/false) يتغلب؛ وإلا نستدل بوجود هدلاين فعلي.
    const hookOn = meta.hookEnabled === true ? true
      : meta.hookEnabled === false ? false
      : !!(headlines && headlines[0]);
    const noHook = isOverlayMode && !hookOn;
    const html = buildMasterHtml({
      projectId, totalSec, videoInfo, motionsPlan, brollsPlan,
      captions, headlines, headlineStyle, baseUrl, audioTracks,
      fontId, customFonts, captionStyle, hookStyle,
      headlineYPosition, headlineXPosition, headlineScale,
      icons, noHook, allSplit,
    });
    await writeFile(indexPath, html, "utf-8");
    // طبقة البي رول الموحّدة — نفس buildLayerParts الذي يخدم معاينة المحرر،
    // بصيغة sub-composition يحمّلها master عبر data-composition-src.
    const layerParts = buildLayerParts({ projectId, brolls: brollsPlan, totalSec, mediaBase: baseUrl });
    await writeFile(join(hfDir, "broll-layer.html"), buildSubCompositionHtml({
      parts: layerParts, totalSec,
      W: videoInfo.width || 1080, H: videoInfo.height || 1920,
      gsapSrc: `${baseUrl}/motion/hyperframes/lib/gsap.min.js`,
    }), "utf-8");
    await writeFile(join(hfDir, "hyperframes.json"), JSON.stringify({
      $schema: "https://hyperframes.heygen.com/schema/hyperframes.json",
      paths: { blocks: ".", components: ".", assets: "." },
    }, null, 2));
    await writeFile(join(hfDir, "meta.json"), JSON.stringify({
      id: `${projectId}-master`,
      name: `${projectId}-master`,
      createdAt: new Date().toISOString(),
    }, null, 2));

    // ───── Step D: invoke hyperframes render in the background ─────
    const outputPath = join(projectDir, "final_output.mp4");
    const logPath = join(projectDir, "render.log");
    const scriptPath = join(projectDir, "render.sh");
    // Track output mtime BEFORE render — so we can tell apart a real new
    // render from a leftover file from a previous Remotion run. The success
    // check compares the post-render mtime against this token.
    const beforeMtimeMs = existsSync(outputPath)
      ? Math.floor((await stat(outputPath)).mtimeMs)
      : 0;
    // HyperFrames CLI needs both ffmpeg + ffprobe on PATH. We bundle them
    // via npm packages (ffmpeg-static + @ffprobe-installer/ffprobe) so the
    // render works on any dev box without a system ffmpeg install.
    const ffprobeBin = join(process.cwd(), "node_modules", "@ffprobe-installer", process.platform === "darwin" && process.arch === "arm64" ? "darwin-arm64" : process.platform + "-" + process.arch);
    const renderScript = [
      '#!/bin/bash',
      `export PATH="${ffmpegStaticDir}:${ffprobeBin}:/usr/local/bin:/opt/homebrew/bin:$PATH"`,
      `cd "${hfDir}"`,
      `echo '{"progress":15,"status":"rendering","stage":"hyperframes"}' > "${progressPath}"`,
      `npx --yes hyperframes@0.5.3 render --output "${outputPath}" --fps ${fps} > "${logPath}" 2>&1`,
      // Real-success test: file exists AND its mtime is newer than the
      // pre-render stamp. The old Remotion final_output.mp4 lying around
      // would otherwise mask a HyperFrames failure.
      `BEFORE=${beforeMtimeMs || 0}`,
      `if [ -f "${outputPath}" ]; then`,
      `  AFTER=$(stat -f %m "${outputPath}" 2>/dev/null || stat -c %Y "${outputPath}" 2>/dev/null || echo 0)`,
      `  if [ "$AFTER" -gt $((BEFORE / 1000)) ]; then`,
      `    echo '{"progress":100,"status":"success","engine":"hyperframes"}' > "${progressPath}"`,
      `  else`,
      `    echo '{"progress":0,"status":"failed","engine":"hyperframes","reason":"file_not_updated"}' > "${progressPath}"`,
      `  fi`,
      `else`,
      `  echo '{"progress":0,"status":"failed","engine":"hyperframes","reason":"file_missing"}' > "${progressPath}"`,
      `fi`,
    ].join("\n");
    await writeFile(scriptPath, renderScript);
    exec(`nohup bash "${scriptPath}" > /dev/null 2>&1 &`);

    return NextResponse.json({
      success: true,
      engine: "hyperframes",
      master: "master.html",
      cutDur: totalSec,
      motionCount: motionsPlan.length,
      brollCount: brollsPlan.length,
      audioTrackCount: audioTracks.length,
      captionLines: captions.length,
      headline: !!headlines?.[0],
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
