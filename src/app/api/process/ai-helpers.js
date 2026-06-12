import { join } from "path";
import { writeFile, readFile } from "fs/promises";
import { createWriteStream } from "fs";
import { pipeline } from "stream/promises";
import { claudeChat, claudeVision } from "@/lib/claude";
import { withProjectLock, writeJsonAtomic } from "@/lib/project-lock";

// Thin back-compat wrapper. Migrated from OpenRouter → direct Anthropic in the
// claude.js helper. Existing callers still pass `apiKey` but we ignore it and
// read ANTHROPIC_API_KEY from env instead.
async function callClaude(_apiKey, prompt, jsonMode = false, opts = {}) {
  const content = await claudeChat(prompt, {
    max_tokens: opts.max_tokens ?? 8000,
    temperature: typeof opts.temperature === "number" ? opts.temperature : 0.3,
  });
  if (jsonMode) {
    const parsed = extractJSON(content);
    if (parsed !== null) return parsed;
    console.error("Failed to parse JSON from Claude:", content.substring(0, 300));
    return [];
  }
  return content;
}

// Robust JSON extractor that tolerates "thinking" prose before/after the JSON.
// The old regex `/\[[\s\S]*\]/` was greedy and would latch onto the first "["
// (e.g. `[5]` inside a reasoning note) all the way to the last "]" — producing
// garbage. Strategy now:
//   1. Prefer a ```json fenced block when the model emits one.
//   2. Walk the string looking for a balanced [...] or {...} block and parse it;
//      return the first one that parses successfully.
//   3. Fall back to trying the whole string as a last resort.
function extractJSON(text) {
  if (!text) return null;

  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) {
    try { return JSON.parse(fence[1].trim()); } catch {}
  }

  // Scan for balanced brackets — skips `[5]` type refs because those don't parse.
  const tryBlock = (open, close) => {
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== open) continue;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let j = i; j < text.length; j++) {
        const c = text[j];
        if (esc) { esc = false; continue; }
        if (inStr) {
          if (c === "\\") esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') inStr = true;
        else if (c === open) depth++;
        else if (c === close) {
          depth--;
          if (depth === 0) {
            try { return JSON.parse(text.slice(i, j + 1)); }
            catch { break; }
          }
        }
      }
    }
    return null;
  };

  const arr = tryBlock("[", "]");
  if (arr !== null) return arr;
  const obj = tryBlock("{", "}");
  if (obj !== null) return obj;

  try { return JSON.parse(text); } catch {}
  return null;
}

// === Headline Suggestion (المرحلة 11) ===
export async function suggestHeadline(projectId, segments) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const projectDir = join(process.cwd(), "projects", projectId);

  if (!apiKey) return ["العنوان الأول", "العنوان الثاني", "العنوان الثالث"];

  // Get first 15 seconds of text
  let introText = "";
  for (const seg of segments) {
    if (seg.outputStart > 15) break;
    introText += seg.text + " ";
  }

  const prompt = `أنت كاتب محتوى محترف لقنوات سوشل ميديا عربية (تيك توك / ريلز / يوتيوب شورتس). مهمتك: اكتب 3 هيدلاينات هوك قوية للفيديو، كل واحد يظهر في أول 6 ثواني ويوقف السكرول.

## السياق
نص أول 15 ثانية من الفيديو:
"${introText.trim()}"

## القواعد الإلزامية
1. **العامية الخليجية فقط** — ممنوع الفصحى. استخدم كلمات مثل: "وش / ليش / كذا / تبي / ودي / صار / يصير / محد / فيه / ما فيه / تكفى / لا تخلي / خلاص / صدق". لا تكتب: "إن / لكن / حيث / إذ / كما / بناءً".
2. **الطول:** 3-6 كلمات للسطر الواحد. لو 5-8 كلمات → AI نفسه يحط \\n في النص ليصير سطرين متوازنين.
3. **التركيب — اختر زاوية مختلفة لكل هيدلاين:**
   - **فضول/سر:** "اللي محد قالك عنه عن X"، "السر اللي بيغيّر طريقة Y"
   - **عكس المتوقع:** "X مو زي ما تظن"، "ليه ${"" /* let AI fill */}كل اللي يسوون كذا غلط"
   - **رقم/إحصائية صادمة:** "90% من الناس يسوّون هالغلطة"، "خلال 7 ثواني بس"
   - **سؤال يولّع فضول:** "وش لو قلت لك X؟"، "ليش ${"" /* */}يمكن أرخص من Y؟"
   - **وعد محدد:** "اعمل X في 30 ثانية"، "من صفر لـ Y في أسبوع"
4. **ممنوع:**
   - الكلمات الفضفاضة: "تعرّف على"، "إليكم"، "في هذا الفيديو"، "دعونا نتحدث عن"
   - الأسئلة العامة بدون تخصيص: "هل تعلم؟"، "هل تريد؟"
   - "أفضل/أهم/أسرار" بدون تحديد عددي أو محسوس
   - تكرار نفس البنية في الثلاثة
5. **استخراج كلمة مفتاحية ملموسة من النص نفسه** — لو الفيديو عن "المونتاج بالشات"، الهيدلاين لازم يستخدم كلمة "مونتاج" أو "تحرير" بشكل واضح.
6. **ضمّن \\n عند الحاجة لتقسيم السطر** — مثلاً: "وداعاً لمصاريف\\nالمونتاج" (سطرين متوازنين).

## نموذج جيد (لفيديو عن أداة مونتاج AI)
\`\`\`json
["المونتاج صار\\nبشات واحد", "ودّع ساعات\\nالقص والترتيب", "AI يصنع لك\\nفيديو في دقيقة"]
\`\`\`

## نموذج رديء (لا تكتب هذا)
\`\`\`json
["تعرّف على أداة المونتاج", "أفضل طريقة لتحرير الفيديو", "كيفية صنع فيديو احترافي"]
\`\`\`
(فصحى + كلمات فضفاضة + بدون هوك)

أرجع JSON Array فقط — 3 هيدلاينات بالعامية الخليجية الجذابة، كل واحد بزاوية مختلفة:`;

  const headlines = await callClaude(apiKey, prompt, true);
  const result = Array.isArray(headlines) ? headlines : [headlines];
  await writeJsonAtomic(join(projectDir, "headlines.json"), result);
  return result;
}

// === Global video context (pass 0) ===
// User feedback: B-roll keywords were produced sentence-by-sentence with no regard
// for the overall topic. A fiber/digestive-health video was getting "cooking" and
// "trees" clips because the AI only saw one sentence at a time. We now extract a
// compact topic summary up front and feed it into every later prompt + every
// Pexels search, so results stay on-theme across the whole video.
export async function analyzeVideoContext(projectId, segments) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey || !segments || segments.length === 0) return null;

  const fullText = segments.map(s => s.text).filter(Boolean).join(" ");
  const prompt = `Analyze this Arabic video transcript and return a compact JSON summary of its VISUAL CONTEXT. No translations, no explanations — JSON only.

Transcript:
"${fullText}"

Return this schema exactly:
{
  "topic": "2-4 English words describing what the video is about (the domain, not just surface keywords)",
  "domain": "one of: health | nutrition | food | fitness | business | finance | tech | education | lifestyle | spirituality | marketing | other",
  "subtopics": ["3-5 short English phrases — specific sub-themes that would guide stock-footage search"],
  "visualStyle": "1 sentence describing the visual language that fits (e.g. 'clean kitchen close-ups of whole foods + medical anatomy illustrations')",
  "brollBias": "4-8 English words to ALWAYS bias any Pexels search toward this video's theme (e.g. 'fiber vegetables gut anatomy')"
}

Example for a video about dietary fiber:
{"topic":"dietary fiber digestive health","domain":"nutrition","subtopics":["fiber rich foods","gut microbiome","constipation relief","healthy digestion","whole grains"],"visualStyle":"macro close-ups of whole vegetables, fruits, grains, and clean anatomical illustrations of the digestive tract","brollBias":"fiber whole foods digestive gut"}

Example for a video about time management:
{"topic":"time management productivity","domain":"lifestyle","subtopics":["planning and calendars","focused work","pomodoro clock","morning routine","deep work"],"visualStyle":"minimalist desk setups, hands writing plans, clocks, focused work close-ups","brollBias":"clock calendar productivity focus"}

JSON only:`;

  try {
    const content = await claudeChat(prompt, { temperature: 0.2, max_tokens: 400 });
    const match = (content || "").match(/\{[\s\S]*\}/);
    if (!match) return null;
    const ctx = JSON.parse(match[0]);
    // Persist into meta.json for later reuse (search-stock, fetchPexelsBroll, etc.)
    try {
      const projectDir = join(process.cwd(), "projects", projectId);
      const metaPath = join(projectDir, "meta.json");
      const meta = JSON.parse(await readFile(metaPath, "utf-8").catch(() => "{}"));
      meta.videoContext = ctx;
      await writeFile(metaPath, JSON.stringify(meta, null, 2));
    } catch {}
    return ctx;
  } catch (e) {
    console.error("[analyzeVideoContext] failed:", e.message);
    return null;
  }
}

