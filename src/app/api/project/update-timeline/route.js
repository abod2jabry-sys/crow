import { NextResponse } from "next/server";
import { writeFile, readFile } from "fs/promises";
import { join } from "path";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";

function buildFinalSegments(decisions, silences) {
    const finalSegments = [];
    
    // Sort everything
    const allItems = [
      ...decisions.map(d => ({ ...d, type: 'decision' })),
      ...silences.map(s => ({ ...s, type: 'silence' }))
    ].sort((a, b) => a.start - b.start);
  
    let currentOut = 0;
    
    for (const item of allItems) {
      if (item.type === 'decision' && item.status === 'keep') {
        finalSegments.push({
          start: item.start,
          end: item.end,
          text: item.text,
          outputStart: currentOut,
          outputEnd: currentOut + (item.end - item.start)
        });
        currentOut += (item.end - item.start);
      }
    }
  
    return finalSegments;
}
  
function buildSegmentMeta(finalSegments, fps = 24) {
    return finalSegments.map(seg => ({
        ...seg,
        fromFrame: seg.outputStart * fps,
        toFrame: seg.outputEnd * fps,
        durationFrames: (seg.outputEnd - seg.outputStart) * fps
    }));
}

// ─── skill-port بند ٥: Word-level cut anchoring ───────────────────────────
// تثبيت حدود كل سقمنت keep على timestamps الكلمات الفعلية (مو حدود whisper
// المقرّبة) عشان القص يكون دقيق ومافي سكتة بصرية عند الكتات.
//   • head padding −0.05s · tail padding +0.10s
//   • قاعدة L5: لو آخر كلمة مدتها > 1.5s فهي "سكتة ممتدة ضمن timestamp الكلمة"
//     → نقصّ النهاية إلى word.start + min(1.0, dur) + tail.
// اختيار الكلمات يعتمد على start_time (لا end_time) ليكون idempotent: بعد ما
// تقصّ L5 النهاية، آخر كلمة يبقى start_time لها داخل النطاق فما تنحذف عند
// إعادة التشغيل. (تقسيم الفجوة الداخلية >0.5s مؤجّل لتجنّب إعادة هيكلة مصفوفة
// decisions ومزامنة motion_codes — يُنفّذ لاحقاً بحذر.)
const WORD_HEAD_PAD = 0.05;
const WORD_TAIL_PAD = 0.10;
const L5_LONG_WORD_SEC = 1.5;
const L5_MAX_TAIL_SEC = 1.0;

function anchorDecisionToWords(dec, speechBlocks, removeRanges = []) {
    if (dec.status !== "keep") return dec;
    const tol = 0.15;
    // بند ٥: كلمة حذفها المستخدم صراحةً (منتصفها داخل نطاق remove) لا تدخل في
    // التثبيت — وإلا التولرنس (±0.15) + البادينج (+0.10) "يبلعون" حذفاً قصيراً
    // بمدة كلمة (~0.3ث) ويرجّعونه داخل المقطع المجاور فيضيع الحذف نهائياً.
    const midInRemoved = (w) => {
        const mid = (w.start_time + (w.end_time ?? w.start_time)) / 2;
        return removeRanges.some(r => mid > r.start + 0.01 && mid < r.end - 0.01);
    };
    const words = [];
    for (const b of (speechBlocks || [])) {
        for (const w of (b.words || [])) {
            const ws = w.start_time;
            if (ws == null) continue;
            // start-based inclusion (idempotent under L5)
            if (ws >= dec.start - tol && ws <= dec.end + tol && !midInRemoved(w)) words.push(w);
        }
    }
    if (!words.length) return dec;
    words.sort((a, b) => a.start_time - b.start_time);
    const first = words[0];
    const last = words[words.length - 1];
    let start = Math.max(0, first.start_time - WORD_HEAD_PAD);
    let end = (last.end_time ?? last.start_time) + WORD_TAIL_PAD;
    // L5 — masked trailing silence inside the last word's timestamp.
    const lastDur = (last.end_time ?? last.start_time) - last.start_time;
    if (lastDur > L5_LONG_WORD_SEC) {
        end = last.start_time + Math.min(L5_MAX_TAIL_SEC, lastDur) + WORD_TAIL_PAD;
    }
    // بند ٥: حدود المقطع المثبَّت لا تمتد إطلاقاً لداخل نطاق حذفه المستخدم —
    // النهاية تتوقف عند بداية الحذف اللاحق، والبداية عند نهاية الحذف السابق.
    for (const r of removeRanges) {
        if (r.start >= dec.end - 0.01 && end > r.start) end = r.start;
        if (r.end <= dec.start + 0.01 && start < r.end) start = r.end;
    }
    if (end <= start + 0.05) end = start + 0.05; // guard
    return { ...dec, start, end };
}

function anchorSegmentsToWords(decisions, speechBlocks) {
    if (!Array.isArray(speechBlocks) || speechBlocks.length === 0) return decisions;
    // نطاقات الحذف الصريحة من قرارات المستخدم — تُمرَّر لكل تثبيت keep.
    const removeRanges = decisions
        .filter(d => d.status === "remove")
        .map(d => ({ start: d.start, end: d.end }));
    return decisions.map(d => anchorDecisionToWords(d, speechBlocks, removeRanges));
}

