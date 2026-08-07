// enhanced-audio.js — مصدر واحد لسؤال: «أي ملف فيديو نستعمله؟ الأصلي أم
// ذو الصوت المحسَّن؟»
//
// السياق: `enhance-resemble` ينتج enhanced_audio.wav، وكانت هناك دالة
// buildEnhancedInput في process/route.js تركّبه على الفيديو — لكنها **لم تكن
// تُستدعى من أي مكان**. فالنتيجة أن التحسين يشتغل ويستهلك دقائق ثم لا يسمعه
// المستخدم لا في المعاينة ولا في التصدير.
//
// الآن: زر تفعيل واحد (meta.useEnhancedAudio) وهذا الملف هو من يقرّر المسار
// لكل من:
//   • /api/video?type=input   → ما تشغّله المعاينة
//   • render-hyperframes      → ما يُبنى منه cut.mp4
// فالتبديل مسموع فوراً في المعاينة، ومطابق في الفيديو النهائي.

import { existsSync } from "fs";
import { statSync } from "fs";
import { join } from "path";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);
const FFMPEG_BIN = join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");

/** الفيديو الأصلي الفعلي (احتياط لو كان meta.inputPath قديماً/مفقوداً). */
export function resolveOriginalInput(projectDir, metaInputPath) {
  if (metaInputPath && existsSync(metaInputPath)) return metaInputPath;
  for (const ext of ["mp4", "mov", "webm", "mkv", "m4v"]) {
    const p = join(projectDir, `input.${ext}`);
    if (existsSync(p)) return p;
  }
  return metaInputPath || null;
}

/**
 * يبني (أو يعيد استخدام) نسخة الفيديو بالصوت المحسَّن.
 * يتخطّى البناء لو النسخة أحدث من الصوت المحسَّن ومن الأصل.
 * @returns {Promise<string|null>} مسار input_enhanced.mp4 أو null
 */
export async function buildEnhancedInput(projectDir, metaInputPath) {
  const original = resolveOriginalInput(projectDir, metaInputPath);
  const wav = join(projectDir, "enhanced_audio.wav");
  if (!original || !existsSync(wav)) return null;
  try { if (statSync(wav).size === 0) return null; } catch { return null; }

  const out = join(projectDir, "input_enhanced.mp4");
  try {
    const o = statSync(out);
    const src = statSync(original);
    const w = statSync(wav);
    if (o.size > 0 && o.mtimeMs >= src.mtimeMs && o.mtimeMs >= w.mtimeMs) return out;
  } catch {}

  try {
    // نسخ الفيديو كما هو (بلا إعادة ترميز) واستبدال المسار الصوتي فقط.
    await execAsync(
      `"${FFMPEG_BIN}" -y -i "${original}" -i "${wav}" -map 0:v:0 -map 1:a:0 ` +
      `-c:v copy -c:a aac -b:a 192k -ac 2 -shortest "${out}"`,
      { timeout: 20 * 60_000, maxBuffer: 8 * 1024 * 1024 }
    );
    return statSync(out).size > 0 ? out : null;
  } catch (e) {
    console.error("[enhanced-audio] فشل تركيب الصوت المحسّن:", e.message?.slice(0, 200));
    return null;
  }
}

/**
 * المسار الذي يجب تشغيله/الرندر منه الآن، حسب زر التفعيل.
 * لا يبني شيئاً — يقرأ الموجود فقط (سريع، يُستدعى في كل طلب فيديو).
 */
export function activeInputPath(projectDir, meta) {
  const original = resolveOriginalInput(projectDir, meta?.inputPath);
  if (meta?.useEnhancedAudio === false) return original;
  const enhanced = join(projectDir, "input_enhanced.mp4");
  if (meta?.useEnhancedAudio && existsSync(enhanced)) {
    try { if (statSync(enhanced).size > 0) return enhanced; } catch {}
  }
  return original;
}