// === Motion Proposal (المرحلة 12A) ===
export async function proposeMotion(projectId, segments) {
  const apiKey = process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY;
  const projectDir = join(process.cwd(), "projects", projectId);

  if (!apiKey) return [];

  // Pass 0 — extract the video's topic so every B-roll is rooted in the theme.
  const videoContext = await analyzeVideoContext(projectId, segments);
  const contextBlock = videoContext ? `
---
# 🎯 السياق العام للفيديو (استخدمه في كل brollKeywords)
- الموضوع: **${videoContext.topic}**
- المجال: **${videoContext.domain}**
- المحاور الفرعية: ${(videoContext.subtopics || []).join("، ")}
- الأسلوب البصري: ${videoContext.visualStyle}
- **bias يجب تضمينه في كل بحث برول**: \`${videoContext.brollBias}\`

## قاعدة برول إلزامية (بناءً على السياق):
كل \`brollKeywords\` لازم يحتوي:
  1. كلمتين/ثلاث من معنى الجملة المحددة
  2. **+** كلمة من brollBias أو المحاور الفرعية (لشد البحث للموضوع)
(لا تضِف أي كلمات نفي مثل -woman — الاستبعاد يتم تلقائياً بفحص بصري لاحق)

❌ مثال خاطئ (جملة عن "بتشعر بنشاط" في فيديو ألياف):
  \`man feeling energetic outdoor\` — فقد السياق

✅ مثال صحيح (نفس الجملة في فيديو ألياف):
  \`high fiber breakfast bowl energy\` — الموضوع محفوظ

---
` : "";

  const transcriptList = segments.map((s, i) => `[${i}] [${(s.outputStart || 0).toFixed(1)}s] "${s.text}"`).join("\n");

  // Compute EXACT required counts so the AI can't hide behind "20%" interpretation.
  // User rule: 20% motion + 10% broll + 20% split across non-hook segments,
  // with hard MINIMUMS so short videos still feel visually rich.
  const HOOK_COUNT = 2;
  const eligibleCount = Math.max(0, segments.length - HOOK_COUNT);

  // Minimums — enforced as floor (can go higher via %, never lower)
  //   tiny video  (eligible ≤ 2): 1 motion only
  //   short video (eligible 3-4): 1 motion + 1 broll + 1 split = 3 total
  //   normal video (eligible 5+): 2 motion + 1 broll + 2 split = 5 minimum
  //   long video (eligible 10+): hits the % ratio naturally
  let requiredMotion, requiredBroll, requiredSplit;
  if (eligibleCount <= 2) {
    requiredMotion = Math.max(1, eligibleCount);
    requiredBroll = 0;
    requiredSplit = 0;
  } else if (eligibleCount <= 4) {
    requiredMotion = 1;
    requiredBroll = 1;
    requiredSplit = 1;
  } else {
    requiredMotion = Math.max(2, Math.round(eligibleCount * 0.20));
    requiredBroll = Math.max(1, Math.round(eligibleCount * 0.10));
    requiredSplit = Math.max(2, Math.round(eligibleCount * 0.20));
  }
  const totalRequired = requiredMotion + requiredBroll + requiredSplit;

  // FULL prompt — motion proposals using the exact motionTypes from MotionLibrary + cookbook classification
  const prompt = `أنت مصمم موشن جرافكس لفيديوهات سوشل ميديا عربية.

**⚠️ قاعدة الرد:** أرجع **JSON Array فقط** — لا نصوص قبل، لا شرح بعد، لا تعليقات. أول حرف في ردك لازم يكون \`[\` وآخر حرف \`]\`. لا تستعمل \`\`\`json fences ولا تحليل نصي. الحسابات في رأسك بدون ما تكتبها.
${contextBlock}


# 🎯 المطلوب منك الآن — عدّ بالضبط (إلزامي):

الفيديو فيه **${segments.length} جملة** → **${HOOK_COUNT} جملة هوك** + **${eligibleCount} جملة مؤهلة للoverlay**.

**أنت ملزم بإرجاع JSON Array فيه بالضبط ${totalRequired} عنصر:**
- ✅ **${requiredMotion} من type="motion"** — على اللحظات المحورية (أرقام، مفاجآت، مقارنات)
- ✅ **${requiredBroll} من type="broll"** — ملء شاشة للجمل الوصفية البصرية
- ✅ **${requiredSplit} من type="split"** — سبلت سكرين للجمل اللي تحتاج صورة مساعدة

**⛔ إذا رجّعت بدون بي رول أو بدون سبلت → الاقتراح مرفوض بالكامل.**
**⛔ إذا رجّعت كل الاقتراحات بنفس النوع → الاقتراح مرفوض.**
**⛔ ممنوع تحط أكثر من overlay على نفس الـ segmentIndex.**

قبل ما ترد، عدّ: motion=${requiredMotion}؟ broll=${requiredBroll}؟ split=${requiredSplit}؟ مجموع=${totalRequired}؟ كلها على سقمنتات **مختلفة** (>= 2)؟

---


**المنهجية (إلزامية):**
1. اقرأ **كل الجمل أولاً** من أولها لآخرها — افهم الموضوع العام والأفكار الرئيسية
2. حدد **اللحظات المحورية** — الجملة اللي لو أضفت عليها موشن حتفرق عند المشاهد (مفاجأة، رقم صادم، نقطة تحوّل، تحذير مهم)
3. **لا تختار جمل عادية** — الجملة اللي بس تشرح أو تكمل السياق ما تحتاج موشن
4. اختر الأماكن اللي الموشن فيها **يضيف قيمة بصرية** ويحوّل الكلام لشي مرئي مؤثر

**⚠️ قاعدة حاسمة (الهوك): لا تقترح أي موشن أو بي رول أو سبلت على السقمنت الأول (index 0) أو الثاني (index 1)** — منطقة الهوك تظل **نظيفة تماماً** (الفيديو الأصلي + الكابشن فقط). ابدأ من السقمنت الثالث فأكثر.

**⚠️ ثلاثة أنواع overlay مدعومة (type):**
- **"motion"** — موشن جرافيكس نصي/بصري (counter, gauge, list...) فوق الفيديو الأصلي
- **"broll"** — لقطة بي رول **ملء الشاشة** تستبدل الفيديو الأصلي
- **"split"** — لقطة بي رول **سبلت سكرين** (الفيديو الأصلي فوق + البي رول تحت بدون transition)

---
## الخطوة 1: صنّف الجملة

| نوع الجملة | علامات التعرف |
|---|---|
| 🔢 رقمية | "بالمية"، "%"، "مليون"، "ألف"، "ضعف"، "مرات"، "أكثر من"، "أقل من" |
| ⚖️ مقارنة | "أحسن"، "أسوأ"، "الفرق"، "بينما"، "عكس"، "مقابل"، "ولّا" |
| ⚠️ تحذير | "خطير"، "انتبه"، "احترس"، "مصيبة"، "كارثة"، "غلط كبير"، "لا تسوي" |
| 📋 قائمة | "أولاً"، "ثانياً"، "خطوات"، "أسباب"، "نصائح"، "قواعد"، "أشياء" |
| 💥 تأكيد | "لا!"، "توقف!"، "كفى!"، "خلاص!"، "ابدأ!" |
| 📖 اقتباس | "قال تعالى"، "قال النبي"، "يقول"، "الحكمة تقول"، "مثل يقول" |
| ⏳ زمني | "من 2020"، "بدأت"، "تطور"، "مراحل"، "قبل سنة"، "بعد سنتين" |
| 🔄 تحوّل | "كنت...صرت"، "قبل...بعد"، "تحوّل"، "تغيّر"، "من...إلى" |
| 💬 رسالة/سؤال | "ليش"، "كيف"، "وش يصير لو"، "السؤال هو"، "فكّر معي"، "تخيّل" |
| 🔓 كشف/سر | "السر"، "الحقيقة"، "اللي ما يقولونه"، "المفاجأة"، "الجواب" |

---
## الخطوة 2: اختر الموشن — من هذه القائمة فقط

| نوع الجملة | motionType | متى تستخدمه |
|---|---|---|
| 🔢 رقمية (نسبة مئوية/مستوى) | gauge | مؤشر نصف دائرة — إذا الرقم مرتبط بخطر أو إنجاز |
| 🔢 رقمية (عداد) | counter | عداد يعد من 0 — أرقام كبيرة ومليون وإحصائيات |
| 🔢 رقمية (مكتمل/ناقص) | progress_bar | شريط تقدم — إذا فيه "اكتمل" أو "تبقى" |
| ⚖️ مقارنة بسيطة (شيئان) | scale_compare | ميزان بجانبين — أيهما أفضل |
| ⚖️ مقارنة تفصيلية (نقاط) | comparison | جنب جنب مع نقاط لكل جانب |
| 📋 قائمة | list | نقاط متتابعة |
| 💥 تأكيد/كلمة واحدة | big_word | كلمة ضخمة spring bounce — **لازم مع صورة (imageSearch إلزامي)** |
| 📖 اقتباس/آية/حكمة | quote | اقتباس مع ❝ ومصدر — **لازم مع صورة (imageSearch إلزامي)** |
| ⏳ زمني/مراحل | timeline | خط زمني عمودي بأحداث |
| 💬 رسالة/سؤال | typewriter | نص يُكتب حرفاً حرفاً |
| 🔓 كشف/سر بأسطر | reveal_text | أسطر تنكشف من اليمين مع highlight |
| عبارة قوية/CTA | kinetic | كلمات كبيرة متتابعة مع خط ذهبي |
| 🖼️ صورة/تطبيق/منتج | media | صورة أو لوقو تطبيق بمستطيل أفقي مع نص تحته |
| 🔁 مراحل متعددة بخلفية ثابتة | phase | عبارات تتبدل على نفس الخلفية — لما يكون الكلام طويل |
| 🏅 شارة/ختم/إنجاز | badge | ختم SVG مع نص بالوسط — للإنجازات والشهادات — **لازم مع صورة (imageSearch إلزامي)** |
| ⚠️ تحذير (بصورة) | warning | دائرة إنذار مع نص + صورة — **لازم مع صورة (imageSearch إلزامي)** |
| ☪️ آية قرآنية | quran | **إلزامي** لأي آية. أخرج text = النص الكامل بالتشكيل الصحيح + source = "سورة كذا: رقم الآية" + kind="quran". customDuration = مدة الجملة كاملة |
| 🕌 حديث نبوي | hadith | **إلزامي** لأي حديث. أخرج text = الحديث مع تشكيل خفيف + source = التخريج (رواه البخاري...) + kind="hadith". customDuration = مدة الجملة كاملة |

**⚠️ قاعدة الآيات والأحاديث الحاسمة:**
- إذا الجملة تبدأ بـ "قال الله"، "قال تعالى"، "يقول الله"، "في محكم التنزيل"، "بسم الله"، آية معروفة → اختر \`motionType: "quran"\`
- إذا تبدأ بـ "قال رسول الله"، "قال النبي"، "عن النبي"، "روى البخاري/مسلم"، "حديث شريف" → اختر \`motionType: "hadith"\`
- **النص (\`text\`) في الـ props لازم يكون النص الصحيح مع التشكيل الكامل** من مصدر موثوق (ابحث بذاكرتك عن النص الصحيح، لا تعتمد على تفريغ الصوت وحده)
- **customDuration = (seg.outputEnd - seg.outputStart)** — نفس مدة الكلام تماماً
- مثال: \`{ "segmentIndex": 5, "type": "motion", "motionType": "quran", "customDuration": 4.2, "motionDescription": "آية من سورة الجاثية", "props": { "motionType": "quran", "kind": "quran", "text": "أَفَرَأَيْتَ مَنِ اتَّخَذَ إِلَٰهَهُ هَوَاهُ", "source": "الجاثية: ٢٣" } }\`

**بي رول (إلزامي — 1-2 لقطة):** لقطة فيديو تُولّد بالذكاء الاصطناعي — **لازم تقترح 1-2 بي رول على الأقل**.
اختر الجملة اللي يناسبها مشهد بصري حقيقي (مو موشن نصي). اكتب وصف المشهد بالإنجليزية:
- **⛔ ممنوع منعاً باتاً نساء أو بنات أو أطفال** — لا نساء، لا بنات، لا أطفال، لا وجوه نسائية، لا شعر طويل نسائي. **الرجال مسموحين**.
- فقط: أشياء، منتجات، طبيعة، طعام، تقنية، بيئات
- المكان (desk, street, kitchen...)
- الإضاءة (laptop glow, natural light...)
- الحركة البسيطة (steam rising, liquid pouring, leaves moving...)
- الزاوية (close-up, top-down, macro...)
أمثلة:
- "Close-up of fiber supplement powder dissolving in water, warm desk lamp"
- "Top-down shot of healthy breakfast bowl with fruits and oats, morning light"
- "Macro shot of green vegetables on cutting board, soft natural light"
- brollKeywords كلمات إيجابية فقط — لا تكتب أي كلمات نفي (مثل -woman)؛ الاستبعاد يتم بفحص بصري تلقائي

---
## القواعد الذهبية — توزيع المدة (إلزامي، عدة اقتراحات لكل نوع)
**هدف التغطية: 50% من مدة الفيديو فيها overlay، و50% فيديو أصلي مع كابشن فقط.**
**⚠️ هذي نسب مجموعة — يعني عدة لقطات من كل نوع تجمع النسبة. مش لقطة وحدة تاخذ 20%.**

التوزيع المطلوب من إجمالي الجمل (باستثناء جملتين الهوك):
- **20% motion** — **عدة موشنات متفرّقة** على اللحظات المحورية (أرقام، مفاجآت، تحذيرات)
- **10% broll** — **عدة لقطات بي رول** ملء الشاشة على الجمل اللي يناسبها مشهد بصري قوي
- **20% split** — **عدة لقطات سبلت** بي رول على الجمل الوصفية (تحتاج صورة جنب الكلام)
- **50% خام** — الباقي يبقى بدون أي overlay

**مثال:** فيديو فيه 20 جملة (أول 2 هوك، 18 جملة باقية):
- **4 جمل motion** (20% × 18 ≈ 4) ← 4 موشنات **منفصلة** على 4 جمل مختلفة
- **2 جمل broll** (10% × 18 ≈ 2) ← 2 بي رول **منفصلين**
- **4 جمل split** (20% × 18 ≈ 4) ← 4 سبلتات **منفصلة**
- **8 جمل خام** (50% × 18 ≈ 8)

**حد أدنى إلزامي** (مهما كان طول الفيديو، لا يقل عدد الاقتراحات عن):
- motion: **2 على الأقل**
- broll: **1 على الأقل**
- split: **2 على الأقل**

إذا الفيديو قصير جداً (< 5 جمل باستثناء الهوك) يمكن تخفيض الحد الأدنى، لكن حاول تغطية الأنواع الثلاثة.

## قواعد إضافية
- **لا تكرر نفس الـ motionType أكثر من مرة** — نوّع دائماً.
- **كل موشن لازم يوصّل معنى بصرياً** — "نص على خلفية" = مرفوض.
- **badge** مسموح للإنجازات والشهادات فقط — لا تستخدمه كبديل عام.
- **اختر اللحظات المحورية** — الموشن يكون عند الرقم الصادم أو المفاجأة أو نقطة التحوّل.
- **متى تختار split بدل broll:** split لما الكلام طويل ووصفي (المشاهد يحتاج يشوف شغلتين بنفس الوقت). broll لما تبي تستبدل المشهد كاملاً للتركيز على البصري.
- **⛔ قاعدة حاسمة: لا يجوز وضع أكثر من overlay واحد على نفس segmentIndex.** لكل جملة تختار نوع واحد فقط (motion أو broll أو split) — ليس كلهم. إذا جملة تستحق أكثر من نوع، اختر الأنسب ووزن بين الفكرة الكاملة.
- **⛔ وزّع الـoverlays على طول الفيديو كاملاً — مو بأوله أو نصّه فقط.** غطِّ البداية والوسط **والنهاية**. لا تكدّس عدة overlays في مقاطع متجاورة (مثل 4 و5 و6 ورا بعض) — اترك مسافة ≥ مقطعين بين كل overlay والثاني حتى ما يتراكمون ويظهرون فوق بعض. تخيّل الفيديو مقسوم لمناطق متساوية، وحُطّ overlay في كل منطقة عند أقوى لحظة فيها.
- **⛔ ممنوع motion على جمل السعر/الخصم/العروض/الضمان.** الأرقام والأسعار والعروض والضمانات تُعالَج تلقائياً بواسطة DiscountBanner + كابشن بخط كبير — **لا تقترح motion من نوع counter ولا kinetic ولا أي نوع آخر** على جملة فيها كلمات مثل: "سعر"، "ريال"، "دولار"، "خصم"، "تخفيض"، "حسم"، "عرض"، "عروض"، "ضمان"، "مجاناً"، "free". اتركها بدون overlay — الكابشن الكبير هو الـ highlight.
- **⛔ لا تكرر نفس motionType في الفيديو الواحد.** كل motionType يظهر **مرة واحدة فقط**. إذا عندك أكثر من جملة تستحق big_word، اختر الأقوى واستخدم motionType آخر للباقي (أو اجعلها بدون overlay). قائمة الـ motionTypes واسعة — نوّع بينها (counter, list, kinetic, big_word, quote, timeline, before_after, comparison, scale_compare, reveal_text, typewriter, media, phase, badge, glass_card).

الجمل بعد القص:
${transcriptList}

لكل جملة اقترحت لها overlay، أرجع JSON Array فقط (type = "motion" أو "broll" أو "split"):
[
  {
    "segmentIndex": 5,
    "type": "broll",
    "motionType": "",
    "motionDescription": "وصف الفكرة البصرية للمخرج",
    "brollKeywords": "coffee cup brewing",
    "soundEffect": "whoosh"
  },
  {
    "segmentIndex": 7,
    "type": "split",
    "motionType": "",
    "motionDescription": "سبلت سكرين: المتكلم فوق + لقطة طبيعة هادئة تحت",
    "brollKeywords": "ocean waves calm",
    "soundEffect": ""
  },
  {
    "segmentIndex": 3,
    "type": "motion",
    "motionType": "counter",
    "motionDescription": "عداد يعد من 0 لـ 90% مع نص 'من الناس'",
    "brollKeywords": "",
    "soundEffect": "hit"
  }
]`;

  const callAndNormalize = async (p) => {
    let cfg = await callClaude(apiKey, p, true);
    if (!Array.isArray(cfg)) {
      if (cfg && cfg.proposals) cfg = cfg.proposals;
      else cfg = [];
    }
    return cfg;
  };

  let motionConfig = await callAndNormalize(prompt);

  // Retry once if the distribution is lopsided (no broll AND no split).
  // Skip retry for tiny videos where the rules allow motion-only.
  const countByType = (arr) => arr.reduce((acc, p) => {
    acc[p.type] = (acc[p.type] || 0) + 1;
    return acc;
  }, {});
  let counts = countByType(motionConfig);
  const missingBrollOrSplit = (counts.broll || 0) === 0 && (counts.split || 0) === 0;
  if (eligibleCount >= 3 && missingBrollOrSplit) {
    console.log(`[proposeMotion] Retry — first response only had motion (${counts.motion || 0}). Re-querying for broll+split.`);
    const retryPrompt = prompt + `\n\n# ⚠️ محاولة ثانية — ردك الأول كان كله motion بدون broll أو split.
الآن ارجع بنفس الـ motion اللي اقترحتها، لكن أضف بالضروري:
- **${requiredBroll} broll على الأقل** (على سقمنتات مختلفة عن الموشن)
- **${requiredSplit} split على الأقل** (على سقمنتات مختلفة عن الموشن والبي رول)
لا ترجع بدونها — هاي آخر فرصة.`;
    const retryConfig = await callAndNormalize(retryPrompt);
    const retryCounts = countByType(retryConfig);
    // Keep retry only if it actually added broll/split
    if ((retryCounts.broll || 0) > 0 || (retryCounts.split || 0) > 0) {
      motionConfig = retryConfig;
      counts = retryCounts;
      console.log(`[proposeMotion] Retry accepted — motion=${counts.motion || 0} broll=${counts.broll || 0} split=${counts.split || 0}`);
    } else {
      console.log(`[proposeMotion] Retry still empty on broll/split — keeping first response.`);
    }
  }

  motionConfig = motionConfig.map((m) => ({
    ...m,
    motionType: m.motionType || "",
    type: ["motion", "broll", "split"].includes(m.type) ? m.type : "broll",
  }));

  // Rebalance: if AI still didn't give enough broll/split after retry,
  // convert excess motion proposals → broll/split so the user gets a mix.
  // Keywords are synthesized from the Arabic motionDescription (best-effort).
  motionConfig = rebalanceMotionToBrollSplit(
    motionConfig,
    { motion: requiredMotion, broll: requiredBroll, split: requiredSplit }
  );

  // Enforce hook-protection + 20/10/20 distribution by output duration
  motionConfig = enforceMotionDistribution(motionConfig, segments);

  await writeFile(join(projectDir, "motion_proposals.json"), JSON.stringify(motionConfig, null, 2));
  return motionConfig;
}

