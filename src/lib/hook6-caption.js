// hook6-caption — منطق مشترك لكابشن «هوك ٦» (سطرين مضيء + هايلايت رمادي).
// المعاينة (LiveHook6Overlay) والرندر (render-hyperframes) يستهلكانه حرفياً
// ⇒ معاينة==رندر. يعيد استخدام buildHookLines/mergeFirstSentence (تقسيم الجملة
// واختيار الكلمة المميزة emph) من accum-hook.
import { buildHookLines, mergeFirstSentence } from "@/lib/accum-hook";

// قيم الستايل بوحدات cqh/cqw (نفس وحدات الموقع) — مطابقة لستايل «حوار» + توهّج.
export const HOOK6 = {
  FONT_CQH: 4.583,
  WEIGHT: 900,
  SLOT0_BOTTOM_CQH: 28.125, // السطر العلوي
  SLOT1_BOTTOM_CQH: 21.875, // السطر السفلي
  ENTER_DUR: 1.0,
  ENTER_FROM_X_CQW: 22, // السطر العلوي يدخل من اليمين
  ENTER_FROM_Y_CQH: 4.5, // السطر السفلي يدخل من تحت
  // الهايلايت الرمادي الشفاف (يُرسم يمين→يسار).
  HL_COLOR: "rgba(130,130,130,.42)",
  HL_DRAW_DUR: 0.45,
  HL_DELAY: 0.4, // يظهر بعد بداية الكلمة المميزة بجزء من الثانية
};

// توهّج النص (أبيض دافئ). طبقات بوحدة cqh رقمية — مصدر واحد للمعاينة والرندر.
// len(n) يحوّل n من cqh إلى وحدة الجهة (cqh في المعاينة، px في الرندر).
const GLOW_LAYERS = [
  [0.47, "rgba(255,255,255,.95)"],
  [1.25, "rgba(255,255,255,.65)"],
  [2.6, "rgba(255,232,170,.5)"],
];
export function glowString(len) {
  const blurs = GLOW_LAYERS.map(([b, c]) => `0 0 ${len(b)} ${c}`);
  blurs.push(`0 ${len(0.31)} ${len(0.31)} rgba(0,0,0,.55)`);
  return blurs.join(",");
}

// يرجّع صفحات، كل صفحة سطران كحد أقصى:
//   { pages:[{ lines:[{ words:[{content,outStart,outEnd,emph}], start }], start, end }], end }
// كان يقصّ لأول سطرين فقط، والسطر العريض يلتفّ في الـDOM لسطرين بصريين (الجملة
// الطويلة تطلع ٣+ أسطر). الآن: إعادة تقسيم بميزانية أحرف حتمية (نفس تقدير
// accum-hook، بلا قياس DOM ⇒ معاينة==رندر) فلا يلتفّ أي سطر أبداً، والجملة
// الطويلة تتوزّع صفحات: يظهر سطران، يختفيان، يظهر اللذان بعدهما.
const H6_MAX_LINE_CHARS = 18;
export function buildHook6(captions) {
  const h = buildHookLines(mergeFirstSentence(captions || []));
  if (!h) return null;

  // كل كلمات الهوك بالترتيب ثم إعادة تقسيم أسطر بميزانية أحرف (كلمات التوكيد
  // أعرض بسبب الكشيدة → +3).
  const words = h.lines.flatMap((l) => l.words);
  const wLen = (w) => String(w.content).length + (w.emph ? 3 : 0) + 1;
  const lines = [];
  let cur = [], chars = 0;
  for (const w of words) {
    const wl = wLen(w);
    if (cur.length && chars + wl > H6_MAX_LINE_CHARS) { lines.push(cur); cur = []; chars = 0; }
    cur.push(w); chars += wl;
  }
  if (cur.length) lines.push(cur);
  if (!lines.length) return null;

  const mkLine = (ws) => ({ words: ws, start: ws[0]?.outStart ?? h.start });
  const pages = [];
  for (let i = 0; i < lines.length; i += 2) {
    pages.push({ lines: lines.slice(i, i + 2).map(mkLine) });
  }
  pages.forEach((p, i) => {
    p.start = p.lines[0].start;
    // الصفحة تختفي لحظة بدء الصفحة التالية؛ الأخيرة تمتد لنهاية الهوك.
    p.end = i + 1 < pages.length ? (pages[i + 1].lines[0].start ?? h.end) : h.end;
  });

  return { pages, lines: pages[0].lines, end: h.end };
}
