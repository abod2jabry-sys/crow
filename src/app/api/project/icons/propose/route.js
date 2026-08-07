// مدة ظهور الأيقونة — ثانية ونصف (طلب المستخدم).
const ICON_DURATION_SEC = 1.5;
// عدد الأيقونات المقترحة — كان القالب يطلب ٣-٦ فيرجع ٣ دائماً (الحدّ الأدنى).
const ICON_MIN = 4, ICON_MAX = 6;
import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { chargeOrDeny, refundQuiet } from "@/lib/charge-server";
import { writeFile, readFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { claudeChat } from "@/lib/claude";
import { validateIconNames, fallbackFor, BANNED_ICONS } from "@/lib/icons-catalog";
import { computeOverlayPlan } from "@/lib/overlay-timing";

export const dynamic = "force-dynamic";

// AI proposal: pick 4-6 icons that fit specific moments of the
// transcript. Each proposal includes name + time + duration + size and a
// short rationale. We bias toward animated line-md names; the Iconify
// runtime will fall back gracefully if a name doesn't exist.

const POPULAR_LINE_MD = [
  "line-md:heart", "line-md:star", "line-md:check-all", "line-md:alert-circle",
  "line-md:bell", "line-md:lightbulb", "line-md:rocket", "line-md:speed",
  "line-md:chart", "line-md:download-loop", "line-md:upload-loop",
  "line-md:clock", "line-md:play-filled", "line-md:phone-call",
  "line-md:cog-loop", "line-md:fire", "line-md:thumbs-up",
  "line-md:account", "line-md:home-md", "line-md:check-circle",
  "line-md:question-circle", "line-md:close-circle", "line-md:plus-circle",
  "line-md:image", "line-md:document-list", "line-md:cloud-down-loop",
  "line-md:edit", "line-md:search", "line-md:menu", "line-md:moon",
  "line-md:sunny", "line-md:lock", "line-md:unlock", "line-md:eye",
];

export async function POST(request) {
  try {
    const { projectId } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });
    // خصم الكردت على السيرفر — حيث تُصرف التكلفة فعلاً (الاستدعاء
    // الداخلي والأدمن معفيان). بدونه يكفي استدعاء المسار مباشرة للتنفيذ مجاناً.
    const denied = chargeOrDeny(request, "icons", String(projectId));
    if (denied) return denied;

    const projectDir = join(PROJECTS_ROOT, projectId);
    if (!existsSync(projectDir)) return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });

    // Read captions for moment-level context. Skip the hook (first ~6s) per
    // the same rule the motion proposer uses.
    let captions = [];
    try {
      captions = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8"));
    } catch {}
    if (!Array.isArray(captions) || captions.length === 0) {
      return NextResponse.json({ error: "لا توجد كابشن للمشروع" }, { status: 400 });
    }
    // Build the list of OUTPUT-time windows where kept clips exist. Captions
    // are output-time, so checking against the cumulative duration of all
    // kept segments tells us what's safe to place icons on. We also exclude
    // the first 6s (hook).
    let finalSegs = [];
    try {
      const fs = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
      finalSegs = fs?.segments || [];
    } catch {}
    const keptOutputDur = finalSegs.reduce((s, seg) => s + Math.max(0, (seg.end || 0) - (seg.start || 0)), 0);

    // الأيقونات لازم تظهر على **الفيديو الأصلي فقط** — مو فوق الموشن/اللقطات
    // (طلب المستخدم). نحسب نطاقات الموشن/البرول/السبلت بوقت الإخراج عبر نفس
    // مصدر التوقيت الموحّد (computeOverlayPlan)، ونستبعد أي لحظة تتقاطع معها.
    let occupied = [];
    try {
      const motionCodes = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8"));
      let fps = 30;
      try { fps = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8")).fps || 30; } catch {}
      const plan = computeOverlayPlan({ motionCodes, segments: finalSegs, fps });
      occupied = [...(plan.motions || []), ...(plan.brolls || [])]
        .map((o) => ({ start: o.startSec, end: o.endSec }))
        .filter((o) => Number.isFinite(o.start) && Number.isFinite(o.end) && o.end > o.start);
    } catch {}
    // نفس ثابت المدة المطبَّق فعلاً — لو اختلفا نحجز نافذة بطول خاطئ فتقع
    // الأيقونة على موشن/بيرول رغم الفحص.
    const ICON_DUR = ICON_DURATION_SEC;
    const onOriginal = (t) => !occupied.some((o) => t < o.end && (t + ICON_DUR) > o.start);

    // Snap a free-form time to the nearest caption's startTime so the icon
    // always lands on a real spoken moment (i.e. inside a kept clip). Also
    // skip captions in the hook AND any moment covered by motion/broll/split.
    let eligibleCaps = captions.filter((c) => (c.startTime || 0) >= 6 && (c.startTime || 0) < keptOutputDur && onOriginal(c.startTime || 0));
    // أولوية المستخدم: الأيقونات على الأصلي فقط. لو التغطية كثيفة وبقيت لحظات
    // صافية قليلة → نقترح أيقونات أقل (أفضل من فرضها فوق الموشن/البرول). نرجع
    // لكل اللحظات فقط إذا ما فيه ولا لحظة صافية إطلاقاً (نتجنّب رد فارغ).
    if (eligibleCaps.length === 0) {
      eligibleCaps = captions.filter((c) => (c.startTime || 0) >= 6 && (c.startTime || 0) < keptOutputDur);
    }
    if (eligibleCaps.length === 0) {
      return NextResponse.json({ error: "لا توجد كابشن خارج الهوك" }, { status: 400 });
    }
    const snapToCaption = (t) => {
      let best = eligibleCaps[0], bestDist = Infinity;
      for (const c of eligibleCaps) {
        const d = Math.abs((c.startTime || 0) - t);
        if (d < bestDist) { bestDist = d; best = c; }
      }
      return best;
    };

    const prompt = `أنت مونتير محتوى عربي. اختر **من ٤ إلى ٦** أيقونات (لا أقل من ٤ أبداً) تناسب لحظات محددة في الفيديو لتأكيد المعنى البصري.

## القواعد:
- استخدم اسم Iconify كامل (prefix:name)، يُفضّل من مكتبات ملوّنة:
  - fluent-emoji-flat (إيموجي ملوّن) — مثل: fluent-emoji-flat:rocket, fluent-emoji-flat:fire
  - flat-color-icons (أيقونات ملوّنة) — مثل: flat-color-icons:approve, flat-color-icons:idea
  - noto, twemoji — إيموجي ملوّن
  - line-md — خطوط متحركة (للحالات الرسمية)
- الأيقونة تظهر فوق الكابشن **ثانية ونصف**، عند لحظة الكلمة المفتاحية.
- اختر أيقونة واحدة لكل مفهوم — لا تكرر.

## كابشن الفيديو (الكابشن المتاح فقط — لا تختر وقت غير موجود هنا):
${eligibleCaps.slice(0, 80).map((c, i) => `[${i}] t=${(c.startTime || 0).toFixed(1)}s "${(c.text || "").slice(0, 80)}"`).join("\n")}

## أرجع JSON Array فقط — **٤ عناصر على الأقل و٦ كحد أقصى** — استخدم \`captionIdx\` من القائمة أعلاه:
[
  { "iconName": "fluent-emoji-flat:rocket", "captionIdx": 5, "why": "..." }
]`;

    let parsed = [];
    try {
      const txt = await claudeChat(prompt, { temperature: 0.3, max_tokens: 700 });
      const m = (txt || "").match(/\[[\s\S]*\]/);
      if (m) parsed = JSON.parse(m[0]);
    } catch (e) {
      return NextResponse.json({ error: `AI failed: ${e.message}` }, { status: 500 });
    }

    const valid = (Array.isArray(parsed) ? parsed : []).filter(
      (p) => typeof p?.iconName === "string"
    );
    if (valid.length === 0) {
      return NextResponse.json({ error: "لم يقترح الذكاء شيئاً" }, { status: 500 });
    }
    // حارس العدد: القالب وحده لا يضمنه — الموديل كان يرجع الحدّ الأدنى دائماً.
    // نقصّ ما زاد عن ٦، ونعيد الطلب مرّة واحدة لو رجع أقل من ٤ (فقط إن كان
    // فيه كابشن كافٍ يستحق أيقونات إضافية — وإلا نقبل ما رجع بلا إلحاح).
    if (valid.length > ICON_MAX) valid.length = ICON_MAX;
    if (valid.length < ICON_MIN && eligibleCaps.length >= ICON_MIN * 2) {
      try {
        const more = await claudeChat(
          `${prompt}\n\n⚠️ أرجعتَ ${valid.length} فقط. المطلوب **${ICON_MIN} على الأقل**. أعد القائمة كاملة.`,
          { temperature: 0.5, max_tokens: 700 },
        );
        const m2 = more?.match(/\[[\s\S]*\]/);
        const retry = m2 ? JSON.parse(m2[0]) : null;
        const retryValid = (Array.isArray(retry) ? retry : []).filter((p) => typeof p?.iconName === "string");
        if (retryValid.length > valid.length) {
          valid.length = 0;
          valid.push(...retryValid.slice(0, ICON_MAX));
        }
      } catch { /* المحاولة الثانية أفضل-جهد — نكمل بما رجع أولاً */ }
    }

    // م١٨: تحقق من وجود كل أيقونة على Iconify (200/404). أي اسم مكسور (أو
    // ممنوع) يُستبدل بأقرب احتياطي صالح حسب نوعه، حتى لا يظهر موشن بأيقونة
    // فاضية. التحقق بالتوازي مع timeout قصير لكل اسم.
    try {
      const existence = await validateIconNames(valid.map((p) => p.iconName));
      for (const p of valid) {
        const ok = existence.get(p.iconName);
        if (ok === false || BANNED_ICONS.has(p.iconName)) {
          p.iconName = fallbackFor(p.iconName);
        }
      }
    } catch { /* فشل التحقق → نكمل بالأسماء كما هي */ }

    // Compose final icon objects with sensible defaults + spread positions
    // so two icons in a row don't pile on top of each other. Resolve the
    // time strictly from captionIdx (preferred) or snap free `time` to a
    // valid caption to guarantee the icon lives inside a kept clip.
    // الأيقونات **مركزية تماماً تحت الكابشن** (طلب المستخدم: بالنص تحت النص
    // بزبط، مو يسار). x=50 دائماً، y=85 أسفل الكابشن (الكابشن عند ~79% من
    // الأعلى). لا تدوير أفقي عشان ما تطلع يسار/يمين.
    const POSITIONS = [{ x: 50, y: 85 }];
    const PALETTE = ["#ffffff", "#fde68a", "#a7f3d0", "#fca5a5", "#a5b4fc", "#fbcfe8"];
    const COLORED_SETS = ["fluent-emoji-flat","flat-color-icons","fluent-emoji","noto","twemoji","logos","streamline-emojis","emojione"];
    const icons = valid.slice(0, 6).map((p, i) => {
      let cap = null;
      if (Number.isFinite(+p.captionIdx) && eligibleCaps[+p.captionIdx]) {
        cap = eligibleCaps[+p.captionIdx];
      } else if (Number.isFinite(+p.time)) {
        cap = snapToCaption(+p.time);
      } else {
        cap = eligibleCaps[i % eligibleCaps.length];
      }
      const prefix = (p.iconName || "").split(":")[0];
      const isColored = COLORED_SETS.includes(prefix);
      return {
        id: `ic_ai_${Date.now()}_${i}`,
        iconName: p.iconName,
        time: cap?.startTime || 6,
        // مدة ثابتة بطلب المستخدم — لا تُترك لتقدير الموديل (كان يتراوح ١.٥–٤).
        duration: ICON_DURATION_SEC,
        x: POSITIONS[i % POSITIONS.length].x,
        y: POSITIONS[i % POSITIONS.length].y,
        size: 165, // أكبر (طلب المستخدم مرتين: كبّرها — كان 95 ثم 130)
        // Colored sets keep their own palette → store null so the runtime
        // doesn't override.
        color: isColored ? null : PALETTE[i % PALETTE.length],
      };
    });

    // التوزيع على طول الفيديو (طلب المستخدم): رتّب زمنياً واحذف أي أيقونة قريبة
    // جداً من سابقتها (فجوة أدنى تتناسب مع طول الفيديو) عشان ما تتكدّس بمكان واحد.
    icons.sort((a, b) => a.time - b.time);
    const MIN_GAP = Math.max(8, keptOutputDur / 8); // ~٨ أيقونات كحد أقصى موزّعة
    const spread = [];
    for (const ic of icons) {
      if (!spread.length || ic.time - spread[spread.length - 1].time >= MIN_GAP) spread.push(ic);
    }
    const finalIcons = spread.length ? spread : icons;

    // Merge with any existing manual icons (don't wipe).
    let existing = [];
    try {
      existing = JSON.parse(await readFile(join(projectDir, "icons.json"), "utf-8"));
      if (!Array.isArray(existing)) existing = [];
    } catch {}
    const merged = [...existing, ...finalIcons];
    await writeFile(join(projectDir, "icons.json"), JSON.stringify(merged, null, 2));

    return NextResponse.json({ success: true, icons: finalIcons });
  } catch (err) {
    // العملية فشلت قبل ما تسلّم شيئاً — نرجّع الكردت (ما نحاسب على فشل عندنا).
    refundQuiet(request, "icons", typeof projectId !== "undefined" ? String(projectId) : null);
    return serverError("project/icons/propose", err);
  }
}