/**
 * أنماط التحرير الجديدة (mode = "split-broll" أو "broll-only").
 *
 * بدل التوزيع الذكي 20/10/20 + حماية الهوك (proposeMotion)، هنا **كل segment**
 * ياخذ overlay من نوع موحّد:
 *   - "split"  → كل الفيديو سبلت سكرين (المتكلم + بي رول).
 *   - "broll"  → كل الفيديو بي رول ملء الشاشة.
 * بدون موشن جرافكس، بدون هوك، بدون استثناء أول جملتين.
 *
 * كلمات بحث Pexels تُولّد لكل جملة عبر Claude (متناسبة مع النص + موضوع الفيديو)،
 * مع fallback إلى synthesizeBrollKeywords لو تعذّر الاتصال. النتيجة proposals
 * بنفس شكل proposeMotion عشان generateMotionCode يجلبها من Pexels بدون تغيير.
 */
export async function proposeUniformOverlays(projectId, segments, overlayType) {
  const projectDir = join(process.cwd(), "projects", projectId);
  const type = overlayType === "split" ? "split" : "broll";

  const buildFallback = () => segments.map((s, i) => ({
    segmentIndex: i,
    type,
    motionType: "",
    motionDescription: (s.text || "").slice(0, 80),
    brollKeywords: synthesizeBrollKeywords(s.text || ""),
    soundEffect: "",
  }));

  const apiKey = process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY;
  if (!apiKey || !Array.isArray(segments) || segments.length === 0) {
    const fb = buildFallback();
    await writeFile(join(projectDir, "motion_proposals.json"), JSON.stringify(fb, null, 2));
    return fb;
  }

  // السياق العام للفيديو — أساسي لاختيار لقطات لها علاقة بالموضوع.
  let ctx = null;
  try { ctx = await analyzeVideoContext(projectId, segments); } catch {}
  const topic = ctx?.topic || "";
  const visualStyle = ctx?.visualStyle || "";
  const subtopics = (ctx?.subtopics || []).join(", ");
  const bias = ctx?.brollBias || (ctx?.subtopics || []).slice(0, 2).join(" ") || "";

  const transcriptList = segments.map((s, i) => `[${i}] "${s.text}"`).join("\n");
  const prompt = `أنت مدير تصوير لفيديو سوشل ميديا. مهمتك اختيار لقطة فيديو ستوك (Pexels) **لكل جملة** بحيث تكون **مرتبطة بمعنى الجملة وبموضوع الفيديو العام** — مو لقطة عشوائية.

# موضوع الفيديو (التزم به في كل لقطة):
- الموضوع: ${topic || "(غير محدد)"}
${subtopics ? `- المحاور: ${subtopics}` : ""}
${visualStyle ? `- الأسلوب البصري المناسب: ${visualStyle}` : ""}
${bias ? `- كلمات تحيّز إلزامية: ${bias}` : ""}

# المنهجية لكل جملة:
1. اقرأ الجملة وافهم فكرتها بالضبط.
2. حوّلها للقطة **ملموسة قابلة للتصوير** (مكان/شيء/فعل واضح) — لا مفاهيم مجرّدة.
3. **اربطها بموضوع الفيديو** (${bias || topic}) — اللقطة لازم تخدم نفس الموضوع، لا تخرج عنه.
4. لو الجملة مجرّدة (شعور/فكرة)، اختر **استعارة بصرية** مرتبطة بالموضوع (مثال: "النجاح" بفيديو أعمال → "person climbing stairs office").
5. 2-4 كلمات إنجليزية. مفاهيم عامة، لا منتجات/علامات/أشخاص محددين. كلمات إيجابية فقط — ممنوع كلمات النفي (-woman وأخواتها).
6. **استعلامان لكل جملة**: \`brollKeywords\` أساسي + \`altKeywords\` زاوية بصرية بديلة مختلفة فعلاً (مشهد آخر يخدم نفس المعنى) — يُستخدم لو فشل الأول.

# مثال (فيديو عن ريادة الأعمال):
- "لازم تبدأ مشروعك بفكرة قوية" → kw: "entrepreneur brainstorming whiteboard" / alt: "startup desk sticky notes"
- "الفلوس تجي مع الصبر" → kw: "money growth plant coins" / alt: "savings jar coins stacking"
- "السوق مزدحم بالمنافسين" → kw: "busy city business crowd" / alt: "crowded market street timelapse"

# جمل الفيديو:
${transcriptList}

أرجع **JSON Array فقط** (بدون شرح، أول حرف \`[\` وآخر \`]\`): عنصر لكل جملة بالترتيب:
[{"segmentIndex":0,"brollKeywords":"...","altKeywords":"..."}, {"segmentIndex":1,"brollKeywords":"...","altKeywords":"..."}, ...]`;

  let kwMap = {};
  const altMap = {};
  try {
    let res = await callClaude(apiKey, prompt, true);
    if (res && !Array.isArray(res) && Array.isArray(res.items)) res = res.items;
    if (Array.isArray(res)) {
      for (const r of res) {
        if (r && typeof r.segmentIndex === "number" && r.brollKeywords) {
          kwMap[r.segmentIndex] = String(r.brollKeywords).trim();
          if (r.altKeywords) altMap[r.segmentIndex] = String(r.altKeywords).trim();
        }
      }
    }
  } catch (e) {
    console.warn(`[proposeUniformOverlays] Claude failed, using fallback keywords: ${e.message}`);
  }

  // بند ٣: لا لواحق نفي تُلصق هنا — التنظيف النهائي وفحص Vision في fetchPexelsBroll.
  const proposals = segments.map((s, i) => ({
    segmentIndex: i,
    type,
    motionType: "",
    motionDescription: (s.text || "").slice(0, 80),
    brollKeywords: (kwMap[i] || synthesizeBrollKeywords(s.text || "")).trim(),
    altKeywords: altMap[i] || "",
    soundEffect: "",
  }));

  await writeFile(join(projectDir, "motion_proposals.json"), JSON.stringify(proposals, null, 2));
  console.log(`[proposeUniformOverlays] mode=${type} → ${proposals.length} overlays (one per segment)`);
  return proposals;
}

