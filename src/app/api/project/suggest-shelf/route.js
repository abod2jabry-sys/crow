// اقتراح لقطات تلقائي — يشتغل أول ما يُفتح المحرّر.
//
// الفكرة: المستخدم يفتح مشروعه ويلقى **معرضاً جاهزاً** فيه ٢٠ لقطة مناسبة
// لموضوع فيديوه، يسحب منها اللي يعجبه. ما تُوضع على التايم لاين — تبقى
// اقتراحات في المعرض (shelf) والقرار له.
//
// المسار (نفس منطق البايبلاين المجرَّب في ai-helpers → fetchPexelsBroll):
//   ١) النص كاملاً بطوابع زمنية → Claude يختار ٢٠ **نقطة مهمة** بالمعنى
//      (منتج، رقم، فائدة، مشكلة…) موزّعة على الفيديو كامل + عبارة بحث لكل نقطة.
//   ٢) Pexels يرجّع ٥ مرشحين لكل نقطة (استعلام **نظيف** بلا كلمات نفي).
//   ٣) فحص بصري يختار الأنسب منهم أو **يرفض الكل** — فلا تنزل لقطة
//      ما لها دخل بالموضوع.
//
// ⚠️ شرط المستخدم: التغطية للفيديو **كامل** لا أوله فقط (نفس جذر خطأ
// «أول كابشن فقط» المذكور في ARCHITECTURE §4).
//
// يُنفَّذ **مرة واحدة لكل مشروع** ويُختم بـ meta.shelfSuggestedAt، فما يعيد
// استهلاك Claude/Pexels كل فتح. force=true يعيد التوليد يدوياً.

import { PROJECTS_ROOT } from "@/lib/storage";
import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { readFile, writeFile, rename } from "fs/promises";
import { join } from "path";
import { claudeChat, claudeVision, lightModel } from "@/lib/claude";
import { withProjectLock } from "@/lib/project-lock";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TARGET = 20;        // عدد اللقطات المقترحة
const CANDIDATES = 5;     // مرشحون لكل نقطة يفحصهم النظر. بعد تصغير الصور صار
                          // المرشّح الواحد ~٩٥ توكن، فالخمسة أرخص من ٣ قبل
                          // التصغير — ويرفعون نسبة النجاح من ٩/٢٠ إلى ~١٧/٢٠.
const MAX_SHELF = 60;     // نفس سقف shelf/route.js
const VISION_FLOOR = 0.5; // أدنى تطابق بصري مقبول (البايبلاين يستخدم 0.55)

// ───── قراءة نص الفيديو بتوقيتاته ─────
// نجمع **كل** كلمات الكابشن (لا أول بلوك فقط) حتى تكون التغطية للطول كامل.
async function readWords(projectDir) {
  try {
    const caps = JSON.parse(await readFile(join(projectDir, "captions.json"), "utf-8"));
    const words = [];
    for (const c of caps || []) {
      for (const w of c.words || []) {
        const text = w.text ?? w.word ?? w.content ?? "";
        // شكل captions.json الفعلي: { text, globalStart, globalEnd } بوقت
        // **الإخراج**. المفاتيح الأخرى احتياط لأشكال أقدم.
        const start = w.globalStart ?? w.start ?? w.startTime ?? w.start_time;
        if (text && Number.isFinite(start)) words.push({ text: String(text), start: Number(start) });
      }
    }
    if (words.length) return words.sort((a, b) => a.start - b.start);
  } catch {}
  // احتياطي: المقاطع النهائية (بلا توقيت كلمة-كلمة، يكفي للتقسيم).
  try {
    const seg = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
    return (seg.segments || [])
      .filter((s) => s.text)
      .map((s) => ({ text: String(s.text), start: Number(s.outputStart ?? s.start ?? 0) }));
  } catch {}
  return [];
}

// نص الفيديو كاملاً بطوابع زمنية كل ~٥ ثوانٍ — يُعطى لـClaude ليقرأ **المعنى**
// ويختار النقاط المهمة بنفسه.
//
// ⚠️ كان التقسيم سابقاً نوافذ زمنية متساوية آلية، فتطلع «لحظة» مقطوعة من نص
// جملة (مثل «انتهى Claude. بنات skill b–») ويُبنى عليها بحث بلا معنى. الفكرة
// تسكن في **الجملة**، لا في شريحة زمنية.
function transcriptWithMarks(words, everySec = 5) {
  const out = [];
  let nextMark = words[0]?.start ?? 0;
  for (const w of words) {
    if (w.start >= nextMark) {
      out.push(`[${w.start.toFixed(0)}s]`);
      nextMark = w.start + everySec;
    }
    out.push(w.text);
  }
  return out.join(" ");
}

