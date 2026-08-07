// Auto-add sound effects + transition cues to a project. User direction:
// "خليه لوحده يضيف الساوند افكت" — the AI decides where to drop SFX without
// requiring the user to upload anything manually.
//
// Approach: heuristic placement using the bundled stock library in
// public/sounds/. Each track is tagged `library: true` so the live overlay
// + render pipeline serve them from /sounds/<file> instead of the
// per-project audio-tracks/ folder.
//
// قواعد التوزيع (بلا استدعاء Claude — تكلفة صفر) — حسب جلسة التوزيع مع المستخدم:
//   1. shutter1  عند بداية الفيديو (فتح الهوك)                — ٤٠٪
//   2. riser     ينتهي مع آخر كلمة بالهوك (يبدأ = hookEnd-مدته) — ٤٠٪
//   3. motion-in ثانية قبل ظهور كل موشن · motion-out ثانية قبل اختفائه — ٥٠٪
//   4. محتوى الموشن: نص كامل (يظهر مرة واحدة) → hit2 عند الظهور (٤٠٪).
//      كلمة-بكلمة (TEMPLATE_WORD_REVEAL) → تك (hit) مع كل كلمة عند ظهورها.
//   5. whoosh    مع ترنزشن البيرول/السبلت فقط (لا صوت ظهور آخر لها)
//   6. motion-whoosh لقوالب بعينها (TEMPLATE_SFX) عند لقطتها الرئيسية داخل القالب.
//   • صوت كل كلمة هوك (hit1, ٥٠٪) يُدار في طبقة الهوك/الكابشن (computeHookHits) لا هنا.
//
// السجل المركزي للأسماء/النِسَب: src/lib/sfx-library.js (المصدر الوحيد).
// Existing SFX in audio_tracks.json with `library: true` are replaced; user
// uploads (no library flag) are preserved.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { computeOverlayPlan } from "@/lib/overlay-timing";
// File → role/volume table lives in the central registry. `file` stays a
// basename; the overlay/render pipeline resolves the sub-folder via sfxUrl().
import { SFX_LIBRARY } from "@/lib/sfx-library";
import { mergeFirstSentence } from "@/lib/accum-hook";

export const dynamic = "force-dynamic";

// «كلمة-بكلمة» = القالب يكشف نصّه بالتدريج. التعريف مشتقّ من TEMPLATE_WORD_REVEAL
// (المُحقَّق من كود القوالب نفسها) — لا قائمة ثانية. كانت هناك قائمة يدوية منفصلة
// اختلفت عن الواقع فسبّبت عطباً: spotlight-num ناقص منها (فما كان ياخذ تك كلماته
// رغم أنه متدرّج)، وarrow-trail/circle-numbers-reveal مدرجان فيها خطأً (ليبلات
// تظهر معاً وشرائح أرقام — ليست كلمات). المصدر الواحد يمنع تكرار العطب.
// quote-paper مع pre_written: القالب يحذف tween التدرّج فالنص يظهر كاملاً ⇒ ليس متدرّجاً.
function isWordByWordMotion(m) {
  if (!m || m.engine !== "template" || !m.template) return false; // موشن AI مخصّص → كامل
  if (m.template === "quote-paper" && m.templateProps?.pre_written) return false;
  return Object.prototype.hasOwnProperty.call(TEMPLATE_WORD_REVEAL, m.template);
}

// ───── تك مع كل كلمة تظهر بالتدريج داخل قوالب الموشن ─────
// (طلب المستخدم بعد تراجعه عن الإلغاء السابق: «بدي هذا الصوت يظهر مع جمل تظهر
//  كلمة كلمة بالموشن، ويظهر الصوت مع كل كلمة، مستواه ٤٠٪».)
//
// القيم **مقروءة من القوالب نفسها** لا محفوظة يدوياً — كل سطر يقابل tween فعلي:
//   icon-callout        .ic-word  @3.0  stagger 0.15   (cut 3.0 ⇒ +0.00)
//   image-headline-zoom .ih-word  @3.45 stagger 0.10   (cut 3.0 ⇒ +0.45)
//   quote-paper         .qp-word  @3.9  stagger 0.12   (cut 2.5 ⇒ +1.40)
//   gold-price          .gp-wi    @0.5  stagger 0.12   (cut 0   ⇒ +0.50)
//   growth-chart        .gc-wi    @0.35 stagger 0.12   (cut 0   ⇒ +0.35)
//   doc-reveal          .wi       @2.0  stagger 0.10   (cut 0   ⇒ +2.00)
//   spotlight-num       .wi       @0.4  stagger 0.14   (cut 0   ⇒ +0.40)
//
// مستثناة عمداً بعد الفحص (ليست كلمة-بكلمة رغم وجود stagger):
//   arrow-trail           — الليبلات تظهر **معاً** (بلا stagger)
//   circle-numbers-reveal — شرائح أرقام لا كلمات
//   circle-reveal-split   — صفوف أعمدة إحصائية لا كلمات
//   quote-paper + pre_written — القالب يحذف tween التدرّج (النص يظهر كاملاً)
//
// `cls` = صنف سبان الكلمة؛ نعدّ السبانات من الـHTML المبني فعلاً بدل تخمين
// عددها من templateProps (doc-reveal مثلاً يجمع كلمات العنوان + المتن). تحقّق:
// ٣٤ موشن حقيقي، صفر تباين بين العدّ والـprops.
const TEMPLATE_WORD_REVEAL = {
  "icon-callout":        { start: 3.0,  stagger: 0.15, cls: "ic-word" },
  "image-headline-zoom": { start: 3.45, stagger: 0.10, cls: "ih-word" },
  "quote-paper":         { start: 3.9,  stagger: 0.12, cls: "qp-word" },
  "gold-price":          { start: 0.5,  stagger: 0.12, cls: "gp-wi"   },
  "growth-chart":        { start: 0.35, stagger: 0.12, cls: "gc-wi"   },
  "doc-reveal":          { start: 2.0,  stagger: 0.10, cls: "wi"      },
  "spotlight-num":       { start: 0.4,  stagger: 0.14, cls: "wi"      },
};