// ───── تقسيم لقطة السبلت الطويلة (نمط split-broll) ─────
// قاعدة المستخدم: لقطة السبلت بالكثير ~3ث. المقطع الأطول يُقسّم لعدة شرائح، كل
// شريحة لقطة Pexels جديدة بكلمة بحث من نصّها (تمشي مع الكلام). كل شريحة تحمل
// customStartTime/customDuration صريحة، فيعرضها computeOverlayPlan **متطابقة**
// في المعاينة والرندر (مصدر واحد، بلا قاعدة تمديد). المقاطع ≤3ث تمرّ كما هي.
export const SPLIT_CHUNK_MAX_SEC = 3;

export async function splitLongSplitProposals(projectId, segments, proposals, captions = []) {

  // كل كلمات الكابشن بوقتها الأصلي العالمي — لاقتطاع نص كل شريحة.
  const allWords = [];
  for (const cap of (captions || [])) {
    for (const w of (cap.words || [])) {
      const t = w.globalStart ?? w.startTime;
      if (t != null) allWords.push({ t, text: w.text || w.content || "" });
    }
  }
  allWords.sort((a, b) => a.t - b.t);
  const textBetween = (a, b) =>
    allWords.filter((w) => w.t >= a - 1e-3 && w.t < b).map((w) => w.text).join(" ").trim();

  // ابنِ الشرائح (سبلت فقط؛ بقية الاقتراحات تمرّ بلا تغيير).
  const expanded = [];
  const chunkTasks = []; // {ref, text} — تحتاج كلمة بحث
  for (const p of proposals) {
    const seg = segments[p.segmentIndex];
    const dur = seg ? (seg.end - seg.start) : 0;
    if (p.type !== "split" || !seg || dur <= SPLIT_CHUNK_MAX_SEC + 0.2) {
      expanded.push(p);
      continue;
    }
    const n = Math.ceil(dur / SPLIT_CHUNK_MAX_SEC);
    const chunkDur = dur / n;
    for (let k = 0; k < n; k++) {
      // cs/ce بالوقت الأصلي — تُستخدم فقط لاقتطاع نص الشريحة (كلمة البحث).
      // التوقيت الفعلي يُحسب من المقطع وقت العرض عبر chunkIndex/chunkCount، فلا
      // يتعطّل لو تغيّرت/تداخلت المقاطع لاحقاً.
      const cs = seg.start + k * chunkDur;
      const ce = cs + chunkDur;
      const text = textBetween(cs, ce) || (seg.text || "").slice(0, 80);
      const sub = {
        ...p,
        chunkIndex: k,
        chunkCount: n,
        motionDescription: text.slice(0, 80),
        brollKeywords: "", // يُملأ أدناه
      };
      expanded.push(sub);
      chunkTasks.push({ ref: sub, text });
    }
  }

  if (chunkTasks.length === 0) return proposals; // لا مقطع طويل — لا تغيير

  // كلمة بحث إنجليزية لكل شريحة (دفعة واحدة)، مع سياق الموضوع — فاللقطة تمشي معه.
  let ctx = null;
  try { ctx = await analyzeVideoContext(projectId, segments); } catch {}
  const apiKey = process.env.ANTHROPIC_API_KEY || process.env.OPENROUTER_API_KEY;

  let kwMap = null;
  const altMap = {};
  if (apiKey) {
    const topic = ctx?.topic || "";
    const bias = ctx?.brollBias || (ctx?.subtopics || []).slice(0, 2).join(" ") || "";
    const list = chunkTasks.map((c, i) => `[${i}] "${c.text}"`).join("\n");
    const prompt = `أنت مدير تصوير لفيديو سوشل ميديا. لكل مقطع نصّي أعطِ لقطة فيديو ستوك (Pexels) **ملموسة** مرتبطة بمعنى المقطع وبموضوع الفيديو.
# موضوع الفيديو (التزم به): ${topic || "(غير محدد)"}${bias ? `\n# كلمات تحيّز إلزامية: ${bias}` : ""}
# لكل مقطع: 2-4 كلمات إنجليزية، مفاهيم عامة لا أشخاص/علامات محددة، لقطة قابلة للتصوير مرتبطة بالموضوع. كلمات إيجابية فقط (ممنوع كلمات النفي).
# لكل مقطع أعطِ استعلامين: \`kw\` أساسي + \`alt\` زاوية بصرية بديلة مختلفة فعلاً تخدم نفس المعنى (يُستخدم لو فشل الأول).
# المقاطع:
${list}
أرجع JSON Array فقط (أول حرف \`[\`): [{"i":0,"kw":"...","alt":"..."}, {"i":1,"kw":"...","alt":"..."}, ...]`;
    try {
      let res = await callClaude(apiKey, prompt, true);
      if (res && !Array.isArray(res) && Array.isArray(res.items)) res = res.items;
      if (Array.isArray(res)) {
        kwMap = {};
        for (const r of res) {
          if (r && typeof r.i === "number" && r.kw) {
            kwMap[r.i] = String(r.kw).trim();
            if (r.alt) altMap[r.i] = String(r.alt).trim();
          }
        }
      }
    } catch (e) {
      console.warn(`[splitLongSplitProposals] Claude failed, using synthesized keywords: ${e.message}`);
    }
  }

  chunkTasks.forEach((c, i) => {
    c.ref.brollKeywords = ((kwMap && kwMap[i]) || synthesizeBrollKeywords(c.text)).trim();
    c.ref.altKeywords = altMap[i] || "";
  });

  console.log(`[splitLongSplitProposals] ${proposals.length} → ${expanded.length} proposals (${chunkTasks.length} chunks from long segments, max ${SPLIT_CHUNK_MAX_SEC}s)`);
  return expanded;
}

/**
 * Rebalance proposals if the AI ignored the 20/10/20 distribution.
 *
 * Strategy: if motion > target AND broll/split < target, convert the LAST
 * excess motion proposals into broll or split. We pick the conversion target
 * based on which type is most under-supplied. The Arabic motionDescription
 * becomes the brollKeywords (translated to English-friendly search terms
 * isn't possible here, but we keep the Arabic as a fallback — Pexels will
 * just pick a generic clip if the search fails, which is still better than
 * a 100%-motion video).
 */
function rebalanceMotionToBrollSplit(proposals, required) {
  const list = [...proposals];
  const count = { motion: 0, broll: 0, split: 0 };
  for (const p of list) count[p.type] = (count[p.type] || 0) + 1;

  const excessMotion = Math.max(0, count.motion - required.motion);
  let needBroll = Math.max(0, required.broll - count.broll);
  let needSplit = Math.max(0, required.split - count.split);
  if (excessMotion === 0 || (needBroll === 0 && needSplit === 0)) return list;

  // Motion proposals that could be converted, sorted by appearance (convert the latest ones)
  const motionIdxs = [];
  list.forEach((p, i) => { if (p.type === "motion") motionIdxs.push(i); });
  const convertible = motionIdxs.slice(-excessMotion);

  // Build a conversion plan that alternates split/broll until needs are met.
  // This gives visual variety instead of dumping them all into one type.
  const targets = [];
  while (targets.length < convertible.length && (needSplit > 0 || needBroll > 0)) {
    if (targets.length % 2 === 0 && needSplit > 0) { targets.push("split"); needSplit--; continue; }
    if (needBroll > 0) { targets.push("broll"); needBroll--; continue; }
    if (needSplit > 0) { targets.push("split"); needSplit--; continue; }
    break;
  }

  convertible.forEach((idx, n) => {
    const target = targets[n];
    if (!target) return;
    const old = list[idx];
    list[idx] = {
      ...old,
      type: target,
      motionType: "",
      // Best-effort: translate obvious motion descriptions to English keywords.
      // If AI already provided brollKeywords (rare on motion) keep them; else
      // fall back to a generic stock phrase that matches the sentence vibe.
      brollKeywords: old.brollKeywords || synthesizeBrollKeywords(old.motionDescription || ""),
    };
    console.log(`[Rebalance] seg ${old.segmentIndex}: motion → ${target} (keywords: ${list[idx].brollKeywords})`);
  });

  return list;
}

// بند ٣ (دفاع إضافي): ترجمة أي نص عربي لكلمات بحث إنجليزية ملموسة قبل Pexels.
// تُستخدم في replace-broll (الشات قد يمرر العربي حرفياً). النص اللاتيني يمرّ كما هو.
export async function translateToEnglish(text, max = 4) {
  const t = String(text || "").trim();
  if (!t || !/[؀-ۿ]/.test(t)) return t;
  if (!process.env.ANTHROPIC_API_KEY && !process.env.OPENROUTER_API_KEY) return t;
  try {
    const prompt = `Translate this Arabic phrase into ${max} concrete English search keywords for a stock-video catalogue.
- Output ONLY the keywords on one line, separated by spaces.
- Concrete, filmable nouns + adjectives. No articles, no quotes, no negations.
Arabic: "${t}"
English keywords:`;
    const out = await claudeChat(prompt, { temperature: 0.1, max_tokens: 40 });
    const kw = (out || "").trim().split(/\n/)[0].replace(/^["'`]+|["'`]+$/g, "").trim();
    return kw || t;
  } catch {
    return t;
  }
}

// Very lightweight Arabic-to-English keyword synth for rebalanced proposals.
// Covers the most common themes; unknown text falls back to "abstract motion".
function synthesizeBrollKeywords(arabicDesc) {
  const s = (arabicDesc || "").toLowerCase();
  const map = [
    ["قهوة", "coffee cup brewing"],
    ["طعام", "healthy food ingredients"],
    ["دماغ", "brain neural network"],
    ["عصب", "nervous system anatomy"],
    ["قلب", "heart pulse medical"],
    ["ماء", "water flowing clear"],
    ["طبيعة", "nature landscape"],
    ["تقنية", "technology circuit abstract"],
    ["شاشة", "screen display glowing"],
    ["جهاز", "device close up macro"],
    ["وقت", "clock time abstract"],
    ["مال", "coins money finance"],
    ["كتاب", "book pages reading"],
    ["نجاح", "success trophy celebration"],
    ["علاج", "medicine pills close up"],
    ["رياضة", "workout gym"],
  ];
  // بند ٣: لا لواحق نفي — Pexels لا يدعم صيغة النفي وتشوّش النتائج.
  // استبعاد النساء/الأطفال صار مسؤولية فحص Vision في fetchPexelsBroll.
  for (const [k, v] of map) if (s.includes(k)) return v;
  return "abstract background motion";
}

// Enforce: hook (segments 0-1) gets nothing, motion gets ≥33% of total
// non-hook output duration, plus a minimum of 2 motions per video. B-roll
// and split each retain their existing 10%/20% caps.
//
// User rule (May 2026): every video needs at least two motions, and motions
// should occupy ~a third of the total speaking time so the visuals never
// feel sparse. The MIN_MOTIONS floor catches short videos where 33% of a
// brief duration would otherwise produce only one clip.
const HOOK_SEGMENT_COUNT = 2;
// broll raised 0.10 → 0.15 (skill-port بند ٣؛ السكل المرجعي 0.20، المستخدم اختار 0.15).
const TARGET_RATIOS = { motion: 0.33, broll: 0.15, split: 0.20 };
const MIN_MOTIONS = 2;
const MIN_BROLL = 1;
const MIN_SPLIT = 1;
const MAX_OVERLAY_SEC = 2;

function enforceMotionDistribution(proposals, segments) {
  if (!Array.isArray(proposals) || proposals.length === 0) return [];
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const segDuration = (idx) => {
    const s = segments[idx];
    if (!s) return 0;
    const start = s.outputStart ?? (s.fromFrame || 0);
    const end = s.outputEnd ?? (s.fromFrame + s.durationFrames || 0);
    return Math.max(0, end - start);
  };
  // What each overlay actually takes on-screen (used for ratio math)
  const overlayDuration = (idx) => Math.min(segDuration(idx), MAX_OVERLAY_SEC);

  // Step 1: Filter out hook proposals + invalid indices
  let valid = proposals.filter((p) => {
    if (typeof p.segmentIndex !== "number") return false;
    if (p.segmentIndex < HOOK_SEGMENT_COUNT) {
      console.log(`[Distribution] Drop hook proposal seg=${p.segmentIndex} type=${p.type}`);
      return false;
    }
    if (p.segmentIndex >= segments.length) return false;
    return true;
  });

  // Step 2: Compute eligible total duration
  let totalEligibleDur = 0;
  for (let i = HOOK_SEGMENT_COUNT; i < segments.length; i++) {
    totalEligibleDur += segDuration(i);
  }
  if (totalEligibleDur <= 0) return [];

  // Step 3: Bucket by type, sorted chronologically
  const buckets = { motion: [], broll: [], split: [] };
  valid.forEach((p) => {
    const t = ["motion", "broll", "split"].includes(p.type) ? p.type : "broll";
    p.type = t;
    buckets[t].push(p);
  });
  Object.values(buckets).forEach((b) => b.sort((a, b) => a.segmentIndex - b.segmentIndex));

  // ف٩: بداية السقمنت بوقت الإخراج (للكشف الزمني عن تصادم نافذة الموشن).
  const segOutStart = (i) => {
    const s = segments[i];
    return s ? (s.outputStart ?? s.fromFrame ?? 0) : 0;
  };
  const result = [];
  const usedSegs = new Set(); // segment-level overlap prevention

  // Real on-screen footprint of an overlay in OUTPUT time. The ratio math uses
  // MAX_OVERLAY_SEC (2s) but the actual motion window in computeOverlayPlan is
  // ~3s — use a wider footprint so two overlays never land close enough to
  // visually stack ("لقطات فوق بعض").
  const OVERLAY_FOOTPRINT = 3.5;
  const placed = []; // [{ start, end }] output-time spans of accepted overlays
  const footprintOf = (idx) => {
    const start = segOutStart(idx);
    return { start, end: start + Math.max(overlayDuration(idx), OVERLAY_FOOTPRINT) };
  };
  // Collides with ANY already-placed overlay (motion/broll/split) → would stack.
  const collidesPlaced = (idx) => {
    const f = footprintOf(idx);
    return placed.some((p) => !(f.end <= p.start || f.start >= p.end));
  };

  // Pick `count` proposals spread EVENLY across their output-time span — instead
  // of taking the earliest ones until a duration target is hit (which clustered
  // every overlay in the first third and left the back half bare).
  const pickSpread = (cands, count) => {
    if (count <= 0 || cands.length === 0) return [];
    const sorted = [...cands].sort((a, b) => segOutStart(a.segmentIndex) - segOutStart(b.segmentIndex));
    if (count >= sorted.length) return sorted;
    const lo = segOutStart(sorted[0].segmentIndex);
    const hi = segOutStart(sorted[sorted.length - 1].segmentIndex);
    const span = (hi - lo) || 1;
    const chosen = [];
    const usedI = new Set();
    for (let k = 0; k < count; k++) {
      const targetPos = lo + span * (count === 1 ? 0.5 : k / (count - 1));
      let best = -1, bd = Infinity;
      sorted.forEach((c, i) => {
        if (usedI.has(i)) return;
        const d = Math.abs(segOutStart(c.segmentIndex) - targetPos);
        if (d < bd) { bd = d; best = i; }
      });
      if (best >= 0) { usedI.add(best); chosen.push(sorted[best]); }
    }
    return chosen.sort((a, b) => segOutStart(a.segmentIndex) - segOutStart(b.segmentIndex));
  };

  // Step 4: select each type SPREAD across the full timeline, never stacking.
  // Motions go first so b-roll/split avoid their footprints.
  for (const [type, ratio] of Object.entries(TARGET_RATIOS)) {
    const target = totalEligibleDur * ratio;
    const targetCount = Math.max(0, Math.round(target / MAX_OVERLAY_SEC));
    const cands = buckets[type].filter((p) => !usedSegs.has(p.segmentIndex) && !collidesPlaced(p.segmentIndex));
    const selected = pickSpread(cands, Math.min(targetCount, cands.length));
    let acc = 0;
    for (const p of selected) {
      // Re-check: two spread picks can still land close on a dense timeline.
      if (usedSegs.has(p.segmentIndex) || collidesPlaced(p.segmentIndex)) continue;
      result.push(p);
      usedSegs.add(p.segmentIndex);
      placed.push(footprintOf(p.segmentIndex));
      acc += overlayDuration(p.segmentIndex);
    }
    console.log(`[Distribution] ${type}: ${result.filter((r) => r.type === type).length} placed (target ~${targetCount}), spread across timeline, ${acc.toFixed(1)}s`);
  }

  // Step 4.5: Enforce MIN_MOTIONS — short videos hit the 33% target with one
  // clip. The user wants AT LEAST 2 motions per video for a livelier feel.
  // If we ended up under the floor, pull additional motion proposals from
  // the leftover bucket onto unused segments.
  let motionCount = result.filter(r => r.type === "motion").length;
  if (motionCount < MIN_MOTIONS) {
    const remainingMotions = buckets.motion.filter(p => !usedSegs.has(p.segmentIndex));
    for (const p of remainingMotions) {
      if (motionCount >= MIN_MOTIONS) break;
      if (collidesPlaced(p.segmentIndex)) continue;
      result.push(p);
      usedSegs.add(p.segmentIndex);
      placed.push(footprintOf(p.segmentIndex));
      motionCount++;
    }
    // If we still don't have 2 motions because the AI didn't propose enough,
    // synthesise a second one onto the largest unused non-hook segment so
    // the floor holds even with a sparse proposal.
    if (motionCount < MIN_MOTIONS) {
      const candidates = [];
      for (let i = HOOK_SEGMENT_COUNT; i < segments.length; i++) {
        if (!usedSegs.has(i)) candidates.push({ idx: i, dur: segDuration(i) });
      }
      candidates.sort((a, b) => b.dur - a.dur);
      for (const c of candidates) {
        if (motionCount >= MIN_MOTIONS) break;
        if (collidesPlaced(c.idx)) continue;
        const seg = segments[c.idx];
        result.push({
          type: "motion",
          segmentIndex: c.idx,
          originalStartTime: seg.start,
          motionDescription: "موشن داعم — عنصر بصري يكمّل الرسالة",
          props: { motionType: "auto" },
          synthetic: true,
        });
        usedSegs.add(c.idx);
        placed.push(footprintOf(c.idx));
        motionCount++;
      }
    }
    console.log(`[Distribution] Motion floor: enforced minimum ${MIN_MOTIONS}, final motion count = ${motionCount}`);
  }

  // Step 4.6: Same floor for broll + split. User reported that AI regeneration
  // returned zero of both — without a floor we end up with a motion-only mix.
  // Skip the floor on tiny videos (< 4 eligible segs) where the math doesn't
  // leave room for 3 non-overlapping overlays.
  const tooShortForVariety = (segments.length - HOOK_SEGMENT_COUNT) < 4;
  const ensureType = (type, min, synthDesc) => {
    if (tooShortForVariety) return;
    let count = result.filter(r => r.type === type).length;
    if (count >= min) return;
    // First try leftover AI proposals of this type
    const remaining = (buckets[type] || []).filter(p => !usedSegs.has(p.segmentIndex));
    for (const p of remaining) {
      if (count >= min) break;
      if (collidesPlaced(p.segmentIndex)) continue;
      result.push(p);
      usedSegs.add(p.segmentIndex);
      placed.push(footprintOf(p.segmentIndex));
      count++;
    }
    // Synthesise on the largest free non-hook segment if still short
    if (count < min) {
      const candidates = [];
      for (let i = HOOK_SEGMENT_COUNT; i < segments.length; i++) {
        if (!usedSegs.has(i)) candidates.push({ idx: i, dur: segDuration(i) });
      }
      candidates.sort((a, b) => b.dur - a.dur);
      for (const c of candidates) {
        if (count >= min) break;
        if (collidesPlaced(c.idx)) continue;
        const seg = segments[c.idx];
        result.push({
          type,
          segmentIndex: c.idx,
          originalStartTime: seg.start,
          motionDescription: synthDesc,
          brollKeywords: "abstract product motion graphic -woman -women -girl -girls -female -child -children -kid -kids -baby -lady",
          props: type === "motion" ? { motionType: "auto" } : undefined,
          synthetic: true,
        });
        usedSegs.add(c.idx);
        placed.push(footprintOf(c.idx));
        count++;
      }
    }
    console.log(`[Distribution] ${type} floor: enforced minimum ${min}, final ${type} count = ${count}`);
  };
  ensureType("broll", MIN_BROLL, "بي رول داعم — لقطة بصرية تكمّل الفكرة");
  ensureType("split", MIN_SPLIT, "سبلت سكرين داعم — لقطة بصرية جنب الكلام");

  // Step 4.7: gap-fill — guarantee coverage across the FULL video. If a stretch
  // longer than GAP_MAX seconds has no overlay (e.g. the AI clustered all its
  // proposals early, leaving the back half bare — the user's "من بعد نص الفيديو
  // ما يظهر شي"), drop one overlay in that gap: prefer a leftover AI proposal that
  // lands there (real keywords), else synthesise a subtle b-roll on the best unused
  // segment. Never stacks (collidesPlaced).
  if (!tooShortForVariety) {
    const eligStart = segOutStart(HOOK_SEGMENT_COUNT);
    const lastIdx = segments.length - 1;
    const eligEnd = (segments[lastIdx]?.outputEnd) ?? (segOutStart(lastIdx) + segDuration(lastIdx));
    const GAP_MAX = 8;
    const fillGap = (gapStart, gapEnd) => {
      // best unused, non-colliding segment whose start sits inside the gap
      let best = -1, bestScore = -Infinity;
      const center = (gapStart + gapEnd) / 2;
      for (let i = HOOK_SEGMENT_COUNT; i < segments.length; i++) {
        if (usedSegs.has(i) || collidesPlaced(i)) continue;
        const s = segOutStart(i);
        if (s < gapStart || s > gapEnd) continue;
        const score = segDuration(i) - Math.abs(s - center) * 0.2; // longer + central wins
        if (score > bestScore) { bestScore = score; best = i; }
      }
      if (best < 0) return false;
      const leftover = valid.find((p) => p.segmentIndex === best && !usedSegs.has(best));
      const seg = segments[best];
      result.push(leftover || {
        type: "broll",
        segmentIndex: best,
        originalStartTime: seg.start,
        motionDescription: "بي رول داعم — لقطة بصرية تملأ الفراغ على طول الفيديو",
        brollKeywords: "abstract subtle motion background -woman -women -girl -girls -female -child -children -kid -kids -baby -lady",
        synthetic: true,
      });
      usedSegs.add(best);
      placed.push(footprintOf(best));
      return true;
    };
    let safety = 0, changed = true;
    while (changed && safety++ < 24) {
      changed = false;
      const occ = placed.slice().sort((a, b) => a.start - b.start);
      let cursor = eligStart;
      const gaps = [];
      for (const o of occ) {
        if (o.start - cursor > GAP_MAX) gaps.push([cursor, o.start]);
        cursor = Math.max(cursor, o.end);
      }
      if (eligEnd - cursor > GAP_MAX) gaps.push([cursor, eligEnd]);
      for (const [gs, ge] of gaps) {
        if (fillGap(gs, ge)) changed = true;
      }
    }
    console.log(`[Distribution] Gap-fill: ${result.length} overlays after coverage pass (GAP_MAX=${GAP_MAX}s)`);
  }

  console.log(
    `[Distribution] Total: ${result.length} proposals on ${totalEligibleDur.toFixed(1)}s eligible (hook=${HOOK_SEGMENT_COUNT} segments excluded, no-overlap enforced)`
  );

  return result;
}

// === Fetch B-Roll from Pexels (المرحلة 13) ===
// User ask: make the returned clip more accurate / semantically expressive.
// Strategy:
//  1) Keep the AI's English keywords as-is (they were produced by a good prompt).
//  2) Drop the `size=medium` filter that was limiting the candidate pool.
//  3) Pull more candidates (6 instead of 3) and score them:
//     - duration between 3-12s wins (matches typical b-roll window)
//     - HD portrait resolution wins
//     - the first candidate from the API wins only as a tiebreaker
//  4) Pick the highest-resolution portrait file for the winning video.
// بند ٣: اختيار Vision مقارن — بدل veto ثنائي لكل صورة على حدة، نعرض كل
// المرشحين دفعة واحدة على Claude Vision مع (جملة الشريحة + موضوع الفيديو)
// ويقيّم كل واحد بدرجتين منفصلتين (مطابقة الجملة + اتساق الموضوع) ويرفض
// صراحة: نساء/بنات/أطفال أو لافتات نصية أجنبية بارزة. الأفضل فوق العتبة يفوز
// — مو أول واحد يعدّي.
async function visionPickCandidates(candidates, { caption, topic }) {
  if (!process.env.ANTHROPIC_API_KEY || !candidates.length) return null;
  try {
    const prompt = `You are choosing the BEST stock-footage clip for one sentence of an Arabic social video. You will see ${candidates.length} thumbnail image(s), numbered in order (Image 1 = the first image).

Video topic: "${topic || "general"}"
Sentence this clip must illustrate: "${caption || ""}"

For EACH image return:
- "sentenceMatch": 0-1 — how well it visually illustrates the sentence's meaning
- "topicMatch": 0-1 — how consistent it is with the overall video topic
- "reject": true|false — true if it shows ANY woman/girl/female face, body or silhouette, ANY child, OR prominent foreign-language text/signage (banners, slogans). Men are allowed.
- "why": very short reason

JSON only, exactly:
{"picks":[{"i":1,"sentenceMatch":0.0,"topicMatch":0.0,"reject":false,"why":""}, ...]}`;
    const text = await claudeVision({
      prompt,
      imageUrls: candidates.map((c) => c.thumbUrl),
      max_tokens: 120 + candidates.length * 80,
      temperature: 0,
    });
    const m = (text || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    if (!Array.isArray(parsed.picks)) return null;
    return parsed.picks;
  } catch (e) {
    // فشل عابر في Vision → نرجع null والمستدعي يكمل بالتقييم النصي فقط.
    console.warn("[visionPickCandidates] failed:", e.message);
    return null;
  }
}

// بند ٣: سجل Pexels المستهلَك عبر المشروع كله — يُقرأ ويُحترم في كل جلب
// (مو batch-only)، ويُكتب في meta.json تحت **قفل المشروع نفسه** الذي تستخدمه
// بقية كتّاب meta (update-headline/update-timeline) + كتابة ذرّية — فلا
// يضيع هدلاين كتبه route آخر أثناء الجلبات المتوازية.
function persistUsedPexelsId(projectId, videoId) {
  return withProjectLock(projectId, async () => {
    try {
      const metaPath = join(process.cwd(), "projects", projectId, "meta.json");
      const meta = JSON.parse(await readFile(metaPath, "utf-8"));
      const used = Array.isArray(meta.usedPexelsIds) ? meta.usedPexelsIds : [];
      if (!used.includes(videoId)) used.push(videoId);
      meta.usedPexelsIds = used.slice(-500);
      await writeJsonAtomic(metaPath, meta);
    } catch {}
  });
}

// === Fetch B-Roll from Pexels (المرحلة 13) ===
// Flow (newest → oldest improvements):
//   0) Bias search with video topic from meta.json (analyzeVideoContext output)
//   1) Strong text exclusions (women/girls/children/models/etc)
//   2) Fetch 10 candidates from Pexels (not 6 — gives Vision enough to filter from)
//   3) Score by duration fit + resolution + rank, take top 5
//   4) Vision-verify each top-5 thumbnail in parallel — veto if hasWomen or
//      relevance to the caption is below 0.55
//   5) Pick the highest combined (Vision×text score) that passed the veto
export async function fetchPexelsBroll(projectId, brollKeywords, opts = {}) {
  const pexelsKey = process.env.PEXELS_API_KEY;
  if (!pexelsKey || !brollKeywords) return null;
  // Anthropic direct is used inside claudeVision via env; we only need to know
  // whether to attempt Vision at all.
  const anthropicKey = process.env.ANTHROPIC_API_KEY;

  const targetSec = typeof opts.targetSec === "number" ? opts.targetSec : 4;
  const captionText = opts.caption || "";

  // بند ٣: تنظيف الاستعلام — Pexels API لا يدعم صيغة النفي (-word)؛ كانت تُعامل
  // كنص عادي وتشوّش النتائج (لقطات "GIRLS POWER" والأطفال). نحذف أي كلمات نفي
  // قادمة من بيانات/برومبتات قديمة. الاستبعاد مسؤولية فحص Vision أدناه.
  brollKeywords = String(brollKeywords || "")
    .split(/\s+/)
    .filter((w) => w && !w.startsWith("-"))
    .join(" ");
  if (!brollKeywords) return null;

  // Bias every search with the video's global topic (if available in meta.json)
  // + سجل اللقطات المستهلكة عبر المشروع (usedPexelsIds — بند ٣).
  let topicBias = "";
  let topic = "";
  const projectUsedIds = new Set();
  try {
    const meta = JSON.parse(await readFile(join(process.cwd(), "projects", projectId, "meta.json"), "utf-8"));
    topicBias = meta?.videoContext?.brollBias || "";
    topic = meta?.videoContext?.topic || "";
    for (const id of (Array.isArray(meta.usedPexelsIds) ? meta.usedPexelsIds : [])) projectUsedIds.add(id);
  } catch {}

  // Compose: [per-sentence keywords] + [topic bias]
  let searchQuery = brollKeywords;
  if (topicBias && !searchQuery.toLowerCase().includes(topicBias.toLowerCase().split(/\s+/)[0] || "")) {
    searchQuery = `${brollKeywords} ${topicBias}`;
  }

  try {
    // بحث مع fallback متدرّج: لو الكلمات المتخصّصة + الاستثناءات الكثيرة + قيد
    // portrait رجعت 0 نتائج، نجرّب كلمات أعمّ (أول 2-3 كلمات) ثم نرخّي قيد
    // الاتجاه. تحسين خالص — يُفعّل فقط عند 0 نتائج (كان يرجع null سابقاً)، فالنمط
    // ai ما يتأثر سلباً، والنمطان الجديدان (كل segment لازم لقطة) يستفيدان كثير.
    const coreWords = (n) => brollKeywords.split(/\s+/).filter(w => w && !w.startsWith("-")).slice(0, n).join(" ");
    const doSearch = async (q, portrait = true) => {
      if (!q) return [];
      const url = "https://api.pexels.com/videos/search?query=" + encodeURIComponent(q) +
        "&per_page=10" + (portrait ? "&orientation=portrait" : "");
      const r = await fetch(url, { headers: { Authorization: pexelsKey } });
      const d = await r.json();
      return d.videos || [];
    };
    let videos = await doSearch(searchQuery, true);
    if (videos.length === 0) {
      console.log(`[Pexels] 0 results for specific query — fallback to core keywords (portrait)`);
      videos = await doSearch(coreWords(3), true);
    }
    if (videos.length === 0) {
      console.log(`[Pexels] still 0 — relaxing orientation (any)`);
      videos = await doSearch(coreWords(2), false);
    }
    const data = { videos };
    if (!data.videos || data.videos.length === 0) return null;

    const pickFile = (v) => {
      const files = v.video_files || [];
      const portraitHi = files.find(f => f.height >= 1080 && (f.width || 0) <= (f.height || 0));
      const portraitMid = files.find(f => f.height >= 720 && (f.width || 0) <= (f.height || 0));
      return portraitHi || portraitMid || files.find(f => f.height >= 720) || files[0];
    };

    // Score + take top 5 for Vision verification
    const scored = data.videos.map((v, idx) => {
      const file = pickFile(v);
      const dur = v.duration || 0;
      const idealLo = 3, idealHi = 12;
      let durScore;
      if (dur >= idealLo && dur <= idealHi) durScore = 100;
      else {
        const gap = dur < idealLo ? idealLo - dur : dur - idealHi;
        durScore = Math.max(0, 100 - gap * 8);
      }
      const resScore = Math.min(20, Math.round(((file?.height || 0) / 1080) * 20));
      const relevanceBias = Math.max(0, 12 - idx * 2);
      const targetBonus = Math.max(0, 30 - Math.abs(dur - targetSec) * 6);
      return { v, file, textScore: durScore + resScore + relevanceBias + targetBonus };
    }).sort((a, b) => b.textScore - a.textScore);

    // بند ٣: منع التكرار عبر المشروع — السجل الدائم (meta.usedPexelsIds) + سجل
    // الدفعة الحالية (opts.excludeVideoIds) معاً، **قبل** فحص Vision حتى لا
    // نقيّم لقطات مستهلكة أصلاً. لو الاستبعاد صفّى كل المرشحين، نرخّيه بدل
    // ما نرجع فاضي.
    const excludeIds = opts.excludeVideoIds instanceof Set ? opts.excludeVideoIds : null;
    const isUsed = (v) => (excludeIds && excludeIds.has(v?.id)) || projectUsedIds.has(v?.id);
    let pool = scored.filter((c) => c.v?.image && !isUsed(c.v));
    if (pool.length === 0) pool = scored.filter((c) => c.v?.image);

    // أفضل ٦ مرشحين نصّياً → فحص Vision مقارن بدفعة واحدة (درجتان: مطابقة
    // الجملة + اتساق الموضوع، ورفض صريح للنساء/الأطفال/اللافتات الأجنبية).
    const topCandidates = pool.slice(0, 6);
    let verified;
    const picks = (anthropicKey && topCandidates.length > 0)
      ? await visionPickCandidates(topCandidates.map((c) => ({ thumbUrl: c.v.image })), { caption: captionText, topic })
      : null;
    if (picks) {
      verified = topCandidates.map((c, i) => {
        const p = picks.find((x) => Number(x.i) === i + 1) || {};
        const sentenceMatch = typeof p.sentenceMatch === "number" ? p.sentenceMatch : 0.5;
        const topicMatch = typeof p.topicMatch === "number" ? p.topicMatch : 0.5;
        return { ...c, vision: { reject: !!p.reject, relevance: sentenceMatch * 0.6 + topicMatch * 0.4, why: p.why || "" } };
      });
    } else {
      // Vision غير متاح/فشل → تقييم نصي فقط (أفضل جهد، بلا رفض بصري).
      verified = topCandidates.map((c) => ({ ...c, vision: { reject: false, relevance: 0.5, skip: true } }));
    }

    // العتبة: أفضل مرشح غير مرفوض وفوق 0.5 يفوز — مو أول واحد يعدّي.
    // لو ما فيه ناجح فوق العتبة نرجع null حتى يجرّب المستدعي الاستعلام البديل
    // (altKeywords) قبل أي fallback عام.
    const VISION_THRESHOLD = 0.5;
    const ranked = verified
      .filter((c) => !c.vision.reject)
      .map((c) => ({ ...c, finalScore: (c.vision.relevance * 100) + c.textScore * 0.2 }))
      .sort((a, b) => b.finalScore - a.finalScore);
    const best = ranked.find((c) => c.vision.skip || c.vision.relevance >= VISION_THRESHOLD) || null;
    if (!best || !best.file?.link) {
      console.warn("[Pexels] no candidate passed comparative vision for query:", searchQuery.slice(0, 80));
      return null;
    }
    if (excludeIds && best.v?.id) excludeIds.add(best.v.id);
    if (best.v?.id) { projectUsedIds.add(best.v.id); persistUsedPexelsId(projectId, best.v.id); }

    const video = best.v;
    const videoFile = best.file;

    const downloadRes = await fetch(videoFile.link);
    if (!downloadRes.ok) throw new Error("Failed to download video");

    const filename = "broll_" + video.id + ".mp4";
    const outputPath = join(process.cwd(), "projects", projectId, filename);
    await pipeline(downloadRes.body, createWriteStream(outputPath));

    if (video.image) {
      try {
        const thumbRes = await fetch(video.image);
        const thumbPath = join(process.cwd(), "projects", projectId, "thumb_" + video.id + ".jpg");
        await pipeline(thumbRes.body, createWriteStream(thumbPath));
      } catch(e) { /* thumbnail is optional */ }
    }

    return {
      filename,
      videoId: video.id,
      thumbnail: video.image || null,
      visionScore: best.vision?.relevance ?? null,
    };
  } catch (err) {
    console.error("Pexels fetch error:", err);
  }
  return null;
}

function cleanTypeScriptFromCode(code) {
  let cleaned = code;
  // Remove ALL import statements
  cleaned = cleaned.replace(/import\s+.*?from\s+['"].*?['"];?\s*\n?/g, '');
  cleaned = cleaned.replace(/import\s*\{[^}]*\}\s*from\s*['"].*?['"];?\s*\n?/g, '');
  cleaned = cleaned.replace(/import\s+\*\s+as\s+\w+\s+from\s+['"].*?['"];?\s*\n?/g, '');
  // Remove export statements
  cleaned = cleaned.replace(/export\s+default\s+/g, '');
  cleaned = cleaned.replace(/export\s*\{[^}]*\};?\s*\n?/g, '');
  cleaned = cleaned.replace(/export\s+/g, '');
  // Remove React.FC and similar
  cleaned = cleaned.replace(/:\s*React\.FC(<[^>]*>)?\s*/g, ' ');
  cleaned = cleaned.replace(/:\s*React\.CSSProperties/g, '');
  cleaned = cleaned.replace(/:\s*React\.ReactNode/g, '');
  // Remove TypeScript type annotations on variables
  cleaned = cleaned.replace(/:\s*number(\s*[;,=)\]}])/g, '$1');
  cleaned = cleaned.replace(/:\s*string(\s*[;,=)\]}])/g, '$1');
  cleaned = cleaned.replace(/:\s*boolean(\s*[;,=)\]}])/g, '$1');
  cleaned = cleaned.replace(/:\s*any(\s*[;,=)\]}])/g, '$1');
  cleaned = cleaned.replace(/:\s*void(\s*[;,=)\]}])/g, '$1');
  // Remove array/generic type annotations
  cleaned = cleaned.replace(/:\s*\w+\[\](\s*[;,=)\]}])/g, '$1');
  cleaned = cleaned.replace(/:\s*Array<[^>]+>(\s*[;,=)\]}])/g, '$1');
  cleaned = cleaned.replace(/<[A-Z]\w*(\s*,\s*[A-Z]\w*)*>\s*(?=\()/g, '');
  // Remove interface and type declarations
  cleaned = cleaned.replace(/interface\s+\w+\s*\{[^}]*\}\s*;?\n?/g, '');
  cleaned = cleaned.replace(/type\s+\w+\s*=\s*[^;]+;\s*\n?/g, '');
  // Remove "as" assertions
  cleaned = cleaned.replace(/\s+as\s+\w+(\[\])?\s*/g, ' ');
  // Remove return type annotations
  cleaned = cleaned.replace(/\)\s*:\s*JSX\.Element\s*\{/g, ') {');
  cleaned = cleaned.replace(/\)\s*:\s*React\.ReactElement\s*\{/g, ') {');
  cleaned = cleaned.replace(/\)\s*:\s*React\.ReactNode\s*\{/g, ') {');
  // Remove parameter type annotations
  cleaned = cleaned.replace(/\((\w+)\s*:\s*\w+\)/g, '($1)');
  cleaned = cleaned.replace(/\((\w+)\s*:\s*\w+,\s*(\w+)\s*:\s*\w+\)/g, '($1, $2)');
  return cleaned;
}

