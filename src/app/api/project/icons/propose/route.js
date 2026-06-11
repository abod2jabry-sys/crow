import { NextResponse } from "next/server";
import { writeFile, readFile } from "fs/promises";
import { join } from "path";
import { existsSync } from "fs";
import { claudeChat } from "@/lib/claude";
import { validateIconNames, fallbackFor, BANNED_ICONS } from "@/lib/icons-catalog";

export const dynamic = "force-dynamic";

// AI proposal: pick 3–6 line-md icons that fit specific moments of the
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

    const projectDir = join(process.cwd(), "projects", projectId);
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

    // Snap a free-form time to the nearest caption's startTime so the icon
    // always lands on a real spoken moment (i.e. inside a kept clip). Also
    // skip captions in the hook.
    const eligibleCaps = captions.filter((c) => (c.startTime || 0) >= 6 && (c.startTime || 0) < keptOutputDur);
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

    const prompt = `أنت مونتير محتوى عربي. اختر 3-6 أيقونات تناسب لحظات محددة في الفيديو لتأكيد المعنى البصري.

## القواعد:
- استخدم اسم Iconify كامل (prefix:name)، يُفضّل من مكتبات ملوّنة:
  - fluent-emoji-flat (إيموجي ملوّن) — مثل: fluent-emoji-flat:rocket, fluent-emoji-flat:fire
  - flat-color-icons (أيقونات ملوّنة) — مثل: flat-color-icons:approve, flat-color-icons:idea
  - noto, twemoji — إيموجي ملوّن
  - line-md — خطوط متحركة (للحالات الرسمية)
- الأيقونة تظهر فوق الكابشن، ٢ ثانية تقريباً، عند لحظة الكلمة المفتاحية.
- اختر أيقونة واحدة لكل مفهوم — لا تكرر.

## كابشن الفيديو (الكابشن المتاح فقط — لا تختر وقت غير موجود هنا):
${eligibleCaps.slice(0, 80).map((c, i) => `[${i}] t=${(c.startTime || 0).toFixed(1)}s "${(c.text || "").slice(0, 80)}"`).join("\n")}

## أرجع JSON Array فقط (3-6 عناصر) — استخدم \`captionIdx\` من القائمة أعلاه:
[
  { "iconName": "fluent-emoji-flat:rocket", "captionIdx": 5, "duration": 2.5, "why": "..." }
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
    // ك٨: الأيقونات أسفل الكابشن (الكابشن عند ~77% من الأعلى) وأصغر حجماً.
    const POSITIONS = [
      { x: 50, y: 84 }, { x: 38, y: 84 }, { x: 62, y: 84 },
      { x: 50, y: 88 }, { x: 42, y: 88 }, { x: 58, y: 88 },
    ];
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
        duration: Math.max(1.5, Math.min(4, +p.duration || 2.5)),
        x: POSITIONS[i % POSITIONS.length].x,
        y: POSITIONS[i % POSITIONS.length].y,
        size: 95, // ك٨: أصغر (كان 160 — كبير جداً)
        // Colored sets keep their own palette → store null so the runtime
        // doesn't override.
        color: isColored ? null : PALETTE[i % PALETTE.length],
      };
    });

    // Merge with any existing manual icons (don't wipe).
    let existing = [];
    try {
      existing = JSON.parse(await readFile(join(projectDir, "icons.json"), "utf-8"));
      if (!Array.isArray(existing)) existing = [];
    } catch {}
    const merged = [...existing, ...icons];
    await writeFile(join(projectDir, "icons.json"), JSON.stringify(merged, null, 2));

    return NextResponse.json({ success: true, icons });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