// عدد سبانات الكلمة في الـHTML المبني. الصنف قد يتبعه صنف تمييز
// (`class="ic-word ic-word-hl"`) فنقبل اقتباساً أو مسافة بعده.
function countWordSpans(html, cls) {
  return (html.match(new RegExp('class="' + cls + '(?:"|\\s)', "g")) || []).length;
}

// ───── ووش مربوط بقالب بعينه (طلب المستخدم: «الصوت مدموج مع الموشن دائماً») ─────
// القيمة = **الوقت داخل القالب** (لا داخل نافذة الموشن). القالب يُقاد بـ
//   local = (currentTime − motionStart) + seekOffset
// فالوقت المطلق = motionStart + (at − seekOffset). نخزّن الوقت الداخلي لا الفرق،
// حتى لو تغيّر cut_local للقالب يبقى الصوت ملتصقاً بلقطته الصحيحة.
//
// المصادر (مقروءة من القوالب نفسها، لا تخمين):
//   arrow-trail 4.5        = لحظة نزول السهم الأصفر (tl.to .at-arrow @4.5)، cut 3.0 ⇒ +1.5
//   doc-reveal  0.65       = الورقة تبدأ تظهر عند 1.15 (مقيس بالإطارات) ناقص 0.5 ⇒ +0.65
//   orb-search  0.5        = نصف ثانية بعد ظهور الموشن (cut 0) ⇒ +0.5
//   image-headline-zoom 3.8 = cut 3.0 + 0.8 ⇒ +0.8 (كان +0.5 فأُخّر 0.3 بطلب المستخدم)
const TEMPLATE_SFX = {
  "arrow-trail":         4.5,
  "doc-reveal":          0.65,
  "orb-search":          0.5,
  "image-headline-zoom": 3.8,
};

