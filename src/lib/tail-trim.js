// تشذيب ذيل المقاطع بالطاقة النسبية — **المصدر الوحيد** الذي يستهلكه المساران:
// خطوة المعالجة (api/process) و إعادة البناء عند أي حفظ/تعديل (api/project/update-timeline).
//
// ═══ لماذا لا نعتمد silencedetect ═══
// قياس فعلي على تسجيل حقيقي (مشروع 0630fdb7): متوسط الصوت -16.6dB والخلفية
// **مستمرة** (موسيقى/ضجيج غرفة)، فلا يوجد امتداد متواصل تحت أي عتبة —
// `silencedetect` عند -32dB (وحتى -24dB) أعطى **صفر سكتة** في 200 ثانية،
// و`silences.json` خرج فارغاً. ومع ذلك كانت 7 مقاطع من 11 تنتهي بسكتة مسموعة
// 0.2–0.6ث. فالعتبة المطلقة عمياء في البيئات الصاخبة مهما ضُبطت.
//
// الصواب قياس **الانخفاض عن مستوى الكلام** لا القيمة المطلقة: نافذة تُعدّ سكوتاً
// إذا كانت أهدأ من متوسط المقطع نفسه بـTAIL_DROP_DB. يعمل في الغرفة الهادئة
// والصاخبة سواءً لأن المرجع هو الكلام نفسه.
//
// ⚠️ مطبّ تشخيصي: `volumedetect` يطبع على مستوى info — أي `-v error` يكتمه
// فتخرج كل القياسات صفراً **بصمت**. لا تضف -v error هنا.

import { exec } from "child_process";
import { stat, readFile, writeFile } from "fs/promises";

export const TAIL_WIN = 0.1;       // دقّة المسح
// نسبة الفجوة بين مستوى السكوت ومستوى الكلام التي نعدّها حدّاً فاصلاً.
// **لا نستعمل انخفاضاً ثابتاً بالديسيبل**: المدى الديناميكي يختلف جذرياً بين
// التسجيلات — قياس فعلي (98374992): السكوت -18.5dB والكلام -10.3dB أي فجوة
// 8.2dB فقط، فعتبة «−6dB» تقع تحت أهدأ نوافذ التسجيل ⇒ لا تشذّب شيئاً إطلاقاً.
// المعايرة الذاتية تجعلها تعمل على التسجيل الواسع والضيق سواءً.
export const DROP_RATIO = 0.5;
export const TAIL_KEEP = 0.15;     // بادينج يبقى بعد آخر كلام حتى لا تُبتر النهاية
export const HEAD_KEEP = 0.08;     // بادينج قبل أول كلام (أقل — الهجوم أسرع من الذيل)
export const TAIL_MAX = 1.5;       // سقف أمان لكل مقطع

function runCmd(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ stdout, stderr, error });
    });
  });
}

async function measureMeanDb(audioPath, ss, dur) {
  if (dur <= 0.02 || ss < 0) return null;
  const { stdout, stderr } = await runCmd(
    `ffmpeg -ss ${ss.toFixed(3)} -t ${dur.toFixed(3)} -i "${audioPath}" -af volumedetect -f null - 2>&1`
  );
  const m = String((stderr || "") + (stdout || "")).match(/mean_volume:\s*([-0-9.]+)/);
  return m ? parseFloat(m[1]) : null;
}

// يقصّ نهاية كل مقطع في المكان (mutates s.end) ويرجع ملخّصاً.
// يعاير عتبة السكوت من توزيع التسجيل نفسه (مرة واحدة لكل مشروع).
async function calibrate(audioPath, segments) {
  const vals = [];
  for (const s of segments || []) {
    for (let t = s.start; t < s.end - TAIL_WIN; t += 0.25) {
      const v = await measureMeanDb(audioPath, t, TAIL_WIN);
      if (v != null && isFinite(v)) vals.push(v);
    }
  }
  if (vals.length < 8) return null;
  vals.sort((a, b) => a - b);
  const q = (f) => vals[Math.min(vals.length - 1, Math.floor(vals.length * f))];
  const quiet = q(0.10), speech = q(0.90), mid = q(0.50);
  const thr = mid - (speech - quiet) * DROP_RATIO;
  console.log(`[TailTrim] معايرة: سكوت ${quiet.toFixed(1)} · كلام ${speech.toFixed(1)} · عتبة ${thr.toFixed(1)}dB`);
  return thr;
}