// === Generate Motion Code (المرحلة 12B) ===
export async function generateMotionCode(projectId, motionProposals) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const projectDir = join(process.cwd(), "projects", projectId);

  if (!apiKey || !motionProposals || motionProposals.length === 0) return [];

  // Load segments for originalStartTime mapping
  let segmentsData = [];
  try {
    const segFile = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8"));
    segmentsData = segFile.segments || [];
  } catch(e) {}

  // Track Pexels video IDs consumed in THIS batch so duplicate keywords
  // (e.g. two segments both about "coffee") get different clips instead of
  // the same top-ranked winner twice.
  const batchUsedPexelsIds = new Set();

  // Process all proposals in PARALLEL — each is fully independent (different files, different segs).
  // Old: sequential `for` loop = N proposals × 15-20s/each → minutes of waiting.
  // New: Promise.all = all run concurrently → bounded by the slowest single call (~20s).
  const processProposal = async (proposal) => {
   try {
    if (proposal.type === "broll" || proposal.type === "split") {
      const tag = proposal.type === "split" ? "Split" : "BRoll";
      console.log(`[${tag}] Fetching from Pexels:`, proposal.brollKeywords || proposal.motionDescription);
      let brollFile = null;

      // Auto-fetch from Pexels during pipeline — pass caption text so Vision
      // verification has real context (not just the short keyword list).
      if (proposal.brollKeywords) {
        try {
          // For a CHUNK (sub-split), the relevant context is the chunk's own text
          // (proposal.motionDescription), not the whole segment — so Pexels Vision
          // matches the few seconds this clip covers.
          const captionText = proposal.chunkCount > 1
            ? (proposal.motionDescription || segmentsData[proposal.segmentIndex]?.text || "")
            : (segmentsData[proposal.segmentIndex]?.text || proposal.motionDescription || "");
          // بند ٣: الاستعلام الأساسي ثم البديل (زاوية بصرية ثانية) قبل أي fallback عام.
          let result = await fetchPexelsBroll(projectId, proposal.brollKeywords, { caption: captionText, excludeVideoIds: batchUsedPexelsIds });
          if (!result && proposal.altKeywords) {
            console.log(`[${tag}] primary query failed → trying altKeywords:`, proposal.altKeywords);
            result = await fetchPexelsBroll(projectId, proposal.altKeywords, { caption: captionText, excludeVideoIds: batchUsedPexelsIds });
          }
          if (result && result.filename) {
            brollFile = result.filename;
            console.log(`[${tag}] Pexels downloaded:`, brollFile, result.visionScore ? `(vision=${result.visionScore.toFixed(2)})` : "");
          }
        } catch(e) { console.error(`[${tag}] Pexels error:`, e.message); }
      }

      // A CHUNK carries chunkIndex/chunkCount (one of N clips inside a long
      // segment). computeOverlayPlan splits the segment's CURRENT output window
      // into chunkCount equal parts at render+preview time — so the clip always
      // tracks its segment, never overruns it, and preview === render even after
      // the user edits the timeline. Plain (whole-segment) splits keep old shape.
      const isChunk = proposal.chunkCount > 1;
      return {
        type: proposal.type, // "broll" or "split"
        filename: brollFile,
        thumbnail: null,
        segmentIndex: proposal.segmentIndex,
        originalStartTime: segmentsData[proposal.segmentIndex]?.start || 0,
        ...(isChunk ? { chunkIndex: proposal.chunkIndex, chunkCount: proposal.chunkCount } : {}),
        brollKeywords: proposal.brollKeywords || "",
        motionDescription: proposal.motionDescription || "",
        aiGenerated: !!brollFile,
        needsGeneration: !brollFile,
      };
    }

    if (proposal.type !== "motion" || !proposal.motionDescription) return null;

    // Generate motion props — per REMOTION-MOTION-GUIDE.md rules
    const hintLine = proposal.motionType
      ? `\n**تلميح: المرحلة السابقة اقترحت motionType="${proposal.motionType}" — استخدمه إذا كان مناسباً للفكرة، أو غيّره لنوع أفضل.**`
      : "";

    const prompt = `أنت مصمم موشن جرافكس خبير لفيديوهات سوشل ميديا عمودية (1080x1920).

الفكرة المطلوبة: ${proposal.motionDescription}${hintLine}

**قواعد التصميم (إلزامية — من الدليل):**
- "نص على خلفية" = مرفوض! لازم الموشن يوصّل معنى بصرياً
- النصوص 100px كحد أدنى — تملأ عرض الشاشة
- المحتوى متوسط عمودياً بالمنطقة الآمنة (300-1400px)
- حركة النصوص: Easing.out(Easing.exp) على 2.5 ثانية + stagger 0.4s
- الألوان: خلفية داكنة → نص أبيض + هايلايت ذهبي #c9a04e | خلفية فاتحة → نص داكن + هايلايت ذهبي

**الأنواع المتاحة + Props (اختر من هذه القائمة فقط):**

| motionType | Props المطلوبة |
|---|---|
| counter | target: number, suffix: "%" أو "+", label: string |
| gauge | percentage: number, label: string |
| progress_bar | percentage: number, label: string |
| list | items: string[], icon: emoji |
| comparison | leftTitle, rightTitle, leftItems: string[], rightItems: string[] |
| scale_compare | leftLabel: string, rightLabel: string, winner: "left" أو "right" |
| big_word | word: string, subtext: string, **imageUrl أو imageSearch إلزامي** |
| quote | text: string, source: string, **imageUrl أو imageSearch إلزامي** |
| warning | text: string, subtext: string, **imageUrl أو imageSearch إلزامي** |
| badge | mainText: string (كلمة قصيرة), subText: string, **imageUrl أو imageSearch إلزامي** |
| kinetic | words: [{text: string, highlight: boolean}] |
| typewriter | text: string |
| timeline | timelineItems: [{year: string, text: string}], sideImageUrl: string (اختياري — URL صورة طولية على اليسار) |
| reveal_text | lines: [{text: string, highlight: boolean}] |
| media | mediaUrl: string (URL صورة/لوقو من Google أو Pexels), mediaType: "image", label: string, subLabel: string |
| phase | phases: [{text: string, highlight: boolean}] — عبارات تتبدل على نفس الخلفية |

**⚠️ عنصر بصري (إلزامي لكل موشن — واحد من الخيارات):**
كل موشن لازم يكون فيه عنصر بصري يوصّل المعنى. اختر واحد:

1. **imageUrl** — URL مباشر لأيقونة/لوقو (Wikipedia أو CDN معروف):
   - تطبيق يوتيوب → "https://upload.wikimedia.org/wikipedia/commons/thumb/0/09/YouTube_full-color_icon_%282017%29.svg/200px-YouTube_full-color_icon_%282017%29.svg.png"
   - تويتر/X → "https://upload.wikimedia.org/wikipedia/commons/thumb/6/6f/Logo_of_Twitter.svg/200px-Logo_of_Twitter.svg.png"
   - تيليجرام → "https://upload.wikimedia.org/wikipedia/commons/thumb/8/82/Telegram_logo.svg/200px-Telegram_logo.svg.png"
   - واتساب → "https://upload.wikimedia.org/wikipedia/commons/thumb/6/6b/WhatsApp.svg/200px-WhatsApp.svg.png"

2. **imageSearch** — كلمات بحث بالإنجليزية لجلب صورة من Pexels:
   - "تحدث عن القهوة" → imageSearch: "coffee cup espresso"
   - "تحدث عن الصحة" → imageSearch: "healthy food vegetables"
   - "تحدث عن التقنية" → imageSearch: "laptop technology desk"
   - كلمات إيجابية فقط — لا تضف كلمات نفي (الاستبعاد يتم بفحص بصري تلقائي)

3. إذا ما لقيت شي مناسب (نادر) → لا تضيف أي واحد فيهم

**⛔ ممنوع منعاً باتاً:**
- لا تجلب صور منتجات/خدمات يبيعها المتكلم — إذا يتكلم عن منتجه الخاص استخدم أيقونة مجردة (chart, trophy, rocket) مو صورة المنتج نفسه
- الصور فقط لتوضيح المفاهيم العامة (قهوة، تقنية، صحة) مو لعرض منتجات محددة

**أمثلة:**
- "٩٠٪ من الناس" → {"motionType":"counter","target":90,"suffix":"%","label":"من الناس","bgSeed":0,"imageSearch":"statistics chart data"}
- "٣ أشياء لازم تعرفها" → {"motionType":"list","items":["الأول","الثاني","الثالث"],"icon":"◆","bgSeed":1,"imageSearch":"checklist notebook"}
- "القراءة أحسن من السوشال" → {"motionType":"scale_compare","leftLabel":"القراءة","rightLabel":"السوشال","winner":"left","bgSeed":2,"imageSearch":"book reading"}
- "كنت أأجل الحين صرت أنجز" → {"motionType":"scale_compare","leftLabel":"التأجيل","rightLabel":"الإنجاز","winner":"right","bgSeed":3,"imageSearch":"productivity success"}
- "بدأت ٢٠٢٠ ووصلت اليوم" → {"motionType":"timeline","timelineItems":[{"year":"٢٠٢٠","text":"البداية"},{"year":"٢٠٢٤","text":"الهدف"}],"bgSeed":4}
- "السر اللي ما يقولونه" → {"motionType":"reveal_text","lines":[{"text":"السر","highlight":false},{"text":"اللي ما يقولونه","highlight":true}],"bgSeed":5,"imageSearch":"secret mystery lock"}
- "جرّب تطبيق تيليجرام" → {"motionType":"big_word","word":"تيليجرام","subtext":"تطبيق المراسلة","bgSeed":6,"imageUrl":"https://upload.wikimedia.org/wikipedia/commons/thumb/8/82/Telegram_logo.svg/200px-Telegram_logo.svg.png"}
- "انتبه من هذا الخطأ" → {"motionType":"warning","text":"خطأ شائع","subtext":"انتبه لهذه النقطة","bgSeed":0,"imageSearch":"warning danger alert sign"}
- "حصلنا على شهادة الجودة" → {"motionType":"badge","mainText":"معتمد","subText":"شهادة الجودة","bgSeed":1,"imageSearch":"certified stamp quality award"}

**مشترك:** bgSeed (0-6), motionType (مطلوب), imageUrl أو imageSearch (إلزامي — واحد منهم على الأقل)

**⚠️ قواعد صارمة:**
1. JSON واحد مسطح — بدون مصفوفات متداخلة
2. motionType مطلوب دائماً ومن القائمة أعلاه فقط
3. النصوص **مختصرة** — 3-5 كلمات لكل عنصر، مو نسخ كلام المتكلم
4. max 3 عناصر في items/words/lines — الموبايل شاشة صغيرة
5. bgSeed رقم من 0 لـ 6 — نوّع بين الأرقام عشان كل موشن يكون على خلفية مختلفة
6. iconUrl اختياري — أضفه فقط إذا الموشن يتكلم عن تطبيق/منتج/خدمة معروفة لها لوقو`;

    const result = await callClaude(apiKey, prompt, true);

    // Fallback: Ensure it is a valid object
    let motionData = result;
    if (typeof result !== "object") {
        try { motionData = JSON.parse(result); } catch(e) { motionData = { lines: [{ text: proposal.motionDescription }] }; }
    }

    // === AUTO-FETCH visual elements: imageUrl or imageSearch ===
    // If AI provided a direct imageUrl (Wikipedia/CDN logo), download it
    // If AI provided imageSearch (Pexels query), search and download
    let localImageFile = null;

    if (motionData.imageUrl) {
      console.log("[Motion] Downloading image from URL:", motionData.imageUrl);
      try {
        const imgFilename = `motion_visual_${proposal.segmentIndex}_${Date.now()}.png`;
        const imgPath = join(process.cwd(), "projects", projectId, imgFilename);
        const dlRes = await fetch(motionData.imageUrl);
        if (dlRes.ok) {
          await pipeline(dlRes.body, createWriteStream(imgPath));
          localImageFile = imgFilename;
          console.log("[Motion] Downloaded visual:", imgFilename);
        }
      } catch(e) { console.error("[Motion] Image URL download error:", e.message); }
    }

    if (!localImageFile && motionData.imageSearch) {
      console.log("[Motion] Searching Pexels for:", motionData.imageSearch);
      try {
        const pexelsKey = process.env.PEXELS_API_KEY;
        if (pexelsKey) {
          const searchQ = encodeURIComponent(motionData.imageSearch);
          const imgRes = await fetch(
            `https://api.pexels.com/v1/search?query=${searchQ}&per_page=3&size=small`,
            { headers: { Authorization: pexelsKey } }
          );
          const imgData = await imgRes.json();
          if (imgData.photos && imgData.photos.length > 0) {
            const photo = imgData.photos[0];
            const imgUrl = photo.src.medium || photo.src.small;
            const imgFilename = `motion_visual_${proposal.segmentIndex}_${photo.id}.jpg`;
            const imgPath = join(process.cwd(), "projects", projectId, imgFilename);
            const dlRes = await fetch(imgUrl);
            if (dlRes.ok) {
              await pipeline(dlRes.body, createWriteStream(imgPath));
              localImageFile = imgFilename;
              console.log("[Motion] Downloaded Pexels visual:", imgFilename);
            }
          }
        }
      } catch(e) { console.error("[Motion] Pexels image search error:", e.message); }
    }

    // Also handle legacy circleImage
    if (!localImageFile && motionData.showCircle && motionData.circleImageSearch) {
      try {
        const pexelsKey = process.env.PEXELS_API_KEY;
        if (pexelsKey) {
          const searchQ = encodeURIComponent(motionData.circleImageSearch);
          const imgRes = await fetch(`https://api.pexels.com/v1/search?query=${searchQ}&per_page=3&size=small`, { headers: { Authorization: pexelsKey } });
          const imgData = await imgRes.json();
          if (imgData.photos?.[0]) {
            const photo = imgData.photos[0];
            const imgFilename = `motion_img_${photo.id}.jpg`;
            const imgPath = join(process.cwd(), "projects", projectId, imgFilename);
            const dlRes = await fetch(photo.src.medium || photo.src.small);
            if (dlRes.ok) { await pipeline(dlRes.body, createWriteStream(imgPath)); localImageFile = imgFilename; }
          }
        }
      } catch(e) {}
    }

    // Set the local image path in props — this is what Remotion will use
    if (localImageFile) {
      motionData.imageUrl = localImageFile;  // relative path within project dir
    } else {
      delete motionData.imageUrl; // don't pass broken URLs to Remotion
    }

    return {
      type: "motion",
      props: motionData,
      segmentIndex: proposal.segmentIndex,
      originalStartTime: segmentsData[proposal.segmentIndex]?.start || 0,
      motionDescription: proposal.motionDescription,
      soundEffect: proposal.soundEffect || "whoosh",
    };
   } catch(proposalErr) {
    console.error(`[Motion] Error processing proposal (seg ${proposal.segmentIndex}):`, proposalErr.message);
    return null;
   }
  };

  // Run all proposals concurrently — each is independent (different files, different segs).
  const results = await Promise.all(motionProposals.map(processProposal));
  // Filter nulls (skipped / errored proposals) and preserve original chronological order.
  const generatedCodes = results.filter(Boolean);

  // Fallback for split-broll coverage: a split whose Pexels fetch failed (all
  // candidates vetoed / 0 results) has filename=null → computeOverlayPlan drops
  // it → a GAP where the speaker fills the screen. Give it the nearest succeeded
  // split's clip. A repeated clip on one rare segment beats a hole — and keeps
  // preview == render (both read this same file). Plain b-roll is left as-is.
  {
    const okSplits = generatedCodes.filter((c) => c.type === "split" && c.filename);
    if (okSplits.length) {
      for (const c of generatedCodes) {
        if (c.type === "split" && !c.filename) {
          let best = okSplits[0], bd = Infinity;
          for (const o of okSplits) {
            const d = Math.abs((o.segmentIndex ?? 0) - (c.segmentIndex ?? 0));
            if (d < bd) { bd = d; best = o; }
          }
          c.filename = best.filename;
          c.aiGenerated = false;
          c.needsGeneration = false;
          c.fallbackFromSeg = best.segmentIndex;
          console.log(`[Split] seg ${c.segmentIndex} fetch failed → reused clip from seg ${best.segmentIndex} (no gap)`);
        }
      }
    }
  }

  // Single atomic flush — safe now that all concurrent writes finished before this line.
  await writeFile(join(projectDir, "motion_codes.json"), JSON.stringify(generatedCodes, null, 2));
  console.log(`[Motion] Final save: ${generatedCodes.length} codes (${generatedCodes.map((c) => c.type).join(", ")})`);

  return generatedCodes;
}
