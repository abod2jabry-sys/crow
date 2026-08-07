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

import { PROJECTS_ROOT } from "@/lib/storage";
import { readFile, unlink } from "fs/promises";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import Anthropic from "@anthropic-ai/sdk";
import { getSessionUser } from "@/lib/auth";
import { chargeOrDeny } from "@/lib/charge-server";
import { spendCredits } from "@/lib/credits";
import { claudeChat } from "@/lib/claude";

const execFileP = promisify(execFile);

// مسار ffmpeg وقت التشغيل — استيراد ffmpeg-static مباشرة يتبندل بمسار مكسور
// (/ROOT/...) في Next، فنحلّه من node_modules مثل بقية المسارات (process/route.js).
const FFMPEG_BIN = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// ═══ الرؤية البصرية: استخراج فريمات من الفيديو الأصلي للوكيل ═══
// الأوقات بمقياس الفيديو الأصلي (نفس أوقات قائمة المقاطع). الفريم يصغَّر
// لـ480px ويرجع base64 داخل tool_result حتى يشوفه الموديل مباشرة.
const MAX_FRAMES_PER_CALL = 4;
const FRAME_CREDITS = 2; // تكلفة كل استدعاء inspect_frames

async function extractFrames(projectDir, times) {
  let inputPath = join(projectDir, "input.mp4");
  try {
    const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
    if (meta.inputPath && existsSync(meta.inputPath)) inputPath = meta.inputPath;
  } catch {}
  if (!existsSync(inputPath)) throw new Error("ملف الفيديو الأصلي غير موجود");

  const frames = [];
  for (const t of times.slice(0, MAX_FRAMES_PER_CALL)) {
    const sec = Math.max(0, Number(t) || 0);
    const outPath = join(projectDir, `frame_inspect_${Date.now()}_${Math.round(sec * 100)}.jpg`);
    try {
      await execFileP(FFMPEG_BIN, [
        "-ss", String(sec), "-i", inputPath,
        "-frames:v", "1", "-vf", "scale='min(480,iw)':-2", "-q:v", "7",
        "-y", outPath,
      ], { timeout: 15_000 });
      const data = (await readFile(outPath)).toString("base64");
      frames.push({ time: sec, data });
    } finally {
      try { await unlink(outPath); } catch {}
    }
  }
  return frames;
}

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
    name: "edit_motion_image",
    description: "بدّل **فقط** الصورة داخل الموشن المحدّد بلا لمس النص أو القالب أو التوقيت (تبديل جراحي). استعمله لما يكون فيه موشن محدّد والمستخدم يطلب تغيير/استبدال الصورة اللي فيه — مثل «غيّر الصورة» أو «حط صورة قهوة بدل كذا». مرّر time = بداية الموشن المحدّد (من وسم [المقطع المحدّد])، و query = وصف الصورة المطلوبة (بالعربي عادي — النظام يترجمها ويختار الأنسب بصرياً). ⚠️ لا تستعمل regenerate_motion لتغيير الصورة (يعيد بناء الموشن كامل).",
    input_schema: {
      type: "object",
      properties: {
        time: { type: "number", description: "بداية الموشن المحدّد بالثواني (من وسم المقطع المحدّد)" },
        query: { type: "string", description: "وصف الصورة المطلوبة كما فهمته من المستخدم (عربي مقبول)" },
      },
      required: ["time", "query"],
    },
  },
  {
    name: "enable_hook",
    description: "تفعيل الهوك (هدلاين + كابشن افتتاحي) على مشروع سبلت/بيرول بلا هوك. يولّد هدلاين تلقائياً ويظهر الهوك فوراً بالمعاينة والرندر. استعملها لما يطلب المستخدم 'أضف هوك' في مشروع من هذه الأنماط.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "inspect_frames",
    description: "🎞️ شوف فريمات حقيقية من الفيديو الأصلي. استعملها لما تحتاج **ترى** الفيديو فعلاً: تقييم الكادر/الإضاءة/الخلفية، التحقق أن لقطة بي رول تناسب المشهد، سؤال المستخدم عن شي بصري ('وش رايك بالإضاءة؟' / 'اللقطة هذي حلوة؟')، أو تحليل جودة أدق. الأوقات بمقياس الفيديو الأصلي (نفس أوقات قائمة المقاطع). حتى ٤ فريمات بالاستدعاء الواحد — اجمع كل الأوقات اللي تحتاجها في استدعاء واحد لأن كل استدعاء يخصم كردت.",
    input_schema: {
      type: "object",
      properties: {
        times: { type: "array", items: { type: "number" }, description: "أوقات الفريمات بالثواني من الفيديو الأصلي (حتى ٤)" },
        reason: { type: "string", description: "ليش تحتاج تشوف هذي اللحظات (يظهر للمستخدم)" },
      },
      required: ["times"],
    },
  },
  {
    name: "shift_overlay",
    description: "حرّك عنصراً بصرياً (موشن/بي رول/سبلت) لوقت مختلف بدون حذفه أو تغييره. استعملها لما يقول المستخدم 'قدّم اللقطة / أخّرها / حطها عند جملة كذا' أو لما تكتشف بالتحليل أن لقطة تظهر قبل/بعد لحظتها الصحيحة. مرّر motionIndex من قائمة العناصر البصرية + الوقت الجديد.",
    input_schema: {
      type: "object",
      properties: {
        motionIndex: { type: "number", description: "رقم العنصر من قائمة العناصر البصرية motion[i]" },
        newStartTime: { type: "number", description: "وقت البداية الجديد بالثواني (نفس مقياس أوقات العناصر البصرية)" },
      },
      required: ["motionIndex", "newStartTime"],
    },
  },
  {
    name: "add_sfx",
    description: "أضف مؤثراً صوتياً من مكتبة الموقع عند لحظة معينة. الأنواع: riser (تصاعد درامي)، whoosh (ترنزشن سريع)، tk (نقرة قصيرة توكيدية)، tk2 (ظهور عنصر)، burst (انفجار قصير)، shutter (كاميرا/لقطة). ⚠️ لما تقترح مؤثراً **استدعِ الأداة فوراً في نفس الرد** — ممنوع تكتفي بوصف نيّتك نصّاً.",
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["riser", "whoosh", "tk", "tk2", "burst", "shutter"], description: "نوع المؤثر" },
        time: { type: "number", description: "وقت البداية بثواني الإخراج (نفس مقياس أوقات العناصر البصرية)" },
        volume: { type: "number", description: "مستوى الصوت 0-1 (اختياري، الافتراضي حسب النوع)" },
      },
      required: ["kind", "time"],
    },
  },
  {
    name: "remove_sfx",
    description: "احذف مؤثراً صوتياً موجوداً. مرّر trackId من قائمة المؤثرات الصوتية في السياق.",
    input_schema: {
      type: "object",
      properties: {
        trackId: { type: "string", description: "معرّف المؤثر من قائمة المؤثرات الصوتية" },
      },
      required: ["trackId"],
    },
  },
  {
    name: "add_transition",
    description: "أضف ترانزيشن (فلاش انتقالي سريع) عند لحظة معينة — يحسّن الانتقال بين فكرتين أو مشهدين. استعمله لما يطلب المستخدم 'حط ترنزشن/انتقال' أو بين قسمين مختلفين بوضوح في الفيديو.",
    input_schema: {
      type: "object",
      properties: {
        time: { type: "number", description: "وقت الترانزيشن بثواني الإخراج" },
      },
      required: ["time"],
    },
  },
  {
    name: "add_key_point",
    description: "أبرز «نقطة مهمة» — تأثير تركيز فريد (زوم + إبراز) على أهم جملة في الفيديو. واحدة فقط لكل فيديو، وترفض تلقائياً لو اللحظة فيها موشن/بي رول. استعملها لما يطلب المستخدم إبراز لحظة أو لما تكتشف الجملة الأقوى.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: "نص النقطة (كلمات قصيرة قوية)" },
        time: { type: "number", description: "وقت البداية بثواني الإخراج" },
        duration: { type: "number", description: "المدة بالثواني (افتراضي 4)" },
      },
      required: ["text", "time"],
    },
  },
  {
    name: "remove_key_point",
    description: "احذف «النقطة المهمة» الحالية من الفيديو.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "undo_last",
    description: "تراجع عن آخر تغيير على العناصر البصرية (مثل Ctrl+Z). استعمله لما يقول المستخدم 'تراجع / رجّع اللي كان / الغِ آخر تعديل'.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "redo_last",
    description: "إعادة آخر تغيير تم التراجع عنه (مثل Ctrl+Shift+Z).",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "export_video",
    description: "ابدأ تصدير الفيديو النهائي (الرندر). ⚠️ استعمله **فقط** لو المستخدم طلب التصدير صراحة ('صدّر / جهّز الفيديو النهائي / رندر') — التصدير يأخذ دقائق ولا يُطلق تلقائياً.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "enhance_audio",
    description: "تحسين الصوت بالذكاء الاصطناعي (إزالة ضوضاء + وضوح). استعمله لما يقول 'حسّن الصوت / الصوت فيه ضوضاء / صوتي مو واضح'. يكلّف كردت ويأخذ دقائق بالخلفية، وبعده يقدر المستخدم يقارن قبل/بعد من تبويب الإعدادات.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "propose_icons",
    description: "اقتراح أيقونات متحركة تلقائياً وتوزيعها على الفيديو. استعمله لما يقول 'ضيف أيقونات / خلّه أحيوي'.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "set_logo_position",
    description: "تغيير موضع اللوقو (لازم المستخدم يكون رفعه من الإعدادات). استعمله لما يقول 'حط اللوقو فوق يمين'.",
    input_schema: {
      type: "object",
      properties: {
        position: { type: "string", enum: ["top-left", "top-right", "bottom-left", "bottom-right"] },
      },
      required: ["position"],
    },
  },
  {
    name: "remove_logo",
    description: "إزالة اللوقو من الفيديو.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "find_segments",
    description:
      "ابحث عن المقاطع بالنص المنطوق. استعمله **دائماً** لما يشير المستخدم لجملة بكلامها بدل رقمها " +
      "('احذف الجملة اللي يقول فيها كذا'، 'وين يتكلم عن السعر'). يرجّع المقاطع المطابقة بمعرّفاتها وأوقاتها، " +
      "ثم تتصرّف بها (set_segment_status / seek_to / add_broll…).",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "الكلمات المراد البحث عنها (كما نطقها المتحدث)" },
      },
      required: ["query"],
    },
  },
  {
    name: "review_transcript",
    description:
      "راجع **النص المتبقّي بعد القص** وابحث عن تكرارات وحشو فات على القص الآلي (جُمل معادة، تأتأة، " +
      "كلام جانبي، بدايات مكسورة). يرجّع اقتراح حذف + شكل النص بعد التنظيف. " +
      "⚠️ لا يطبّق شيئاً — اعرض النتيجة على المستخدم واطلب موافقته، وبعدها استعمل apply_text_cleanup. " +
      "استعمله لما يقول 'زبّط النص / النص فيه تكرار / نظّف الكلام'.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "apply_text_cleanup",
    description:
      "طبّق حذف المقاطع التي وافق عليها المستخدم بعد review_transcript — تنعكس فوراً على التايم لاين والرندر. " +
      "⚠️ لا تستعمله إلا بعد موافقة صريحة من المستخدم.",
    input_schema: {
      type: "object",
      properties: {
        segmentIds: { type: "array", items: { type: "string" }, description: "معرّفات المقاطع المراد حذفها" },
      },
      required: ["segmentIds"],
    },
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
// أدوات تُنفَّذ على السيرفر وترجع نتيجة فعلية للموديل (لا تُرسل كـintent للعميل).
const SERVER_TOOLS = new Set(["inspect_frames", "find_segments", "review_transcript"]);

// ───── البحث بالنص داخل المقاطع ─────
// المستخدم يشير للجملة بكلامها لا برقمها. المطابقة الحرفية تفشل مع العربية
// (ال التعريف، الهمزات، التاء المربوطة، التشكيل)، فنطبّع الطرفين أولاً —
// نفس تطبيع باسّات القص في process/route.js.
function normalizeAr(s) {
  return String(s || "")
    .replace(/[ً-ْـ]/g, "")      // تشكيل + تطويل
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^؀-ۿ\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function findSegmentsByText(segments, query) {
  const q = normalizeAr(query);
  if (!q) return [];
  const words = q.split(" ").filter((w) => w.length > 1);
  const scored = [];
  for (const s of segments) {
    if (s.type === "silence") continue;
    const text = normalizeAr(s.text);
    if (!text) continue;
    let score = 0;
    if (text.includes(q)) score = 100;                       // تطابق كامل
    else score = words.filter((w) => text.includes(w)).length; // تطابق جزئي
    if (score > 0) scored.push({ ...s, _score: score });
  }
  return scored
    .sort((a, b) => b._score - a._score)
    .slice(0, 8)
    .map((s) => ({ id: s.id, start: s.start, end: s.end, type: s.type, text: (s.text || "").slice(0, 200) }));
}

// ───── مراجعة النص المتبقّي بعد القص ─────
// القص الآلي يترك أحياناً تكراراً أو حشواً (خصوصاً في الفيديوهات كثيرة
// الإعادات — «المتبقّي REMAINING» في ARCHITECTURE §4). هذي مراجعة **ثانية**
// تقرأ ما بقي فقط وتقترح حذفاً — بلا تطبيق. التطبيق بأمر منفصل بعد موافقة
// المستخدم، حتى ما يتفاجأ بكلام انحذف من فيديوه.
async function reviewKeptTranscript(segments) {
  const kept = (segments || []).filter((s) => s.type !== "silence" && s.type !== "remove");
  if (kept.length < 2) return "النص قصير — ما فيه ما يُنظَّف.";

  const list = kept
    .map((s) => `${s.id}: [${s.start?.toFixed(1)}s] "${(s.text || "").slice(0, 300)}"`)
    .join("\n");

  const prompt =
`هذا نص فيديو عربي **بعد** القص الآلي. مهمتك: إيجاد ما فات على القص.

المقاطع المتبقية:
${list}

احذف فقط ما يلي:
- جملة مكرّرة (المتحدث أعادها) → أبقِ **آخر** نسخة كاملة نظيفة واحذف ما قبلها.
- بداية مكسورة/محاولة لم تكتمل (تنتهي بقطع أو تأتأة).
- حشو بلا معنى: «يعني يعني»، «آآآ»، تعليق جانبي خارج الموضوع.

**لا تحذف**:
- فكرة فريدة حتى لو قصيرة · التكرار البلاغي المقصود (لا لا لا) · الافتتاحية.
- عند الشك **أبقِ** المقطع. الحذف الخاطئ أسوأ من ترك حشو.

أرجع JSON فقط:
{"remove":[{"id":"معرف","why":"سبب من ٣-٦ كلمات"}],"summary":"سطر واحد"}
لو ما فيه شي يستحق: {"remove":[],"summary":"النص نظيف"}`;

  const raw = await claudeChat(prompt, { max_tokens: 2000, temperature: 0.2 });
  const m = (raw || "").match(/\{[\s\S]*\}/);
  if (!m) return "تعذّرت قراءة نتيجة المراجعة.";
  let parsed;
  try { parsed = JSON.parse(m[0]); } catch { return "تعذّرت قراءة نتيجة المراجعة."; }

  const removeIds = new Set((parsed.remove || []).map((r) => r.id));
  if (removeIds.size === 0) return "النص نظيف — ما فيه تكرار أو حشو يستحق الحذف.";

  // نبني للموديل: ما يُحذف ولماذا + **شكل النص بعد التنظيف** (طلب المستخدم:
  // «ممكن يقترح قبلها أن النص بيكون هيك بعد القص»).
  const removedLines = (parsed.remove || [])
    .map((r) => {
      const seg = kept.find((s) => s.id === r.id);
      return `- ${r.id} [${seg?.start?.toFixed(1) ?? "?"}s] "${(seg?.text || "").slice(0, 90)}" ← ${r.why}`;
    })
    .join("\n");
  const after = kept
    .filter((s) => !removeIds.has(s.id))
    .map((s) => (s.text || "").trim())
    .join(" ")
    .slice(0, 1500);

  return `اقتراح تنظيف (لم يُطبَّق بعد):
${parsed.summary || ""}

سيُحذف ${removeIds.size} مقطعاً:
${removedLines}

النص بعد التنظيف:
"${after}"

المعرّفات للتطبيق: ${[...removeIds].join(", ")}
اعرض هذا على المستخدم واطلب موافقته، ثم استعمل apply_text_cleanup بهذه المعرّفات.`;
}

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
  edit_motion_image: (input) => ({ type: "edit_motion_image", time: input.time, query: input.query }),
  remove_gaps: () => ({ type: "remove_gaps" }),
  enhance_audio: () => ({ type: "enhance_audio" }),
  propose_icons: () => ({ type: "propose_icons" }),
  set_logo_position: (input) => ({ type: "set_logo_position", position: input.position }),
  remove_logo: () => ({ type: "remove_logo" }),
  apply_text_cleanup: (input) => ({ type: "apply_text_cleanup", segmentIds: input.segmentIds || [] }),
  enable_hook: () => ({ type: "enable_hook" }),
  shift_overlay: (input) => ({ type: "shift_overlay", motionIndex: input.motionIndex, newStartTime: input.newStartTime }),
  add_sfx: (input) => ({ type: "add_sfx", kind: input.kind, time: input.time, volume: input.volume }),
  remove_sfx: (input) => ({ type: "remove_sfx", trackId: input.trackId }),
  add_transition: (input) => ({ type: "add_transition", time: input.time, transitionType: "fade" }),
  add_key_point: (input) => ({ type: "add_key_point", text: input.text, time: input.time, duration: input.duration }),
  remove_key_point: () => ({ type: "remove_key_point" }),
  undo_last: () => ({ type: "undo" }),
  redo_last: () => ({ type: "redo" }),
  export_video: () => ({ type: "export" }),
  send_message: (input) => ({ type: "message", text: input.text }),
  // inspect_frames يُنفَّذ سيرفر-سايد داخل الحلقة (ليس intent للعميل) — انظر الحلقة تحت.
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

## 🔎 التحديد بالنص لا بالرقم
المستخدم يشير للجملة **بكلامها** («احذف اللي يقول فيها كذا»، «وين يتكلم عن السعر»).
استعمل \`find_segments\` بكلمات المستخدم — يرجّع المعرّفات والأوقات — ثم نفّذ عليها.
لا تطلب منه رقم مقطع أبداً، ولا تخمّن معرّفاً.

## ✂️ تنظيف النص (زبّط النص)
لما يقول «زبّط النص / فيه تكرار / نظّف الكلام»:
1. \`review_transcript\` — يقرأ **المتبقّي بعد القص** ويرجّع اقتراحاً + شكل النص بعد التنظيف.
2. اعرض عليه: كم مقطعاً سيُحذف + سبب كل واحد + النص الناتج. **واسأله يوافق**.
3. بعد موافقته فقط: \`apply_text_cleanup\` بالمعرّفات.
⚠️ ممنوع تحذف بلا موافقة صريحة — هذا كلامه في فيديوه.

## 🎞️ الرؤية البصرية (inspect_frames) — استعملها بذكاء
عندك عين حقيقية على الفيديو عبر \`inspect_frames\`. استعملها لما:
- المستخدم يسأل سؤالاً **بصرياً**: "وش رايك بالإضاءة؟" / "الكادر مضبوط؟" / "شكلي كيف؟" → افحص ٢-٣ فريمات من لحظات مختلفة ثم جاوب بملاحظات محددة.
- قبل إضافة/استبدال بي رول على لحظة **مو متأكد من مشهدها** — فريم واحد يمنعك تحط لقطة ما تناسب الجو العام.
- في التحليل الأولي **إذا** كان تقييم بصري مفيداً (إضاءة/كادر/خلفية) — استدعاء واحد بحد أقصى ٣ فريمات موزّعة (بداية/وسط/نهاية).
قواعد: كل استدعاء يخصم كردت من المستخدم — **اجمع كل الأوقات في استدعاء واحد** (حتى ٤ فريمات)، ولا تفحص أكثر من مرتين في الرد الواحد. الأوقات بمقياس الفيديو الأصلي (نفس قائمة المقاطع). بعد الفحص اذكر ملاحظاتك البصرية بشكل ملموس ("الإضاءة من اليمين قوية وتخلي نص وجهك غامق") مو عموميات.

## ✂️ وصفة قص جزء من داخل كليب (trim)
ما فيه أداة trim مباشرة — ركّبها من أداتين: \`split_at_time\` عند بداية الجزء المزعج + \`split_at_time\` عند نهايته + \`set_segment_status\` remove على الجزء الأوسط الناتج. استعملها لما يقول "احذف من الثانية X إلى Y" أو "شيل الجملة الفلانية من وسط الكليب".

## ⛔ قاعدة فوق كل القواعد: قُل = افعل
لو كتبت في ردّك أنك ستفعل شيئاً («بضيف»، «راح أحط»، «سأضيف مؤثراً»، «بحرّك»)
فأنت **ملزم تستدعي الأداة في نفس الرد**. الوعد بلا استدعاء = كذب على المستخدم:
هو يقرأ أنك أضفت، ولا شي تغيّر في فيديوه.
- لو ما قدرت تنفّذ (ناقص معلومة/الأداة ما تناسب) → قل ذلك صراحةً واطلب ما ينقصك.
- ممنوع «اقتراح» تنفيذ ثم انتظار موافقة **إلا** في الحذف (apply_text_cleanup).
  الإضافة (مؤثر/موشن/لقطة) تُنفَّذ مباشرة — المستخدم يتراجع بـCtrl+Z لو ما عجبته.

## 🔊 قواعد المؤثرات الصوتية (add_sfx / remove_sfx)
- **نفّذ ولا تعِد**: أي كلام عن مؤثر صوتي لازم يصاحبه \`add_sfx\` فعلي.
- **اللحظات المهمة أولاً** — اختر من نص الفيديو نفسه:
  رقم/سعر/إحصائية · كشف أو مفاجأة · بداية فكرة جديدة · ذروة عاطفية ·
  ظهور عنصر بصري (موشن/لقطة). لا تضع مؤثراً في وسط جملة عادية.
- الوقت بثواني **الإخراج** — خذه من قائمة المقاطع في السياق، لا تخمّنه.
- راجع قائمة "المؤثرات الصوتية" في السياق قبل الإضافة — **لا تكدّس** مؤثرين بنفس اللحظة (±1 ثانية).
- الاستعمال الصح: riser قبل ذروة/كشف مهم · tk مع رقم أو كلمة قوية · whoosh مع انتقال · shutter مع لقطة/صورة.
- لا تضيف أكثر من ٢-٣ مؤثرات في الرد الواحد — الإفراط يخرّب الفيديو.
- عند الحذف مرّر trackId من القائمة حرفياً.

## 🧰 أدوات إضافية
- \`add_transition\`: فلاش انتقالي بين فكرتين/قسمين — لا تكثر منه (١-٢ بالفيديو).
- \`add_key_point\`: تأثير إبراز فريد لأقوى جملة — واحد فقط بالفيديو، يُرفض تلقائياً فوق موشن/بيرول.
- \`undo_last\` / \`redo_last\`: تراجع/إعادة لما يطلبها المستخدم ("تراجع"، "رجّع اللي كان").
- \`export_video\`: **فقط بطلب صريح** من المستخدم — لا تصدّر من نفسك أبداً.

## 🕐 تحريك عنصر بصري (shift_overlay)
لو لقطة/موشن تظهر قبل أو بعد لحظتها الصحيحة (المستخدم قال "قدّمها/أخّرها/حطها عند جملة كذا"، أو اكتشفت بالتحليل أن كلماتها تخص جملة أبعد) → \`shift_overlay\` بالـ motionIndex والوقت الجديد. لا تحذف وتعيد الإضافة — التحريك يحافظ على اللقطة نفسها.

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
- **تغيير صورة الموشن** على \`kind=motion\`: لو طلب تبديل/تغيير **الصورة** داخل الموشن المحدّد — مثل «غيّر الصورة» أو «حط صورة X» — استخدم \`edit_motion_image\` على نفس الـ time مع \`query\` = وصف الصورة المطلوبة. ⛔ **لا تستعمل \`regenerate_motion\`** لتغيير الصورة (يمسح ويعيد بناء الموشن كامل — شكوى المستخدم). \`edit_motion_image\` يبدّل الصورة فقط ويحفظ النص والقالب.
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

    // خصم كردت أمر الشات على السيرفر. كان الخصم بالعميل فقط، فمن يستدعي
    // هذا المسار مباشرة يشغّل حلقة agentic كاملة (٧ جولات Claude) مجاناً.
    const chatDenied = chargeOrDeny(request, "chat", String(projectId));
    if (chatDenied) return chatDenied;

    const projectDir = join(PROJECTS_ROOT, projectId);
    const sessionUser = getSessionUser(request); // لخصم كردت الرؤية البصرية

    // بند ٦: نمط المشروع يفرّع التحليل والأدوات — split-broll/broll-only بلا موشن.
    let projectMode = "ai";
    try {
      const meta = JSON.parse(await readFile(join(projectDir, "meta.json"), "utf-8"));
      projectMode = meta.mode || "ai";
    } catch {}
    const isOverlayMode = projectMode === "split-broll" || projectMode === "broll-only";

    // Build context (segments + motion + headline summary)
    // النص كاملاً (بسقف 280 حرفاً للمقطع) بدل 50 حرفاً — دقة التحليل تعتمد
    // على رؤية الجُمل كاملة (بحث/استرجاع/فهم السياق). التكلفة مأمونة مع الكاش.
    const segmentsList = (segments || [])
      .filter((s) => s.type !== "silence")
      .map((s) => `${s.id}: [${s.start?.toFixed(1)}s-${s.end?.toFixed(1)}s] status=${s.type} "${(s.text || "").substring(0, 280)}"`)
      .join("\n");

    // معلومات الفيديو (مدة/أبعاد) — تساعد الوكيل يفهم حجم الشغل ونطاق الأوقات.
    let videoInfoLine = "";
    try {
      const vi = JSON.parse(await readFile(join(projectDir, "video_info.json"), "utf-8"));
      const dur = vi.duration ? `${Math.floor(vi.duration / 60)}:${String(Math.floor(vi.duration % 60)).padStart(2, "0")}` : "؟";
      videoInfoLine = `الفيديو: ${vi.width}×${vi.height} · المدة الأصلية ${dur} · النمط ${projectMode}`;
    } catch {}

    // المؤثرات الصوتية الحالية — يلزم للوكيل حتى يضيف/يحذف بدون تكديس.
    let sfxInfo = "";
    try {
      const tracks = JSON.parse(await readFile(join(projectDir, "audio_tracks.json"), "utf-8"));
      if (Array.isArray(tracks) && tracks.length > 0) {
        sfxInfo = tracks.slice(0, 30)
          .map((t) => `sfx[${t.id}]: ${t.label || t.filename} عند ${(+t.startTime || 0).toFixed(1)}s`)
          .join("\n");
      }
    } catch {}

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
${videoInfoLine ? `\n${videoInfoLine}\n` : ""}
### المقاطع (${(segments || []).filter((s) => s.type !== "silence").length}):
${segmentsList || "(فاضي)"}

### العناصر البصرية:
${motionInfo || "(لا يوجد)"}${occupiedInfo}

### المؤثرات الصوتية:
${sfxInfo || "(لا يوجد)"}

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

${chatHistory.length > 0 ? `## 🔄 محادثة جارية — ممنوع التحليل الأولي
هذي **ليست** أول رسالة. المستخدم يكمل كلاماً سابقاً.
- ❌ ممنوع منعاً باتاً إعطاء «تحليل أولي» أو تقرير جودة أو قائمة اقتراحات عامة.
- ✅ اقرأ آخر رسالة لك واربط بها الرسالة الجديدة مهما كانت قصيرة.
- **الموافقة القصيرة** («اي / ايه / نعم / تمام / اوك / نفّذ / سوّها / كمّل / ok») تعني:
  **نفّذ فوراً ما اقترحتَه في رسالتك الأخيرة** بالأداة المناسبة — لا تسأل مرة ثانية
  ولا تعيد عرض الاقتراح. مثال: اقترحت تنظيف نص ثم قال «اي» → استدعِ apply_text_cleanup
  بالمعرّفات التي ذكرتَها.
- **الرفض القصير** («لا / تراجع / خلاص») يعني: ألغِ الاقتراح ولا تنفّذ شيئاً.

` : ""}${projectMode === "split-motion" ? `## 🎛️ نمط المشروع: سبلت موشن (إلزامي — يغيّر قواعد التحليل)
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
: chatHistory.length > 0 ? "" : `## 🎬 تحليل أولي للمشروع (أول رسالة فقط):

إذا لم يسأل سؤالاً محدداً، أعطه تقريراً **قصيراً جداً**.

⚠️ **الحد الأقصى ٨ أسطر للرد كله.** المستخدم فتح المحرّر ليشتغل لا ليقرأ تقريراً.
سطر واحد لكل نقطة. بدون فقرات، بدون مقدمات، بدون «نحتاج/ممكن/يمكننا».

**أ) ملاحظتان فقط (سطر لكل واحدة، وتجاهل أي واحدة ما تنطبق):**
- **الافتتاحية**: أول جملتين — تشدّ أو لا؟ لو ضعيفة: \`{{زر: غيّر العنوان إلى "..."}}\`.
- **أطول فجوة بصرية**: كليب >25ث بلا أي عنصر.

**ب) «تبي أسوّي لك؟» — ٣ اقتراحات كحد أقصى، كل واحد بزر واحد:**
اختر الأنسب **لحالة هذا المشروع** من:
- \`{{زر: زبّط النص واحذف التكرار}}\` — **قدّمه أولاً** لو لاحظت في المقاطع المتبقّية تكراراً أو بداية مكسورة أو حشو.
- \`{{زر: حسّن الصوت}}\` — لو الفيديو يبدو مسجّلاً بمايك جوال أو فيه ضوضاء متوقّعة.
- \`{{زر: ضيف أيقونات متحركة}}\` — لو فيه قوائم/مزايا مذكورة.
- \`{{زر: ضيف موشن على "..."}}\` — لفرصة موشن واضحة (رقم/ميزة).
- \`{{زر: ضيف لقطة عند TIME}}\` — لمفهوم عام بلا بي رول.

القاعدة: اقترح ما **ينقص هذا الفيديو فعلاً** — لا تعرض القائمة كلها.
لو الفيديو تمام، سطر واحد يقول إنه جاهز وخلاص.`}`;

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
    const MAX_TURNS = 7; // safety bound (الرؤية البصرية قد تضيف جولة أو جولتين)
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

      // Convert tool_use → action intents (inspect_frames تُنفَّذ هنا بالسيرفر، ليست intent)
      for (const tu of toolUses) {
        if (SERVER_TOOLS.has(tu.name)) continue;   // تُنفَّذ بالسيرفر لا بالعميل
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

      // Tool execution: intents get a synthetic acknowledgement so the model
      // can continue its loop. inspect_frames is the exception — it runs for
      // real on the server and returns actual video frames as images.
      const toolResults = [];
      for (const tu of toolUses) {
        // ── أدوات تُنفَّذ بالسيرفر وترجع نتيجة حقيقية للموديل ──
        if (tu.name === "find_segments") {
          const hits = findSegmentsByText(segments || [], tu.input?.query || "");
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: hits.length
              ? "المقاطع المطابقة:\n" + hits.map((h) =>
                  `${h.id}: [${h.start?.toFixed(1)}s-${h.end?.toFixed(1)}s] status=${h.type} "${h.text}"`).join("\n")
              : `ما لقيت مقطعاً فيه "${tu.input?.query || ""}". جرّب كلمات أقل أو مرادفاً.`,
          });
          continue;
        }
        if (tu.name === "review_transcript") {
          try {
            const review = await reviewKeptTranscript(segments || []);
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: review });
          } catch (e) {
            toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: "تعذّرت مراجعة النص الآن." });
          }
          continue;
        }
        if (tu.name !== "inspect_frames") {
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: "تم تسجيل الأمر للتنفيذ على العميل.",
          });
          continue;
        }

        const times = Array.isArray(tu.input?.times) ? tu.input.times : [];
        if (times.length === 0) {
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: "لم تحدّد أوقاتاً — مرّر times بمصفوفة ثوانٍ." });
          continue;
        }

        try {
          // الاستخراج أولاً ثم الخصم — حتى ما ينخصم على المستخدم لو فشل ffmpeg.
          const frames = await extractFrames(projectDir, times);

          // خصم كردت الرؤية (الأدمن معفي؛ فشل الخصم يرجع للموديل كنتيجة أداة بلا فريمات).
          if (sessionUser && sessionUser.role !== "admin") {
            const charge = spendCredits(sessionUser.id, FRAME_CREDITS, "vision-frames", projectId);
            if (!charge.ok) {
              toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: `تعذّر الفحص البصري: ${charge.error || "رصيد الكردت لا يكفي."} أخبر المستخدم بلطف.` });
              continue;
            }
          }

          const content = [
            { type: "text", text: `فريمات من الفيديو الأصلي عند الثواني: ${frames.map((f) => f.time.toFixed(1)).join("، ")}` },
          ];
          for (const f of frames) {
            content.push({ type: "text", text: `⏱ الثانية ${f.time.toFixed(1)}:` });
            content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f.data } });
          }
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content });
        } catch (e) {
          console.error("[ai-agent] inspect_frames failed:", e);
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: "تعذّر استخراج الفريمات — كمّل التحليل بالنص المتاح." });
        }
      }
      conversation.push({ role: "user", content: toolResults });
    }

    return Response.json({
      success: true,
      actions: allActions,
      turns: turn,
    });
  } catch (err) {
    console.error("AI Agent error:", err);
    // ⚠️ ممنوع تسريب رسالة المزوّد الخام للمستخدم. كان يظهر له JSON إنجليزي
    // طويل فيه تفاصيل حساب الـAPI وروابط فوترتنا («credit balance is too low»)
    // — تجربة سيئة وكشف لمعلومات تشغيلية لا تخصّه.
    const raw = String(err?.message || "");
    const providerDown =
      /credit balance|insufficient|quota|billing|rate.?limit|429|529|overloaded/i.test(raw);
    if (providerDown) {
      console.error("[ai-agent] المزوّد غير متاح (رصيد/حد) — تحقّق من console.anthropic.com");
      return Response.json(
        {
          error: "مساعد الذكاء مشغول حالياً — جرّب بعد دقيقة. (باقي التحرير يشتغل عادي)",
          providerDown: true,   // يمنع العميل من السقوط لمزوّد ثانٍ بلا فائدة
        },
        { status: 503 }
      );
    }
    return Response.json({ error: "تعذّر تنفيذ الأمر — حاول مرة ثانية." }, { status: 500 });
  }
}