// يزامن قرارات keep مع المقاطع بعد التشذيب.
//
// ⚠️ حرج: الكابشن يُبنى من `segments_decision.json` بينما الفيديو يُقصّ من
// `final_segments.json`. تشذيب الأطراف كان يعدّل الثاني فقط، فينزاح الكابشن
// عن الصوت تراكمياً (قياس فعلي على مشروع 98374992: قرارات 39.98ث مقابل مقاطع
// 37.68ث ⇒ **2.30ث انزياح** بنهاية الفيديو). لا علاج لهذا في الحركة أو
// التوقيت — المصدران يجب أن يتطابقا.
export async function syncDecisionsToSegments(projectDir, segments) {
  const path = `${projectDir}/segments_decision.json`;
  let d;
  try { d = JSON.parse(await readFile(path, "utf-8")); } catch { return 0; }
  if (!Array.isArray(d)) return 0;
  const keeps = d.filter((x) => x?.status === "keep");
  // buildFinalSegments يبني المقاطع من قرارات keep بالترتيب ⇒ تقابل 1:1.
  if (keeps.length !== (segments || []).length) {
    console.warn(`[TailTrim] تخطّي المزامنة: keep=${keeps.length} مقاطع=${segments?.length}`);
    return 0;
  }
  let n = 0;
  keeps.forEach((k, i) => {
    const g = segments[i];
    if (!g) return;
    if (Math.abs((k.start ?? 0) - g.start) > 0.001 || Math.abs((k.end ?? 0) - g.end) > 0.001) n++;
    k.start = g.start; k.end = g.end;
    if (g.tailTrimmed) k.tailTrimmed = true;   // تبقى العلامة عبر إعادة البناء
  });
  if (n) {
    await writeFile(path, JSON.stringify(d, null, 2), "utf-8");
    console.log(`[TailTrim] زُومنت ${n} قرار مع المقاطع (الكابشن يتبع الصوت)`);
  }
  return n;
}

export async function trimSegmentTails(audioPath, segments) {
  try { await stat(audioPath); } catch { return { trimmed: 0, saved: 0 }; }
  const thrGlobal = await calibrate(audioPath, segments);
  if (thrGlobal == null) return { trimmed: 0, saved: 0 };
  let trimmed = 0, saved = 0;
  for (const s of segments || []) {
    // ⚠️ **الحماية من التكرار**: التشذيب يترك بادينج TAIL_KEEP هادئاً بطبيعته،
    // فالتشغيلة التالية تراه «سكوتاً» وتقصّه مجدداً — قياس فعلي: 39.98 → 37.68
    // → 35.08ث بثلاث حفظات، أي أن كل حفظ يأكل من الفيديو. العلامة تجعل العملية
    // idempotent: تُشذَّب مرة واحدة فقط لكل حدود مقطع.
    if (s.tailTrimmed) continue;
    const dur = s.end - s.start;
    if (!(dur > 0.8)) continue;                    // مقطع قصير: لا نخاطر
    const thr = thrGlobal;
    let cut = 0;
    while (cut + TAIL_WIN <= Math.min(TAIL_MAX, dur - 0.4)) {
      const w = await measureMeanDb(audioPath, s.end - cut - TAIL_WIN, TAIL_WIN);
      if (w == null || w > thr) break;             // رجعنا لمستوى الكلام ⇒ توقف
      cut += TAIL_WIN;
    }
    const eff = Math.max(0, cut - TAIL_KEEP);      // أبقِ بادينج بعد آخر كلام
    if (eff >= 0.1) { s.end = +(s.end - eff).toFixed(3); trimmed++; saved += eff; }

    // ═══ الرأس ═══ السكتة المسموعة عند أي وصلة = ذيل المقطع + **رأس التالي**.
    // تشذيب الذيل وحده يترك نصف السكتة (قياس على cut.mp4 فعلي: 3.4ث بالوصلات
    // رغم أن الذيول كانت 0.15ث فقط). فنشذّب الطرفين.
    let head = 0;
    const dur2 = s.end - s.start;
    while (head + TAIL_WIN <= Math.min(TAIL_MAX, dur2 - 0.4)) {
      const w = await measureMeanDb(audioPath, s.start + head, TAIL_WIN);
      if (w == null || w > thr) break;
      head += TAIL_WIN;
    }
    // حارس إلزامي: لا يجوز أن يتجاوز الرأس النهاية. بدونه يخرج مقطع
    // start > end فيفشل ffmpeg بـ«-to value smaller than -ss» ويُفقد المقطع.
    const MIN_DUR = 0.4;
    const effH = Math.min(
      Math.max(0, head - HEAD_KEEP),
      Math.max(0, (s.end - s.start) - MIN_DUR)
    );
    if (effH >= 0.1) { s.start = +(s.start + effH).toFixed(3); saved += effH; }
    if (s.end - s.start < MIN_DUR) { s.start = +(s.end - MIN_DUR).toFixed(3); }
    s.tailTrimmed = true;   // لا يُشذَّب هذا المقطع ثانية
  }
  if (trimmed) console.log(`[TailTrim] شُذّب ${trimmed} مقطع، وفّرنا ${saved.toFixed(2)}ث`);
  return { trimmed, saved };
}
