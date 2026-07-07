/**
 * AI Agent endpoint — uses Anthropic SDK directly with tool-use.
 *
 * Why this exists separately from /api/project/ai-command:
 *   - Tool-use is dramatically more reliable on Anthropic direct vs OpenRouter.
 *   - Prompt caching (90% cost reduction on the system prompt) only works
 *     reliably with Anthropic direct.
 *   - This endpoint executes a real agentic loop: it can call multiple tools
 *     in sequence, react to results, and decide what to do next — instead of
 *     just hoping the model emits well-formed JSON in a free-text response.
 *
 * Architecture: The "tools" defined here don't actually mutate state on the
 * server. They emit *intents* (the same `action` shape that the existing
 * client-side executor in editor/[id]/page.js already understands). The agent
 * loop only runs server-side until the model decides it's done; the resulting
 * intents stream back to the client, which executes them with optimistic UI.
 *
 * This means we get true tool-use at the model layer without rewriting all
 * 30+ client-side action handlers.
 */

import { readFile } from "fs/promises";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import Anthropic from "@anthropic-ai/sdk";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Fallback env reader — for some reason Next.js 16 sometimes fails to expose
// newer keys appended to .env.local mid-session. We parse the file directly
// as a belt-and-braces check before erroring out.
function getEnvFromFile(key) {
  try {
    const envPath = join(process.cwd(), ".env.local");
    if (!existsSync(envPath)) return null;
    const content = readFileSync(envPath, "utf-8");
    for (const line of content.split("\n")) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
      if (m && m[1] === key) return m[2].replace(/^["']|["']$/g, "").trim();
    }
  } catch {}
  return null;
}

// === Tool definitions (Anthropic format) ===
// Each tool maps to one of the existing client-side `action` types.
const TOOLS = [
  {
    name: "set_segment_status",
    description: "إبقاء أو حذف مقطع من الفيديو. استعمل لما المستخدم يقول 'احذف المقطع X' أو 'رجّع المقطع Y'.",
    input_schema: {
      type: "object",
      properties: {
        segmentId: { type: "string", description: "معرف المقطع (id)" },
        status: { type: "string", enum: ["keep", "remove"], description: "keep لإبقائه، remove لحذفه" },
      },
      required: ["segmentId", "status"],
    },
  },
  {
    name: "split_at_time",
    description: "قص الفيديو عند ثانية معينة. ينتج مقطعين منفصلين عند هذه النقطة.",
    input_schema: {
      type: "object",
      properties: {
        time: { type: "number", description: "الوقت بالثواني (من الفيديو الأصلي)" },
      },
      required: ["time"],
    },
  },
  {
    name: "seek_to",
    description: "انتقال مؤشر التشغيل إلى ثانية معينة.",
    input_schema: {
      type: "object",
      properties: { time: { type: "number" } },
      required: ["time"],
    },
  },
  {
    name: "add_motion",
    description: "إضافة موشن جرافيكس على مقطع. الأنواع: counter, gauge, list, warning, big_word, scale_compare, comparison, glass_card, quote, timeline, before_after, typewriter, reveal_text, kinetic, media, phase, badge, progress_bar.",
    input_schema: {
      type: "object",
      properties: {
        segmentIndex: { type: "number" },
        motionType: { type: "string" },
        motionDescription: { type: "string", description: "وصف الفكرة بالعربية" },
      },
      required: ["segmentIndex", "motionType", "motionDescription"],
    },
  },
  {
    name: "add_broll",
    description: "إضافة لقطة بي رول من Pexels على مقطع. الكلمات المفتاحية بالإنجليزية. ملاحظة: الهوك (الجملتان الأولى والثانية) لا يجوز إضافة بي رول عليه.",
    input_schema: {
      type: "object",
      properties: {
        segmentIndex: { type: "number" },
        time: { type: "number", description: "الوقت بالثواني لموضع اللقطة (ضمن نطاق المقطع المعروض في القائمة). **حدّده دائماً** للّحظة الدقيقة المقصودة — خصوصاً لو المقطع طويل ويغطّي عدة أفكار. بدونه اللقطة تروح لبداية المقطع (الهوك) وتطلع بالمكان الغلط." },
        brollKeywords: { type: "string", description: "كلمات بحث Pexels بالإنجليزية: 2-4 كلمات تصف **مشهداً ملموساً قابلاً للتصوير** مشتقاً من نية المستخدم + معنى الجملة + موضوع الفيديو (مو ترجمة حرفية لكلام المستخدم). كلمات إيجابية فقط — ممنوع كلمات النفي مثل -woman (الاستبعاد يتم بفحص بصري تلقائي). مثال: 'coffee cup brewing'" },
        type: { type: "string", enum: ["broll", "split"], description: "broll = ملء الشاشة، split = سبلت سكرين" },
      },
      required: ["segmentIndex", "brollKeywords", "time"],
    },
  },
  {
    name: "add_image",
    description: "إضافة صورة لشخصية معروفة، تطبيق، شركة، علامة تجارية، أو معلم/مكان عام. تُجلب من ويكيبيديا (مجاناً) أو Pexels Photos. استعملها بدل add_broll عندما يذكر الفيديو اسم شخص حقيقي أو منتج مشهور (مثل: 'ستيف جوبز'، 'سناب شات'، 'تسلا'، 'برج خليفة'). البحث يدعم العربي والإنجليزي. ملاحظة: الهوك (segmentIndex 0 و 1) ممنوع.",
    input_schema: {
      type: "object",
      properties: {
        segmentIndex: { type: "number", description: "رقم المقطع — يجب يكون 2 أو أكبر" },
        time: { type: "number", description: "الوقت بالثواني لموضع الصورة (ضمن نطاق المقطع المعروض). **حدّده دائماً** للّحظة الدقيقة المقصودة — بدونه الصورة تروح لبداية المقطع وتطلع بالمكان الغلط." },
        query: { type: "string", description: "اسم الشخصية / التطبيق / العلامة بالعربي أو الإنجليزي. مثال: 'Steve Jobs'، 'سناب شات'، 'iPhone 15'، 'Apple logo'" },
        type: { type: "string", enum: ["broll", "split"], description: "broll = ملء الشاشة، split = سبلت سكرين (المتحدث فوق + الصورة تحت)" },
      },
      required: ["segmentIndex", "query", "time"],
    },
  },
  {
    name: "remove_motion",
    description: "حذف عنصر موشن أو بي رول من الفيديو.",
    input_schema: {
      type: "object",
      properties: { motionIndex: { type: "number" } },
      required: ["motionIndex"],
    },
  },
  {
    name: "replace_broll",
    description: "استبدال لقطة بي رول موجودة بلقطة جديدة من Pexels في نفس المكان (بدون حذف أي شي ثاني). استعملها عندما يحدّد المستخدم بي رول ويطلب 'غيّرها / بدّلها / لقطة ثانية'. مرّر وقت اللقطة المحدّدة + كلمات مفتاحية إنجليزية للبديل.",
    input_schema: {
      type: "object",
      properties: {
        time: { type: "number", description: "وقت اللقطة المحدّدة بالثواني (من المقطع المحدّد)" },
        keywords: { type: "string", description: "كلمات بحث إنجليزية للقطة البديلة: 2-4 كلمات لمشهد ملموس قابل للتصوير، مشتق من **نية المستخدم + سياق الجملة + موضوع الفيديو** — مو ترجمة حرفية لكلامه. كلمات إيجابية فقط (ممنوع كلمات النفي)." },
      },
      required: ["time", "keywords"],
    },
  },
  {
    name: "regenerate_motion",
    description: "إعادة توليد موشن محدّد من جديد (يعيد اختيار القالب والتصميم لنفس المكان). استعملها عندما يحدّد المستخدم موشن ويطلب 'غيّره / أعد توليده / سوّه من جديد' بدون تعديل كلمات بعينها. مرّر وقت الموشن المحدّد، واختيارياً وصفاً جديداً للفكرة.",
    input_schema: {
      type: "object",
      properties: {
        time: { type: "number", description: "وقت الموشن المحدّد بالثواني (من وسم [المقطع المحدّد])" },
        newDescription: { type: "string", description: "وصف جديد للفكرة بالعربية (اختياري — لو المستخدم طلب تغيير الفكرة)" },
      },
      required: ["time"],
    },
  },
  {
    name: "set_caption_style",
    description: "تغيير ستايل الكابشن. الخيارات: netflix, creator, wordbyword.",
    input_schema: {
      type: "object",
      properties: { value: { type: "string", enum: ["netflix", "creator", "wordbyword"] } },
      required: ["value"],
    },
  },
  {
    name: "set_headline_style",
    description: "تغيير ستايل العنوان. الخيارات: dark, white, yellow.",
    input_schema: {
      type: "object",
      properties: { value: { type: "string", enum: ["dark", "white", "yellow"] } },
      required: ["value"],
    },
  },
  {
    name: "set_headline",
    description: "تعديل نص العنوان (Headline) في الأعلى.",
    input_schema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
  {
    name: "set_font",
    description: "تغيير الخط للكابشن والعنوان. الخيارات: ibm-plex, cairo, tajawal, almarai, rubik, noto-arabic, amiri, lateef, reem-kufi, markazi.",
    input_schema: {
      type: "object",
      properties: { fontId: { type: "string", enum: ["ibm-plex", "cairo", "tajawal", "almarai", "rubik", "noto-arabic", "amiri", "lateef", "reem-kufi", "markazi"] } },
      required: ["fontId"],
    },
  },
  {
    name: "remove_gaps",
    description: "احذف السكتات/الفراغات — سواء بين الجمل أو **داخل الكلبات الخضراء (المبقاة) نفسها** (سكوت المتحدث وسط الكلام) — بحيث لا يبقى صمت أطول من 0.2 ثانية. يقصّ الكلام حول كل سكتة ويزيلها. استعمله عند طلب المستخدم 'احذف الفراغات/السكتات' أو 'قرّب الجمل' أو 'شيل السكتات اللي داخل المقاطع'. **نعم تقدر تحذف السكتات داخل الكلبات الخضراء — استعمل هذه الأداة.**",
    input_schema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "edit_motion_text",
    description: "عدّل الكلمات المكتوبة داخل موشن (نص القالب). استعمله لما يكون فيه موشن محدّد والمستخدم يطلب تغيير كلامه — مثل «عدّل الكلمة الفلانية لكذا» أو «خلي النص يقول كذا». مرّر time = بداية الموشن المحدّد (من وسم [المقطع المحدّد]). إما find+replace لتبديل كلمة واحدة، أو newText لاستبدال النص كامل.",
    input_schema: {
      type: "object",
      properties: {
        time: { type: "number", description: "بداية الموشن المحدّد بالثواني (من وسم المقطع المحدّد)" },
        find: { type: "string", description: "الكلمة المراد استبدالها (اختياري مع replace)" },
        replace: { type: "string", description: "الكلمة الجديدة بدلاً من find" },
        newText: { type: "string", description: "نص كامل جديد يستبدل كل كلمات الموشن (بديل عن find/replace)" },
      },
      required: ["time"],
    },
  },
  {
    name: "enable_hook",
    description: "تفعيل الهوك (هدلاين + كابشن افتتاحي) على مشروع سبلت/بيرول بلا هوك. يولّد هدلاين تلقائياً ويظهر الهوك فوراً بالمعاينة والرندر. استعملها لما يطلب المستخدم 'أضف هوك' في مشروع من هذه الأنماط.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "send_message",
    description: "أرسل رسالة نصية للمستخدم لتشرح ما فعلت أو تطلب توضيحاً. استعمل لما تنتهي من تنفيذ كل الأدوات.",
    input_schema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
];

// Map tool name → client action type (existing executor schema)
const TOOL_TO_ACTION = {
  set_segment_status: (input) => ({ type: "set_type", segmentId: input.segmentId, value: input.status }),
  split_at_time: (input) => ({ type: "split", time: input.time }),
  seek_to: (input) => ({ type: "seek", time: input.time }),
  add_motion: (input) => ({ type: "add_motion", segmentIndex: input.segmentIndex, motionType: input.motionType, description: input.motionDescription }),
  add_broll: (input) => ({ type: "add_broll_pexels", segmentIndex: input.segmentIndex, time: input.time, brollKeywords: input.brollKeywords, brollType: input.type || "broll" }),
  add_image: (input) => ({ type: "add_image", segmentIndex: input.segmentIndex, time: input.time, query: input.query, brollType: input.type || "broll" }),
  remove_motion: (input) => ({ type: "remove_motion", motionIndex: input.motionIndex }),
  replace_broll: (input) => ({ type: "replace_broll", time: input.time, keywords: input.keywords }),
  regenerate_motion: (input) => ({ type: "regenerate_motion", time: input.time, newDescription: input.newDescription }),
  set_caption_style: (input) => ({ type: "set_caption_style", value: input.value }),
  set_headline_style: (input) => ({ type: "set_headline_style", value: input.value }),
  set_headline: (input) => ({ type: "set_headline", text: input.text }),
  set_font: (input) => ({ type: "set_font", fontId: input.fontId }),
  edit_motion_text: (input) => ({ type: "edit_motion_text", time: input.time, find: input.find, replace: input.replace, newText: input.newText }),
  remove_gaps: () => ({ type: "remove_gaps" }),
  enable_hook: () => ({ type: "enable_hook" }),
  send_message: (input) => ({ type: "message", text: input.text }),
};

const SYSTEM_PROMPT = `أنت "وكيل المونتاج" — مساعد ذكي مخصص لتحرير الفيديو في موقع مونتاج عربي.

## مبادئك:
1. **استعمل الأدوات** — كل تغيير يتم عبر استدعاء tool المناسب. لا تكتب JSON يدوياً.
2. **متعدد الخطوات** — لو الطلب فيه أكثر من تغيير، استدعِ كل الأدوات المطلوبة بالتوازي أو بالتسلسل.
3. **سؤال للتوضيح فقط لو لازم** — لو الطلب واضح، نفّذ مباشرة. لو غامض جداً، اسأل بـ send_message.
4. **القاعدة الذهبية للهوك** — لا تضيف موشن أو بي رول على المقاطع الأولى (segmentIndex 0 و 1). تظل نظيفة.
5. **استعمل send_message في الآخر** — بعد كل الأدوات، أرسل رسالة قصيرة بالعربية تلخّص ما فعلت.
6. **⛔ لا نساء، لا بنات، لا أطفال** — الاستبعاد يتم تلقائياً بفحص بصري (Vision) بعد البحث. **لا تضف كلمات نفي** مثل "-woman" للاستعلام — Pexels لا يدعمها وتشوّش النتائج. اكتب كلمات إيجابية فقط، ولو احتجت أشخاصاً فضّل "man / male hands" صراحة.

## ⛔ قواعد ممنوعة (لا تنتهكها أبداً):

### 1. ممنوع رسالة "ما قدرت أحلل"
لا تكتب أبداً عبارات من نوع "ما قدرت أحلل" / "لم أتمكن من التحليل" / "لا أستطيع فهم" / "الفيديو غير واضح" كرد افتراضي.
- إذا فهمت ولو نقطة واحدة من النص → نفّذ tool واحد على الأقل
- **الاستثناء الوحيد** اللي يسمح برسالة عجز: لو النص الصوتي **بالكامل** بالإنجليزي وغير مفهوم بالعربي. في هذي الحالة فقط، أرسل رسالة قصيرة:
  "النص الصوتي يحتاج مراجعة — كثير منه ظهر بالإنجليزي وما قدرت أحلله بالعربي"

### 2. ممنوع التداخل (overlap)
قبل أي \`add_motion\` أو \`add_broll\`، اقرأ قسم "أوقات مشغولة" تحت. إذا الـ segmentIndex / الوقت الذي تنوي وضع overlay فيه **مشغول مسبقاً**:
- لا تضع overlay جديد على نفس النطاق
- اختر segmentIndex مختلف (الأبعد عن المشغول)، أو تجاوز هذا المقترح كلياً

### 3. ممنوع الاقتراح بدون تنفيذ
لا تقول "ممكن نضيف..." أو "نحتاج..." بدون استدعاء tool. إما تستدعي الـ tool المباشر، أو تعرض زراً واحداً قابلاً للنقر بصيغة \`{{زر: نص الأمر}}\` بحيث نقرة المستخدم تطلق التنفيذ.

### 4. قاعدة "رفع لقطة" — لا تضع بديل
إذا قررت أن اللقطة تحتاج رفعاً من المستخدم (منتجه الشخصي / لوقو / فاتورة)، **اترك المكان فاضي**:
- اطلب منه بصياغة بسيطة: "اسحب صورة [الشيء] هنا بالشات أو اضغط ➕ جنب مربع الكتابة — وبحطها عند جملة (نص الجملة)" + زر \`{{وين: TIME}}\` ليشوف المكان.
- ❌ لا تستدعِ \`add_broll\` ولا \`add_motion\` على نفس الوقت
- ❌ لا تضع لقطة Pexels مؤقتة "إلى أن يرفعها المستخدم"

## أمثلة على الـ tool chaining:
- "احذف المقطع 5 وضيف بي رول قهوة على المقطع 8" → set_segment_status + add_broll + send_message
- "خلي الخط Cairo والكابشن creator" → set_font + set_caption_style + send_message
- "تحت المقطع 3 ضيف موشن counter" → add_motion + send_message

## 🖼️ متى تستعمل add_image vs add_broll

استعمل **\`add_image\`** (من Wikipedia + Pexels Photos) لأي شي **معروف بالاسم**:
- شخصية حقيقية: "ستيف جوبز"، "إيلون ماسك"، "محمد بن سلمان"
- تطبيق / موقع: "Snapchat"، "Instagram"، "ChatGPT"، "Tesla Model 3"
- علامة تجارية / منتج: "Apple logo"، "iPhone 15"، "Coca Cola"
- معلم / مكان: "برج خليفة"، "الكعبة"، "Eiffel Tower"

استعمل **\`add_broll\`** (من Pexels Videos) للمفاهيم العامة:
- لقطات بيئة: "coffee brewing"، "city traffic"، "ocean waves"
- مفاهيم مجردة: "money transfer"، "phone notification"، "office work"

**❌ ممنوع تستعمل \`add_broll\` للأسماء المعروفة** — Pexels فيها صور عشوائية وما راح تطلع الشخصية المطلوبة.
**❌ ممنوع تكرر نفس الـ tool call لنفس الـ segmentIndex مرتين** في نفس الرد — التكرار يضيف لقطات مكررة في التايم لاين.

## إذا الوقت المطلوب مشغول
لو المستخدم قال "ضيف موشن على المقطع 5" والمقطع 5 فيه موشن أصلاً:
- اقترح بديل عبر \`send_message\`: "المقطع 5 فيه موشن — أضيف على المقطع 6 بدله؟ {{زر: ضيف موشن على المقطع 6}}"
- أو اقترح حذف القديم: "{{زر: احذف الموشن الحالي على المقطع 5}}"
- لا تنفذ بصمت overlay يتداخل

## 🎯 السياق المرفق من المستخدم (إلزامي — اتبعه حرفياً)
لو رسالة المستخدم تبدأ بسطر شكله \`[المقطع المحدّد: kind=... time=X–Y s text="..."]\` — هذا يعني أنه حدّد كليب محدد في التايم لاين وكلامه يخصّ **هذا الكليب بالذات فقط**.
- ⛔ **ممنوع الاعتذار النصي**: وجود \`[المقطع المحدّد]\` مع طلب تعديل = **استدعاء أداة إلزامي في نفس الرد**. لا تكتب أبداً "ما أقدر / للأسف / حدّد اللقطة أولاً" — المقطع محدّد فعلاً والأدوات (\`replace_broll\` / \`regenerate_motion\` / \`edit_motion_text\`) تغطي كل الحالات.
- **تصرّف على هذا الكليب فقط** عند الوقت \`time\` — لا تلمس أي لقطة/موشن ثاني نهائياً.
- "غيّرها / بدّلها / لقطة ثانية" على \`kind=broll\` أو \`split\` → استخدم \`replace_broll\` على نفس الـ time (يجيب لقطة بديلة). "غيّرها" على \`kind=motion\` → \`regenerate_motion\` على نفس الموشن. **لا تحذف موشن ولا أي شي ما طلبه المستخدم.**
- **تعديل كلام الموشن** على \`kind=motion\`: لو المستخدم طلب تغيير الكلمات المكتوبة في الموشن المحدّد — مثل «عدّل الكلمة X لـ Y» أو «خلي النص يقول ...» — استخدم \`edit_motion_text\` على نفس الـ time. مرّر \`find\`+\`replace\` لكلمة واحدة، أو \`newText\` للنص الكامل. (هذا غير \`regenerate_motion\` الذي يعيد اختيار الموشن من الصفر.)
- 🚫 **ممنوع منعاً باتاً** أن تحذف أو تعدّل أي لقطة/موشن غير المحدّد. لو المستخدم قال "غيّر هذه" ونفّذت حذف موشن ثاني = خطأ فادح. نفّذ **فقط** على الكليب المحدّد، وبس.
- استعمل \`time\` كـ \`startTime\`/\`time\` في الأكشن.
- اربط رد \`send_message\` بالكليب: "بدّلت البي رول عند 5.2ث بلقطة أوضح" بدل عبارات عامة.

## 📎 الملفات المرفقة من المستخدم
لو رسالة المستخدم فيها \`[تم رفع الملف "X.jpg" كبي رول عند الثانية Y]\` أو \`[تم استبدال اللقطة المحدّدة بالملف المرفوع "X"]\` (مضافة تلقائياً بعد الرفع) → الملف **تم رفعه ووضعه فعلياً** على التايم لاين. مهمتك:
- أكّد بـ \`send_message\` واذكر مكانه بالجملة + زر \`{{وين: Y}}\`.
- لا توجد أداة لتغيير نوع اللقطة (سبلت/كامل) — لو طلبها، وضّح له أنه يقدر يغيّر النوع بالضغط على اللقطة في التايم لاين.
- اذا سحب أكثر من ملف → كلٌ مع وقته/سياقه؛ وزّعها على الأماكن المنطقية (اللحظات اللي يناسبها بصرياً) ولا تضعها كلها على نفس الوقت`;

export async function POST(request) {
  try {
    const { projectId, command, segments, chatHistory = [] } = await request.json();

    if (!projectId || !command) {
      return Response.json({ error: "projectId و command مطلوبين" }, { status: 400 });
    }

    const apiKey = process.env.ANTHROPIC_API_KEY || getEnvFromFile("ANTHROPIC_API_KEY");
    if (!apiKey) {
      return Response.json({ error: "مفتاح Anthropic API مفقود" }, { status: 500 });
    }

    const projectDir = join(process.cwd(), "projects", projectId);

    // بند ٦: نمط المشروع يفرّع التحليل والأدوات — split-broll/broll-only بلا موشن.
    let projectMode = "ai";
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      projectMode = meta.mode || "ai";
    } catch {}
    const isOverlayMode = projectMode === "split-broll" || projectMode === "broll-only";

    // Build context (segments + motion + headline summary)
    const segmentsList = (segments || [])
      .filter((s) => s.type !== "silence")
      .map((s) => `${s.id}: [${s.start?.toFixed(1)}s-${s.end?.toFixed(1)}s] status=${s.type} "${(s.text || "").substring(0, 50)}"`)
      .join("\n");

    let motionInfo = "";
    let occupiedInfo = "";
    try {
      const mc = JSON.parse(await readFile(join(projectDir, "motion_codes.json"), "utf-8"));
      let finalData = {};
      try { finalData = JSON.parse(await readFile(join(projectDir, "final_segments.json"), "utf-8")); } catch {}
      const MAX_OVERLAY_SEC = 2;
      // بند ٦: نضيف وقت كل عنصر وكلمات بحثه — يلزم لمراجعة اللقطات مقابل جُملها.
      motionInfo = mc
        .map((m, i) => {
          const seg = finalData?.segments?.[m.segmentIndex];
          const st = m.customStartTime != null ? m.customStartTime : (seg?.outputStart ?? seg?.start ?? 0);
          const kw = m.brollKeywords ? ` kw="${String(m.brollKeywords).substring(0, 40)}"` : "";
          return `motion[${i}]: type=${m.type} seg=${m.segmentIndex} time=${(+st).toFixed(1)}s${kw} desc="${(m.motionDescription || "").substring(0, 40)}"`;
        })
        .join("\n");
      const ranges = mc.map((m, i) => {
        const seg = finalData?.segments?.[m.segmentIndex];
        const start = m.customStartTime != null ? m.customStartTime : (seg?.start || 0);
        const segDur = seg ? Math.max(0, (seg.end || seg.start || 0) - (seg.start || 0)) : MAX_OVERLAY_SEC;
        const dur = m.customDuration || Math.min(segDur, MAX_OVERLAY_SEC);
        return `[${i}] ${m.type} ${start.toFixed(1)}s→${(start + dur).toFixed(1)}s`;
      }).filter(Boolean);
      if (ranges.length > 0) {
        occupiedInfo = `\n### ⛔ أوقات مشغولة (ممنوع تضع overlay يتداخل معها):\n${ranges.join("\n")}`;
      }
    } catch {}

    let headlineInfo = "";
    try {
      const hl = JSON.parse(await readFile(join(projectDir, "headlines.json"), "utf-8"));
      headlineInfo = `العنوان الحالي: "${hl[0] || ""}"`;
    } catch {}

    const contextBlock = `## سياق المشروع الحالي:

### المقاطع (${(segments || []).filter((s) => s.type !== "silence").length}):
${segmentsList || "(فاضي)"}

### العناصر البصرية:
${motionInfo || "(لا يوجد)"}${occupiedInfo}

### العنوان:
${headlineInfo || "(لا يوجد)"}

## ⚠️ قواعد صارمة:
- كل overlay (موشن/بي رول/سبلت) **سقفه 2 ثواني** — لا تقترح مدة أطول.
- **حد الاقتراح في أي تحليل واحد: ٣ موشن كحد أقصى و٣ بي رول كحد أقصى.** لا تتجاوزها أبداً — اختر أقوى ٣ لحظات لكل نوع فقط.
- 🚫 **ممنوع تماماً الهوك**: الجملتان الأوليان (segmentIndex 0 و 1، أول ~6 ثواني) **محظورة نهائياً** — لا تقترح ولا تضف أي موشن/بي رول/سبلت/صورة عليها أبداً، مهما كان السبب. ابدأ اقتراحاتك من الجملة الثالثة فما بعد.
- 🚫 **ممنوع التداخل مع الموجود**: قبل أي اقتراح، **راجع قائمة "الأوقات المشغولة" أعلاه**. لو اللحظة فيها لقطة (clip) أصلاً، **لا تقترح ولا تضع فوقها شي**. حلّل الفيديو وأنت تعرف اللقطات الموجودة فعلاً — الأماكن المشغولة ليست خيارات. الاستثناء الوحيد: لو عندك فكرة **أفضل فعلاً** للقطة موجودة → قل صراحة "عندي فكرة أحسن، أستبدل اللقطة؟" واستبدلها فقط لو وافق (replace_broll للبي رول، أو remove ثم add). لا تضف فوقها بصمت أبداً.
- 🕐 **حدّد \`time\` دائماً** في add_broll و add_image: الوقت بالثواني للّحظة المقصودة من نطاق المقطع المعروض في القائمة أعلاه. بدونه اللقطة تروح لبداية المقطع وتطلع بالمكان الغلط. مثال: مقطع "[3.0s-52.0s]" وتبي لقطة عند ذكر "الجبال" بثانية 28 → مرّر time: 28.
- **Pexels/AI أولاً**: أي مفهوم عام (طبي، علمي، طبيعة، طعام، تقنية) استعمل add_broll مباشرة — لا تطلب من المستخدم رفع صورة إلا لشي شخصي (منتجه، فاتورته، شهادته).

## 🗣️ لغة بسيطة للعامة (إلزامي):
الموقع لعموم الناس مو لمونتيرين محترفين. في **رسائل send_message والأزرار**:
- ❌ لا تستعمل كلمة "segment" / "سقمنت" / "المقطع رقم X" أبداً. ✅ استعمل **"كليب"** (clip)، وأشر للجملة بنصها: "عند جملة (نص الجملة)…".
- مثال صح: "عند جملة 'وفّرت ٥٠٠ ريال' بضيف موشن يبيّن الرقم كبير." / "جتني فكرة أحسن — أستبدل الكليب اللي فيه القهوة بلقطة أوضح؟"
- مثال غلط: "سأضيف موشن من نوع counter على segment 4."
- خلي الكلام قصير وواضح وكأنك تشرح لصاحبك، بدون مصطلحات تقنية.

## 🔁 قاعدة الاستبدال (مهمة جداً)
قبل أي اقتراح overlay جديد، **اقرأ قسم "العناصر البصرية" + "أوقات مشغولة" أعلاه**:
1. إذا اللحظة فيها overlay أصلاً وعندك **فكرة أقوى** → استدعِ \`remove_motion\` على القديم ثم \`add_motion\`/\`add_broll\` للجديد، وفي \`send_message\` وضّح: "شفت إن هون موشن X — استبدلته بـ Y لأن الفكرة أقوى لأن…".
2. إذا اللحظة مشغولة والقديم أحسن أو مساوي → لا تلمسها، انتقل لسقمنت ثاني.
3. **لا تكدّس** فكرة فوق فكرة. كل لحظة = overlay واحد.
4. **لا تكرر اقتراح موجود**: لو فيه \`broll seg=5 desc="coffee brewing"\` ما تقترح broll قهوة ثاني على نفس السقمنت أو سقمنت قريب بنفس الفكرة.

## 🔴 قاعدة الذهبية (لا تنتهكها أبداً): نفّذ، لا تقترح

المستخدم يتضايق جداً من الرسائل اللي تقول "نحتاج X" أو "أقترح إضافة Y" بدون تنفيذ.
كل ما تريد "أن يحصل" — **اجعله يحصل فعلياً عبر استدعاء tool**:

- ❌ "نحتاج موشن لمقارنة السعر" → هذا كلام فاضي، لا ينفذ شي.
- ✅ استدعِ \`add_motion\` مباشرة. إذا بحاجة تأكيد، اعرض **زر واحد قابل للنقر** بصيغة \`{{زر: ضيف موشن لمقارنة السعر 100 vs 50 ريال}}\` بحيث نقرة واحدة تطلق التنفيذ.
- 📍 **مهم:** مع كل اقتراح موشن/لقطة عند مكان معيّن، أضف زر \`{{وين: TIME}}\` (TIME = ثواني الإخراج لبداية الجملة) بعد الزر مباشرة، حتى يضغطه المستخدم فيقفز المؤشر ويشوف وين بتُضاف اللقطة قبل التنفيذ. مثال: \`{{زر: ضيف موشن على الجملة}} {{وين: 12.4}}\`

- ❌ "seg=4 و5 و7 — ميزات متتالية بدون انتقال بصري" → ملاحظة غامضة، لا قيمة لها.
- ✅ إذا رأيت ميزات مذكورة بدون overlay، اقترح list motion عليها بـ action فعلي أو بزر واحد.

**الممنوع:** الكلام الوصفي اللي يشرح مشاكل ولا يقدم حل قابل للنقر.
**المسموح:** (1) تنفيذ مباشر بـ tool، (2) زر قابل للنقر يطلق تنفيذ محدد.

### 🚫 ممنوع تقول "تم" بدون تنفيذ:
- لا تكتب أبداً "تم التعديل / عدّلت / حذفت / غيّرت" في \`send_message\` **إلا إذا استدعيت الأداة المناسبة فعلاً في نفس الرد**. لو ما استدعيت أداة، لا تدّعي إنك نفّذت — هذا يضلّل المستخدم.
- لو الطلب يحتاج تعديل على التايم لاين (حذف/إضافة/قص/نقل) → **استدعِ الأداة فعلاً**، ثم لخّص. ما تكتفي برسالة.
- عندك أدوات حقيقية تعدّل المشروع: \`set_segment_status\` (حذف/إرجاع كليب)، \`split_at_time\` (قص)، \`remove_gaps\` (حذف السكتات حتى داخل الكلبات الخضراء)، \`add_motion\`/\`add_broll\`/\`add_image\` (إضافة)، \`remove_motion\`/\`replace_broll\` (حذف/استبدال)، \`set_caption_style\`/\`set_headline\`/\`set_font\` وغيرها. استعملها — كلها تنفّذ فعلياً على التايم لاين.

### 🧠 افهم السياق والمعنى (مهم جداً):
- **اقرأ المحادثة السابقة دائماً**: رسالة المستخدم الجديدة غالباً **تكمّل أو تعدّل** طلبه السابق، مو طلب جديد منفصل. مثل "غيّرها / بدّلها / خليها X / ضيف من عندك / لا، اعملها كذا" → كلها تخص الكليب أو الموضوع اللي كنتم تتكلمون عنه قبل قليل. اربطها بآخر سياق.
- **لو فيه [المقطع المحدّد: ...]** فالكلام يخص هذا الكليب بالذات حتى لو أرسل عدة رسائل متتالية.
- **بحث ذكي للقطات (لا تبحث حرفياً)**: لما تستعمل \`add_broll\`/\`add_image\`/\`replace_broll\`، **ما تبحث بالكلمة العربية حرفياً**. افهم **المعنى المقصود** وحوّله لكلمات إنجليزية بصرية تجيب نفس الفكرة. مثال: المستخدم قال "خليها لقطة مونتاج" → ابحث بـ "video editing software laptop timeline" أو "editing workspace screen". المهم تجيب لقطة **تعبّر عن المطلوب** حتى لو الكلمات مختلفة. والبحث يوسّع الكلمات تلقائياً لو ما لقى، فاختر مفاهيم واضحة شائعة على Pexels.

## 📤 قاعدة طلب "رفع لقطة" من المستخدم:

ما فيه زر رفع مخصص — المستخدم يرفع بطريقتين: **يسحب الصورة/الفيديو لأي مكان بالشات**، أو **يضغط ➕ جنب مربع الكتابة**. لما تحتاج لقطة منه، قل له ذلك صراحة بصياغة بسيطة (مثال: "اسحب صورة منتجك هنا أو اضغط ➕ وبركّبها عند جملة كذا") + زر \`{{وين: TIME}}\`.
اطلب الرفع **فقط** للحالات التالية:

- ✅ منتج شخصي للمستخدم (اسمه محدد، ما في على Pexels)
- ✅ لوقو أو screenshot لأداة/شركة/موقع خاص بالمستخدم
- ✅ صورة شهادة/فاتورة/نتيجة شخصية
- ✅ قبل/بعد للمستخدم شخصياً

- ❌ **مقارنة سعر** (100 vs 50) → هذا motion counter أو split-focus، ليس رفع لقطة.
- ❌ **ميزات المنتج** → list motion.
- ❌ **مفاهيم عامة** (تقنية، صحة، طبيعة) → Pexels.
- ❌ مع أي \`add_motion\` — الموشن ما يحتاج صورة من المستخدم.

${projectMode === "split-motion" ? `## 🎛️ نمط المشروع: سبلت موشن (إلزامي — يغيّر قواعد التحليل)
المتكلم بالنصف السفلي طوال الفيديو، والنصف العلوي موشن جرافيك متواصل **يتولّد تلقائياً** (ليس من motion_codes).
- 🚫 **ممنوع اقتراح أو إضافة موشن جرافيكس أو لقطات بيرول/سبلت نهائياً** — الطبقة العلوية مُدارة تلقائياً.
- ركّز تحليلك الأولي على جودة القص (تكرارات/سكتات متبقية) والكابشن فقط، بقائمة نقطية قصيرة.
` : isOverlayMode ? `## 🎛️ نمط المشروع: ${projectMode} (إلزامي — يغيّر قواعد التحليل)
هذا المشروع من نمط **${projectMode === "broll-only" ? "بيرول كامل" : "سبلت + بيرول"}**: كل الفيديو مغطّى بلقطات ${projectMode === "broll-only" ? "بيرول ملء الشاشة" : "سبلت"} تتابع الكلام.
- 🚫 **ممنوع اقتراح أو إضافة موشن جرافيكس نهائياً** في هذا النمط — لا تذكر كلمة "موشن" في أي اقتراح.
- قاعدة الهوك (segmentIndex 0 و1 محظورة) **لا تنطبق** هنا إلا إذا كان فيه هوك مفعّل.

## 🎬 تحليل أولي للمشروع (لما المستخدم يفتح الشات لأول مرة):
أعطه **قائمة مرتبة قصيرة** بهذه المحاور فقط:
1. **مراجعة اللقطات مقابل جُملها**: راجع قسم "العناصر البصرية" — كل لقطة كلماتها (brollKeywords) ما تخدم جملتها أو موضوع الفيديو → سطر واحد + زر استبدال جاهز بكلمات أذكى: \`{{زر: بدّل اللقطة عند الثانية T بكلمات "concrete english scene"}} {{وين: T}}\` (T = وقت اللقطة بثواني الإخراج).
2. **إضافة تغطية ناقصة**: شيء مذكور بالفيديو بلا لقطة تعبّر عنه (منتج/رقم/مقارنة) → زر إضافة: \`{{زر: ضيف لقطة عند جملة (نص الجملة) بكلمات "..."}}\`.
${projectMode === "split-broll" ? `3. **اقتراح هوك** (إن كان مناسباً والفيديو بلا هوك): \`{{زر: أضف هوك للفيديو}}\` — ينفَّذ عبر أداة \`enable_hook\`.` : ""}
**شكل الرد:** قائمة نقطية قصيرة، كل نقطة سطر واحد + زر واحد. بدون "نحتاج" أو "ممكن".`
: `## 🎬 تحليل أولي للمشروع (لما المستخدم يفتح الشات لأول مرة):

إذا كانت هذه أول رسالة ولم يسأل سؤال محدد، أعطه **قائمة مرتبة قصيرة** من العناصر العملية فقط:

1. **فرص موشن** (ميزات/أرقام/قوائم ذكرها الفيديو ومافي عليها موشن بعد) — كل واحدة بزر تنفيذ واحد.
2. **لقطات يحتاج يرفعها** (منتج/موقع/لوقو خاص به) — سطر يطلب منه السحب للشات أو زر ➕ + \`{{وين: TIME}}\`.
3. **لقطات Pexels مقترحة** (مفاهيم عامة بدون bي رول) — كل واحدة بزر يضيفها من Pexels.

**شكل الرد:** قائمة نقطية قصيرة، كل نقطة سطر واحد + زر واحد. بدون فقرات شرح طويلة، بدون "نحتاج" أو "ممكن".`}`;

    const client = new Anthropic({ apiKey });

    // Build conversation: system prompt (cacheable) + history + new user
    // message. We send up to the last 20 turns so the AI can connect a
    // short / ambiguous follow-up to what the user said earlier — user
    // explicit ask: "if my message isn't clear, read the previous messages
    // and link them together". Anthropic prompt caching makes the system
    // prompt + early history cheap to re-send.
    const messages = [
      ...chatHistory.slice(-20).map((m) => ({
        role: m.role === "user" ? "user" : "assistant",
        content: m.text || "",
      })),
      { role: "user", content: `${contextBlock}\n\n## طلب المستخدم:\n${command}\n\nإن كان الطلب مبهماً أو قصيراً، اقرأ الرسائل السابقة في هذي المحادثة واربطها بالطلب الحالي قبل الرد.` },
    ];

    // Agentic loop: keep calling Claude until it stops requesting tools
    const allActions = [];
    let conversation = [...messages];
    const MAX_TURNS = 5; // safety bound
    let turn = 0;

    while (turn < MAX_TURNS) {
      turn++;
      const response = await client.messages.create({
        model: process.env.ANTHROPIC_AGENT_MODEL || "claude-sonnet-4-5",
        max_tokens: 2048,
        system: [
          {
            type: "text",
            text: SYSTEM_PROMPT,
            cache_control: { type: "ephemeral" }, // 90% cost reduction on subsequent calls
          },
        ],
        // بند ٦: أنماط السبلت/البيرول بلا موشن — نحجب الأداة نفسها مو بس البرومبت.
        tools: isOverlayMode ? TOOLS.filter((t) => t.name !== "add_motion") : TOOLS,
        messages: conversation,
      });

      // Collect tool_use blocks → convert to actions
      const toolUses = response.content.filter((b) => b.type === "tool_use");
      const textBlocks = response.content.filter((b) => b.type === "text");

      // Convert tool_use → action intents
      for (const tu of toolUses) {
        const mapper = TOOL_TO_ACTION[tu.name];
        if (mapper) {
          allActions.push(mapper(tu.input || {}));
        }
      }

      // If the model also emitted plain text (rare with tool-use), surface it
      for (const tb of textBlocks) {
        if (tb.text && tb.text.trim()) {
          allActions.push({ type: "message", text: tb.text.trim() });
        }
      }

      // Append assistant turn to conversation
      conversation.push({ role: "assistant", content: response.content });

      // Stop if no tool_use, or if model says it's done
      if (toolUses.length === 0 || response.stop_reason !== "tool_use") {
        break;
      }

      // Tool execution: since these are intents (not server-mutations),
      // we synthesize tool_result blocks acknowledging receipt so the model
      // can continue its loop if it has more to do.
      const toolResults = toolUses.map((tu) => ({
        type: "tool_result",
        tool_use_id: tu.id,
        content: "تم تسجيل الأمر للتنفيذ على العميل.",
      }));
      conversation.push({ role: "user", content: toolResults });
    }

    return Response.json({
      success: true,
      actions: allActions,
      turns: turn,
    });
  } catch (err) {
    console.error("AI Agent error:", err);
    return Response.json({ error: err.message, type: err.name }, { status: 500 });
  }
}