function makeTrack(kind, startSec) {
  const def = SFX_LIBRARY[kind];
  return {
    id: `sfx-${kind}-${Math.round(startSec * 1000)}`,
    filename: def.file,
    library: true,             // tells overlay/render to read from /sounds/
    label: `auto:${kind}`,
    startTime: Math.max(0, +startSec.toFixed(3)),
    duration: def.duration,
    volume: def.volume,
    auto: true,                // marks this entry as AI-placed (re-runnable)
  };
}

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) {
      return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    }
    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    const finalSegments = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
    const segments = finalSegments?.segments || [];
    if (segments.length === 0) {
      return NextResponse.json({ error: "لا توجد مقاطع محفوظة" }, { status: 400 });
    }
    const videoInfo = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8").catch(() => "{}")) || {};
    const motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8").catch(() => "null")) || [];
    const captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8").catch(() => "null")) || [];

    const totalSec = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
    const fps = videoInfo.fps || 30;
    const plan = computeOverlayPlan({ motionCodes, segments, fps });

    const newTracks = [];

    // ═══ توزيع الساوند إفكت (حسب جلسة التوزيع مع المستخدم) ═══

    // ١) شتر فتح الهوك — أول جزء من الثانية، فوراً (٤٠٪).
    newTracks.push(makeTrack("shutter", 0));

    // ٢) رايزر يبني التوتر وذروته/نهايته **مع آخر كلمة بالهوك** (٤٠٪). لا وقت
    //    بداية محدّد — المهم النهاية: نبدأه (hookEnd - مدته) فينتهي عند آخر كلمة.
    // نهاية الهوك = آخر كلمة بالجملة الأولى **الكاملة** (عبر البلوكات) لا أول بلوك فقط.
    const ms = mergeFirstSentence(captions);
    let hookEndSec = null;
    if (ms?.words?.length) {
      const last = ms.words[ms.words.length - 1];
      hookEndSec = last?.globalEnd ?? last?.endTime ?? ms.endTime ?? null;
    }
    const riserDur = SFX_LIBRARY.riser?.duration || 1.2;
    if (hookEndSec != null) newTracks.push(makeTrack("riser", Math.max(0, hookEndSec - riserDur)));

    // ٣) الموشن: motion-in قبل الظهور بثانية + motion-out قبل الاختفاء بثانية (٥٠٪).
    //    وصوت المحتوى: نص كامل → hit2 عند الظهور (٤٠٪) · كلمة-بكلمة → بلا صوت تيك.
    for (const mo of plan.motions) {
      const inAt = mo.startSec - 1;
      if (inAt >= 0 && inAt < totalSec) newTracks.push(makeTrack("motionIn", inAt));
      const outAt = mo.endSec - 1;
      if (outAt > 0 && outAt < totalSec) newTracks.push(makeTrack("motionOut", outAt));

      const code = mo.m || {};
      // طلب المستخدم: بلا صوت تيك (hit) على كلمات الموشن الكلمة-بكلمة. الموشن
      // الكامل (نص يظهر مرة واحدة) فقط يبقى له hit2 عند الظهور.
      if (!isWordByWordMotion(code) && mo.startSec >= 0 && mo.startSec < totalSec - 0.1) {
        newTracks.push(makeTrack("tk2", mo.startSec));
      }

      // ووش القالب: ملتصق بلقطة بعينها داخل القالب. يُشتقّ من motionCodes الحالية
      // في كل استدعاء لـauto-sfx (بعد المعالجة، وبعد سحب قالب من المكتبة، وبعد
      // تحريك الموشن) ⇒ يلاحق الموشن أينما وُضع، بالـAI أو باليد.
      const tplAt = TEMPLATE_SFX[code.template];
      if (tplAt != null) {
        const wAt = mo.startSec + (tplAt - (code.seekOffset || 0));
        if (wAt >= 0 && wAt < totalSec - 0.1) newTracks.push(makeTrack("motionWhoosh", wAt));
      }

      // تك مع كل كلمة تظهر بالتدريج داخل القالب. عدد الكلمات يُقرأ من الـHTML
      // المبني للموشن نفسه ⇒ الصوت يطابق ما يُعرض فعلاً، لا تخميناً من الـprops.
      const rev = TEMPLATE_WORD_REVEAL[code.template];
      if (rev && isWordByWordMotion(code) && code.htmlPath) {
        let nWords = 0;
        try {
          const html = await readFile(join(projectDir, code.htmlPath), "utf-8");
          nWords = countWordSpans(html, rev.cls);
        } catch { nWords = 0; }
        const off = code.seekOffset || 0;
        for (let i = 0; i < nWords; i++) {
          const t = mo.startSec + (rev.start + i * rev.stagger - off);
          // داخل نافذة الموشن فقط — الكلمة المخفية (النافذة انتهت) بلا صوت.
          if (t >= mo.startSec - 0.05 && t < Math.min(mo.endSec, totalSec)) {
            newTracks.push(makeTrack("motionWordTick", t));
          }
        }
      }
    }

    // ٤) البيرول/السبلت: بلا صوت ظهور خاص — فقط صوت الترنزشن (whoosh) عند الظهور.
    for (const b of plan.brolls) {
      const wAt = b.startSec - 0.25;
      if (wAt >= 0 && wAt < totalSec - 0.2) newTracks.push(makeTrack("whoosh", wAt));
    }

    // ملاحظة: صوت كل كلمة هوك (hit1) لا يُوضع هنا — يُدار في طبقة الهوك/الكابشن
    // (computeHookHits + الرندر) كمصدر توقيت واحد للمعاينة==الرندر.

    // Merge: keep manual uploads + replace previous auto entries.
    const tracksPath = join(projectDir, "audio_tracks.json");
    let existing = [];
    try {
      existing = JSON.parse(await readFile(tracksPath, "utf-8"));
    } catch {}
    const userKept = (existing || []).filter(t => !t.auto);
    const merged = [...userKept, ...newTracks];

    await writeFile(tracksPath, JSON.stringify(merged, null, 2), "utf-8");

    return NextResponse.json({
      success: true,
      added: newTracks.length,
      kept: userKept.length,
      total: merged.length,
      summary: newTracks.map(t => ({ kind: t.label, startTime: t.startTime })),
    });
  } catch (err) {
    return NextResponse.json({ error: err?.message || String(err) }, { status: 500 });
  }
}