export async function POST(request) {
    try {
        const payload = await request.json();
        const { projectId, decisions, silences } = payload;

        if (!projectId || !decisions) {
            return NextResponse.json({ error: "Missing parameters" }, { status: 400 });
        }

        // إصلاح السباق: الحفظ التلقائي يكتب ٥ ملفات ويمكن أن يتزامن مع
        // replace-broll/update-broll/regenerate-motion — نسلسل كل الجسم تحت
        // قفل المشروع ونكتب ذرّياً (نفس نمط build-motion-template).
        return await withProjectLock(String(projectId), async () => {
        const projectDir = join(process.cwd(), "projects", String(projectId));
        const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
        const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8"));

        // Load word-level transcript early — used for word-anchoring + captions.
        let speechBlocks = [];
        try { speechBlocks = JSON.parse(await readFile(join(projectDir, "speech_blocks.json"), "utf-8")); } catch(e){}

        // skill-port بند ٥: ثبّت حدود القرارات على الكلمات قبل أي بناء حتى تبقى
        // segments_decision / final_segments / captions كلها متطابقة.
        const anchoredDecisions = anchorSegmentsToWords(decisions, speechBlocks);

        // 1. Save anchored decisions & silences (always — fast)
        await writeJsonAtomic(join(projectDir, "segments_decision.json"), anchoredDecisions);
        if (silences) {
            await writeJsonAtomic(join(projectDir, "silences.json"), silences);
        }

        // Load old final_segments and motion_codes BEFORE rebuilding
        let oldSegments = [];
        let motionCodes = [];
        try {
            const oldData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
            oldSegments = oldData.segments || [];
            motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8"));
        } catch(e) {}

        // 2. Build segment mapping (always — fast)
        const fps = Math.round(videoInfo.fps || 30);
        const finalSegmentsList = buildFinalSegments(anchoredDecisions, silences || []);
        const segmentMeta = buildSegmentMeta(finalSegmentsList, fps);

        const totalNewDuration = segmentMeta.reduce((sum, s) => sum + (s.end - s.start), 0);

        const segmentData = {
          segments: segmentMeta,
          totalDuration: totalNewDuration,
          originalDuration: videoInfo.duration,
          removedCount: {
            total: anchoredDecisions.filter((d) => d.status === "remove").length,
            kept: anchoredDecisions.filter((d) => d.status === "keep").length,
          },
        };

        await writeJsonAtomic(join(projectDir, "final_segments.json"), segmentData);

        // Remap motion segmentIndex using originalStartTime (more reliable than index)
        if (motionCodes.length > 0 && segmentMeta.length > 0) {
            const updatedCodes = motionCodes.map(mc => {
                // Use originalStartTime if available, otherwise fall back to old segment start
                const origTime = mc.originalStartTime !== undefined
                    ? mc.originalStartTime
                    : (oldSegments[mc.segmentIndex]?.start || 0);

                // Find the segment that contains this original time
                let bestIdx = 0, bestDiff = Infinity;
                segmentMeta.forEach((seg, i) => {
                    // Exact match: origTime falls within segment
                    if (origTime >= seg.start && origTime <= seg.end) {
                        bestIdx = i; bestDiff = 0; return;
                    }
                    const diff = Math.abs(seg.start - origTime);
                    if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
                });

                return { ...mc, segmentIndex: bestIdx, originalStartTime: origTime };
            });
            await writeJsonAtomic(join(projectDir, "motion_codes.json"), updatedCodes);
        }

        // 3. Build Captions (always — fast) — from the anchored decisions so
        //    the caption windows line up exactly with the word-anchored cuts.
        let outputTime = 0;
        const captions = [];
        for (const seg of anchoredDecisions) {
            if (seg.status === "keep") {
                const duration = seg.end - seg.start;
                let segWords = [];
                for (const block of speechBlocks) {
                    if (block.words) {
                        for (const w of block.words) {
                            if (w.start_time >= seg.start - 0.1 && w.end_time <= seg.end + 0.1) {
                                segWords.push({
                                    text: w.content,
                                    globalStart: outputTime + Math.max(0, w.start_time - seg.start),
                                    globalEnd: outputTime + Math.max(0, w.end_time - seg.start)
                                });
                            }
                        }
                    }
                }
                captions.push({
                    text: seg.text || "",
                    startTime: outputTime,
                    endTime: outputTime + duration,
                    words: segWords
                });
                outputTime += duration;
            }
        }
        await writeJsonAtomic(join(projectDir, "captions.json"), captions);

        // Save metadata and return — preview is now rendered in the browser via segment-skip
        meta.updatedAt = Date.now();
        await writeJsonAtomic(join(projectDir, "meta.json"), meta);
        return NextResponse.json({ success: true, saved: true, newDuration: totalNewDuration });
        }); // نهاية withProjectLock

    } catch (error) {
        console.error("Timeline Update Error:", error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}