// Claude يقرأ النص كاملاً ويختار TARGET **نقطة مهمة** موزّعة على الفيديو،
// ولكل نقطة عبارة بحث بصرية ملموسة.
async function proposeMoments(transcript, durationSec, videoContext, count = TARGET) {
  const prompt =
`أنت مونتير محترف. هذا نص فيديو عربي متحدّث مدته ${Math.round(durationSec)} ثانية${videoContext ? ` عن: ${videoContext}` : ""}.
الأرقام بين [ ] هي الثانية التي قيل عندها الكلام.

النص:
${transcript}

المطلوب: اختر **${count} نقطة مهمة** من الكلام، ولكل نقطة لقطة بي رول تشرحها بصرياً.

قواعد الاختيار:
- اختر النقاط ذات المعنى: كل فكرة/منتج/رقم/فائدة/مشكلة يذكرها المتحدث.
  مثال: ذكر المبيعات → لقطة مبيعات · ذكر تطبيقاً → لقطة واجهة تطبيق ·
  ذكر النشاط أو الجهد → لقطة تمرين/مجهود · ذكر السعر → لقطة سعر.
- **وزّعها على الفيديو كامل** من أوله لآخره — ممنوع تتكدّس في البداية.
- كل نقطة عند ثانية مختلفة (بينها ٣ ثوانٍ على الأقل).

قواعد عبارة البحث "q":
- إنجليزية، ٢-٣ كلمات، **شيء يُصوَّر فعلاً** ويوجد في مكتبات الستوك.
  ✅ "sales chart rising" · "mobile app screen" · "man lifting weights"
  ❌ "success" · "innovation" · "productivity" (مجرّدات ما لها صورة)
- ممنوع أي كلمة بعلامة ناقص (-woman) — الاستبعاد يتكفّل به الفحص البصري.
- ممنوع تكرار نفس العبارة أو مرادفها لنقطتين.

أرجع JSON فقط بلا شرح:
[{"at":12,"q":"sales chart rising","label":"مبيعات صاعدة","why":"يتكلم عن زيادة المبيعات"}]`;

  const text = await claudeChat(prompt, { max_tokens: 2200, temperature: 0.4 });
  const m = (text || "").match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

// مصغّرة **مصغّرة فعلاً** للفحص البصري.
// تكلفة الصورة عند الموديل ≈ (عرض×طول)/750 توكن. مصغّرة Pexels الافتراضية
// 630×1200 = ~1008 توكن للصورة الواحدة؛ ×٤ مرشحين ×٢٠ نقطة = ٨٠ ألف توكن
// للمشروع الواحد. Pexels يقبل w/h في الرابط، و200×356 تكفي تماماً للحكم
// «هل هذي اللقطة تعبّر عن الموضوع؟» وتكلّف **٩٥ توكن** — أرخص بعشرة أضعاف.
function visionThumb(url) {
  if (!url) return url;
  try {
    const u = new URL(url);
    u.searchParams.set("w", "200");
    u.searchParams.set("h", "356");
    u.searchParams.set("fit", "crop");
    u.searchParams.set("auto", "compress");
    return u.toString();
  } catch { return url; }
}

// فحص بصري **مجمّع**: كل مرشحي النقطة في استدعاء واحد، والموديل يختار الأنسب.
// نفس قواعد البايبلاين (استبعاد النساء + عتبة تطابق) لكن باستدعاء واحد بدل
// واحد لكل مرشّح — ٢٠ استدعاء بدل ٣٠٠ لكل مشروع.
async function pickBestByVision(candidates, label, why, topic) {
  if (!process.env.ANTHROPIC_API_KEY) return 0;      // بلا مفتاح: خذ الأول
  if (candidates.length <= 1) return 0;
  const prompt =
`Pick the ONE thumbnail that best illustrates this moment of an Arabic explainer video.
Video topic: "${topic || "general"}"
The speaker is talking about: "${why || label}"
Wanted visual: "${label}"

Images are numbered 1..${candidates.length} in order.

Return JSON ONLY: {"best": <number>, "score": 0-1}
Rules:
- "best" = the image that LITERALLY shows the wanted visual.
- Any visible female face/body → that image is disqualified, never pick it.
- "score" = how well the picked image matches (0-1). Be strict: 0.8+ only if literal.
- If none matches at all, return {"best": 0, "score": 0}.`;
  try {
    const text = await claudeVision({
      prompt,
      imageUrls: candidates.map((c) => visionThumb(c.thumbnail)).filter(Boolean),
      max_tokens: 100,
      temperature: 0,
      model: lightModel(),
    });
    const m = (text || "").match(/\{[\s\S]*\}/);
    if (!m) return 0;
    const j = JSON.parse(m[0]);
    const best = Number(j.best);
    const score = Number(j.score);
    if (!Number.isFinite(best) || best < 1 || best > candidates.length) return -1;
    if (Number.isFinite(score) && score < VISION_FLOOR) return -1;   // ما فيه تطابق مقبول
    return best - 1;
  } catch { return 0; }
}

function pickFile(v) {
  const files = (v.video_files || []).filter((f) => f.link);
  const portrait = files.filter((f) => f.height >= f.width);
  const pool = portrait.length ? portrait : files;
  return pool.sort((a, b) => (b.width || 0) - (a.width || 0))[0];
}

// ⚠️ ممنوع إلحاق كلمات نفي (‎-woman‎) بالاستعلام. Pexels **لا يدعم النفي**
// فيعاملها ككلمات بحث عادية — فتصير تجيب لقطات نساء وأطفال بدل ما تستبعدهم.
// هذي علّة موثّقة أُصلحت في البايبلاين (ai-helpers §بند ٣) ووقعت فيها هنا:
// كانت سبباً مباشراً في «لقطات ما لها دخل بالموضوع». الاستبعاد مسؤولية
// الفحص البصري وحده.
function cleanQuery(q) {
  return String(q || "")
    .split(/\s+/)
    .filter((w) => w && !w.startsWith("-"))
    .join(" ")
    .trim();
}

// يرجع عدة مرشحين (لا واحداً) حتى يختار الفحص البصري بينهم.
async function pexelsCandidates(query, usedIds, perPage = 5) {
  const key = process.env.PEXELS_API_KEY;
  const q = cleanQuery(query);
  if (!key || !q) return [];
  try {
    const r = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(q)}&per_page=${perPage + 4}&orientation=portrait`,
      { headers: { Authorization: key } }
    );
    if (!r.ok) return [];
    const d = await r.json();
    const out = [];
    for (const v of d.videos || []) {
      if (usedIds.has(v.id)) continue;   // ما نكرر نفس اللقطة لنقطتين
      const f = pickFile(v);
      if (!f?.link || !v.image) continue;
      out.push({
        videoId: v.id,
        url: f.link,
        thumbnail: v.image,
        duration: v.duration || 3,
        source: "pexels-video",
        kind: "video",
        attribution: `Pexels — ${v.user?.name || "anon"}`,
        width: f.width, height: f.height,
      });
      if (out.length >= perPage) break;
    }
    return out;
  } catch { return []; }
}

export async function POST(request) {
  try {
    const { projectId, force = false } = await request.json();
    if (!projectId) return NextResponse.json({ error: "projectId مطلوب" }, { status: 400 });

    const projectDir = join(PROJECTS_ROOT, String(projectId));
    const metaPath = join(projectDir, "meta.json");
    let meta = {};
    try { meta = JSON.parse(await readFile(metaPath, "utf-8")); } catch {
      return NextResponse.json({ error: "المشروع غير موجود" }, { status: 404 });
    }

    // مرة واحدة لكل مشروع — الفتح المتكرر ما يعيد استهلاك Claude/Pexels.
    if (meta.shelfSuggestedAt && !force) {
      return NextResponse.json({ ok: true, skipped: "already", added: 0 });
    }
    if (!process.env.PEXELS_API_KEY) {
      return NextResponse.json({ ok: true, skipped: "no-pexels-key", added: 0 });
    }

    const words = await readWords(projectDir);
    if (words.length < 20) {
      // فيديو بلا تفريغ صالح — نختم العلم حتى ما نحاول كل فتح.
      await stampMeta(projectId, metaPath, { shelfSuggestedAt: Date.now(), shelfSuggestedCount: 0 });
      return NextResponse.json({ ok: true, skipped: "no-transcript", added: 0 });
    }
    const durationSec = words[words.length - 1].start;
    const transcript = transcriptWithMarks(words);

    // Claude يقرأ النص كاملاً ويختار النقاط المهمة بنفسه (بدل تقطيع زمني آلي).
    const moments = await proposeMoments(transcript, durationSec, meta.videoContext || "", TARGET);
    if (!moments.length) {
      return NextResponse.json({ ok: false, error: "تعذّر اقتراح اللقطات الآن" }, { status: 200 });
    }

    // لكل نقطة: مرشحون من Pexels → فحص بصري يختار الأنسب (أو يرفض الكل).
    // **كل النقاط بالتوازي دفعة واحدة**: كانت دفعات متتابعة من ٥ فتصير المدة
    // مجموع أربع جولات (~٣٥ث)؛ بالتوازي الكامل المدة = أبطأ نقطة وحدها.
    // ٢٠ طلباً متوازياً في حدود Pexels/Anthropic بلا مشاكل.
    const usedIds = new Set();
    const seenQ = new Set();
    const topic = meta.videoContext || "";
    const results = await Promise.all(moments.slice(0, TARGET).map(async (mo) => {
      const q = cleanQuery(mo.q);
      if (!q || seenQ.has(q.toLowerCase())) return null;
      seenQ.add(q.toLowerCase());
      const cands = await pexelsCandidates(q, usedIds, CANDIDATES);
      if (!cands.length) return null;
      const bestIdx = await pickBestByVision(cands, mo.label || q, mo.why || "", topic);
      if (bestIdx < 0) return null;            // ولا واحدة تعبّر → لا نضيف عشوائية
      const item = cands[bestIdx] || cands[0];
      usedIds.add(item.videoId);
      const atSec = Math.max(0, Math.min(durationSec, Number(mo.at) || 0));
      return {
        ...item,
        id: `ai-${projectId}-${Math.round(atSec * 100)}`,
        title: mo.label || q,
        aiSuggested: true,
        momentSec: +atSec.toFixed(2),   // اللحظة اللي اقتُرحت لها — تُعرض بالواجهة
        momentText: (mo.why || "").slice(0, 90),
        addedAt: Date.now(),
      };
    }));
    // إزالة تكرار نادر: التوازي يسمح لنقطتين تختاران نفس اللقطة قبل تسجيلها.
    const seenVid = new Set();
    const picked = [];
    for (const it of results) {
      if (!it || seenVid.has(it.videoId)) continue;
      seenVid.add(it.videoId);
      picked.push(it);
    }
    picked.sort((a, b) => a.momentSec - b.momentSec);   // بترتيب الفيديو

    // دمج مع المعرض الحالي بلا تكرار روابط، تحت قفل المشروع.
    const added = await withProjectLock(String(projectId), async () => {
      const shelfPath = join(projectDir, "shelf.json");
      let shelf = [];
      try { shelf = JSON.parse(await readFile(shelfPath, "utf-8")) || []; } catch {}
      const have = new Set(shelf.map((s) => s.url));
      const fresh = picked.filter((p) => !have.has(p.url));
      const next = [...fresh, ...shelf].slice(0, MAX_SHELF);
      const tmp = shelfPath + ".tmp";
      await writeFile(tmp, JSON.stringify(next, null, 2));
      await rename(tmp, shelfPath);
      return fresh.length;
    });

    await stampMeta(projectId, metaPath, { shelfSuggestedAt: Date.now(), shelfSuggestedCount: added });
    console.log(`[suggest-shelf] ${projectId}: ${added}/${moments.length} لقطة اجتازت الفحص البصري`);
    return NextResponse.json({ ok: true, added, moments: moments.length });
  } catch (err) {
    return serverError("project/suggest-shelf", err);
  }
}

// كتابة العلم في meta تحت القفل (meta.json يكتبه غيرنا أيضاً).
async function stampMeta(projectId, metaPath, patch) {
  await withProjectLock(String(projectId), async () => {
    let m = {};
    try { m = JSON.parse(await readFile(metaPath, "utf-8")); } catch {}
    Object.assign(m, patch);
    const tmp = metaPath + ".tmp";
    await writeFile(tmp, JSON.stringify(m, null, 2));
    await rename(tmp, metaPath);
  });
}
