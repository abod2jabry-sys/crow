import { NextResponse } from "next/server";
import { buildMotionTemplate, isKnownTemplate } from "@/lib/motion-builder";

export const dynamic = "force-dynamic";

// preview-motion-template — يبني قالباً مستقلاً (بلا مشروع) بنص افتراضي ويُرجِع
// HTML. الوضع الافتراضي: يشتغل لوب على نافذته المرئية [cutLocal→clearedLocal]
// لمعاينة hover. مع ?still=1: يثبّت فريماً واحداً مستقراً (لالتقاط صورة القالب).
// نفس buildMotionTemplate المستعمل في الرندر → ما نشوفه هو الموشن الحقيقي.

const DEFAULT_IMG = "/backgrounds/bg-03.jpg";

const DEFAULTS = {
  "gold-price": { words: ["نزل", "سعر", "الذهب", "إلى", "النصف"], highlight_idx: 4 },
  "icon-callout": { words: ["فكرة", "سريعة"], highlight_idx: 0, icon: "line-md:lightbulb-twotone" },
  "quote-paper": { words: ["إنما", "الأعمال", "بالنيات"], source: "حديث شريف" },
  "image-headline-zoom": { image: DEFAULT_IMG, words: ["عنوان", "مهم"] },
  "arrow-trail": { image: DEFAULT_IMG, words: ["أولاً", "ثانياً", "ثالثاً"] },
  "circle-pop": { image: DEFAULT_IMG, headline_words: ["منتج", "مميز"], highlight_idx: 1 },
  "circle-reveal-split": { headline: "٥٠٪ زيادة في النتائج" },
  "growth-chart": { words: ["لاحظنا", "زيادة", "في", "المبيعات"], highlight_idx: 1 },
  "news-flash": { words: ["أفضل", "موقع", "مونتاج"] },
  "doc-reveal": { title: "مشروع جديد", words: ["موقع", "يمنتج", "مقاطع", "المحتوى", "بالـ AI"] },
  "handwrite-reveal": { words: ["استديو", "استغراب"] },
  "orb-search": { words: ["ابحث", "عن", "قوالب", "موشن", "جرافيك"] },
  "torn-paper": { words: ["عرض", "خاص"] },
  "spotlight-num": { number: "1", words: ["اكتب", "هنا", "الجملة", "التي", "يقولها", "الشخص"] },
};

export function previewDefaults(template) {
  return DEFAULTS[template] || null;
}

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  const template = q.get("template");
  const still = q.get("still");
  if (!template || !isKnownTemplate(template) || !DEFAULTS[template]) {
    return new NextResponse("قالب غير معروف", { status: 404 });
  }

  let built;
  try {
    built = await buildMotionTemplate(template, DEFAULTS[template]);
  } catch (e) {
    return new NextResponse("فشل بناء القالب: " + (e?.message || String(e)), { status: 500 });
  }

  const S = Number(built.timing.cutLocal) || 0;
  const E = Number(built.timing.clearedLocal) || (S + (built.timing.visibleDuration || 3));
  const stillT = (S + 0.6 * Math.max(0.3, E - S)).toFixed(3);

  const driver = still
    ? `<script>(function(){function go(){var a=window.__HF_MOTION_API;if(!a){return setTimeout(go,30);}a.applySeek(${stillT});}go();})();</scr`+`ipt>`
    : `<script>(function(){function go(){var a=window.__HF_MOTION_API;if(!a){return setTimeout(go,30);}var S=${S.toFixed(3)},E=${E.toFixed(3)},D=Math.max(0.3,E-S),t0=null;function f(ts){if(t0==null)t0=ts;var e=S+(((ts-t0)/1000)%(D+0.6));a.applySeek(Math.min(e,E));requestAnimationFrame(f);}requestAnimationFrame(f);}go();})();</scr`+`ipt>`;

  const html = built.html.replace("</body>", driver + "</body>");
  return new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
