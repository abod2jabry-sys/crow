// Shared logic for the "accumulating hook" (hookStyle === 4). Used by BOTH the
// live preview (LiveAccumHookOverlay) and the render (render-hyperframes) so the
// two stay byte-identical (golden rule: preview == render).
//
// The hook = the first caption (captions[0]). Its words are split into 2–3
// right-aligned lines (3–4 words each), revealed word-by-word in sync with the
// speech, rising from below with a long slow tail, accumulating until the hook
// ends — then the whole block leaves at once. Emphasis words (chosen once by AI,
// stored as `emph` on the word) render yellow + kashida-stretched.

export const ACCUM = {
  ZOOM_FROM: 1.55,       // opening zoom-out start scale (snappy "tكة")
  ZOOM_DUR: 0.85,        // seconds — faster snap, fast→slow (easeOutExpo)
  EDGE_DUR: 0.45,        // edge motion-blur fades out over this
  EDGE_BLUR_PX: 20,      // edge blur strength at t=0
  WORD_FADE: 0.30,       // per-word fade/de-blur in
  RISE_CQH: 3.0,         // per-word entrance offset (bottom→top), in cqh
  BLOCK_OUT: 0.30,       // whole block fade-out after hook end
  MAX_WORDS: 12,         // cap hook length
  SIDE_PAD_PCT: 10,      // safe-area padding each side
  BOTTOM_PCT: 20,        // block sits at lower third (bottom %)
  FONT_BIG_CQH: 5.2,     // biggest line font (was 6.0 — slightly smaller overall)
  FONT_SMALL_CQH: 4.0,   // other lines font (was 4.6)
};

export const easeOutExpo = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
export const easeOutQuint = (x) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 5);

// Insert kashida (tatweel) before the last letter of an Arabic word → ممطوط.
// Latin/number words are left as-is (they get letter-spacing in CSS instead).
export function stretchEmph(word) {
  const w = String(word || "");
  if (!/[؀-ۿ]/.test(w) || w.length < 2) return w;
  // strip trailing punctuation, stretch, re-append
  const m = w.match(/^(.*?)([\s؀-ۿ]?[.,،!؟?]*)$/);
  const core = w.replace(/[.,،!؟?]+$/, "");
  const tail = w.slice(core.length);
  if (core.length < 2) return w;
  const i = core.length - 1;
  return core.slice(0, i) + "ـــ" + core.slice(i) + tail;
}

// Split the hook caption's words into balanced lines (≤4 words, ≤3 lines) and
// flag the biggest line (middle for 3 lines, bottom for 2). Returns:
//   { lines: [{ words:[{content,outStart,outEnd,emph}], big:boolean }], start, end }
export function buildHookLines(caption) {
  if (!caption) return null;
  const filtered = (caption.words || [])
    .map((w) => ({
      content: w.text || w.content,
      outStart: w.globalStart ?? w.startTime ?? caption.startTime,
      outEnd: w.globalEnd ?? w.endTime ?? caption.endTime,
      emph: !!w.emph,
    }))
    .filter((w) => w.content && w.outStart != null)
    // Drop ASR cut-off fragments ("لـ–", "بـ-", "…") and single-letter stubs that
    // are false starts — they shouldn't appear in the hook text.
    .filter((w) => {
      const t = String(w.content).trim();
      if (/[-–—]$/.test(t) || /(\.\.\.|…)$/.test(t)) return false;
      const letters = t.replace(/[^؀-ۿa-zA-Z0-9]/g, "");
      return letters.length > 1;
    });
  if (!filtered.length) return null;

  // قص عند نهاية أول جملة (؟ . ! ؛) أو ACCUM.MAX_WORDS أيهما أسبق — فلا يمتد الهوك
  // المتراكم على كل الفيديو في المشاريع أحادية الكتلة (سطر كابشن واحد طويل).
  let cut = Math.min(ACCUM.MAX_WORDS, filtered.length);
  for (let i = 0; i < cut; i++) {
    const t = String(filtered[i].content).trim();
    if (/[؟?!]$/.test(t)) { cut = i + 1; break; }            // سؤال/تعجّب → نهاية قاطعة
    if (i >= 4 && /[.؛]$/.test(t)) { cut = i + 1; break; }   // نقطة بعد 5 كلمات (تفادي ASR)
  }
  const raw = filtered.slice(0, cut);
  if (!raw.length) return null;

  const n = raw.length;
  const nLines = Math.max(1, Math.min(3, Math.ceil(n / 4)));
  const per = Math.ceil(n / nLines);
  const lines = [];
  for (let i = 0; i < n; i += per) lines.push(raw.slice(i, i + per));
  const big = lines.length <= 1 ? 0 : (lines.length === 2 ? 1 : Math.round((lines.length - 1) / 2));

  // مقياس خط حتمي يمنع خروج السطر خارج الفريم: نقدّر عرض أطول سطر بالأحرف (كلمات
  // التوكيد أعرض بسبب الكشيدة) ونصغّر الخط لو تجاوز الحد. حتمي (بلا قياس DOM) فالمعاينة
  // == الرندر دائماً. لو الكلام كثير: 3 أسطر (موجود) + تصغير خط طفيف بدل الخروج.
  const lineChars = (ws) => ws.reduce((s, w) => s + String(w.content).length + (w.emph ? 3 : 0) + 1, 0);
  const widest = Math.max(1, ...lines.map(lineChars));
  const MAX_LINE_CHARS = 18;
  const fontScale = widest > MAX_LINE_CHARS ? Math.max(0.6, MAX_LINE_CHARS / widest) : 1;

  return {
    lines: lines.map((words, i) => ({ words, big: i === big })),
    start: raw[0].outStart,
    end: raw[raw.length - 1].outEnd,
    fontScale: Math.round(fontScale * 1000) / 1000,
  };
}

// يجمع كلمات الجملة الأولى عبر عدة captions (الكابشن مقسّم لأسطر 2–4 كلمات)
// حتى أول علامة نهاية (؟!، أو .؛ بعد ≥5 كلمات) أو MAX_WORDS — فيغطّي الهوك
// الجملة كاملة لا أول سطر فقط. يرجّع caption مدمج صالح لـ buildHookLines.
export function mergeFirstSentence(captions, maxWords = ACCUM.MAX_WORDS) {
  const words = [];
  let startTime = null, endTime = null;
  for (const c of (captions || [])) {
    for (const w of (c.words || [])) {
      const st = w.globalStart ?? w.startTime ?? c.startTime;
      const en = w.globalEnd ?? w.endTime ?? c.endTime;
      if (startTime == null) startTime = st;
      endTime = en;
      words.push(w);
      const t = String(w.text || w.content || "").trim();
      if (/[؟?!]$/.test(t)) return { words, startTime, endTime };
      if (words.length >= 5 && /[.؛]$/.test(t)) return { words, startTime, endTime };
      if (words.length >= maxWords) return { words, startTime, endTime };
    }
  }
  return words.length ? { words, startTime, endTime } : null;
}
