// م١٩: منطق ستايل كابشن Dialogue (جملتين-جملتين) — مشترك بين المعاينة
// (LiveCaptionsOverlay) والرندر (render-hyperframes) حتى يبقى الشكل متطابقاً
// (قاعدة المعاينة == الرندر). منقول من سكل مونتاج هايبر build_composition.py.

// أحرف لا تقبل الاتصال يساراً — لا نضع بعدها تطويل.
const NO_LEFT_JOIN = new Set("اأإآدذرزوؤة");

// auto-tatwil: يمدّد أطول كلمة بإدخال "ـ"×count بعد أول حرف يقبل الاتصال
// يساراً. يُطبّق فقط على السطور الذهبية (الكلمات بين قوسين).
export function autoTatwil(word, count = 5) {
  if (!word || word.includes("ـ")) return word;
  for (let i = 0; i < word.length - 1; i++) {
    if (!NO_LEFT_JOIN.has(word[i])) {
      return word.slice(0, i + 1) + "ـ".repeat(count) + word.slice(i + 1);
    }
  }
  return word;
}

// يطبّق التطويل على أطول كلمة في النص (السطر الذهبي).
function tatwilLongest(text) {
  const parts = text.split(/\s+/);
  if (parts.length === 0) return text;
  let li = 0;
  for (let i = 1; i < parts.length; i++) if (parts[i].length > parts[li].length) li = i;
  parts[li] = autoTatwil(parts[li]);
  return parts.join(" ");
}

// قسّم نص سطر إلى chunks بحد أقصى maxWords كلمات.
function chunkWords(words, maxWords = 3) {
  const out = [];
  for (let i = 0; i < words.length; i += maxWords) out.push(words.slice(i, i + maxWords));
  return out;
}

// يقسّم مجموعة كلمات إلى سطرين متوازنين بالعدد (سطر فوق + سطر تحت).
// ≤3 كلمات → سطر واحد. يضمن أن السطر السفلي ما يكون كلمة وحدة.
function balancedSplit2(words) {
  if (words.length <= 3) return [words];
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid), words.slice(mid)];
}

const BOTTOM_DELAY = 0.6; // ف١٤: السطر السفلي يظهر بعد العلوي بـ 0.6ث.

// يبني أسطر Dialogue الجاهزة للعرض من الكابشن (output-time).
// كل عنصر: { text, slot(0/1), enter('right'|'bottom'), color, lineStart, pairEnd }
// ف١٣: كل زوج = جملة مقروءة (سطرين متوازنين من نفس الكلام المتتالي). السطر
// العلوي عند بداية الزوج، السفلي بعده بـ 0.8ث، والاثنان ينتهيان مع نهاية الجملة.
export function buildDialogueLines(outCaptions, gap = 0.4) {
  // 1) جمّع كلمات كل كابشن في مجموعات ≤6 كلمات (كل مجموعة = زوج سطرين).
  const chunks = [];
  for (const cap of outCaptions || []) {
    const words = cap.words && cap.words.length
      ? cap.words
      : (cap.text ? cap.text.split(/\s+/).map((c) => ({ content: c, outStart: cap.outStart, outEnd: cap.outEnd })) : []);
    if (!words.length) continue;
    for (const g of chunkWords(words, 6)) chunks.push(g);
  }
  chunks.sort((a, b) => a[0].outStart - b[0].outStart);
  if (!chunks.length) return [];

  const result = [];
  for (let ci = 0; ci < chunks.length; ci++) {
    const group = chunks[ci];
    const pairStart = group[0].outStart;
    const chunkEnd = group[group.length - 1].outEnd;
    // ف١٥: لا فراغ بين الأزواج — الزوج الحالي يبقى ظاهراً حتى يظهر التالي
    // مباشرة (بدون فترة نص فاضية). الأخير يبقى chunkEnd + 0.5.
    let pairEnd;
    if (ci < chunks.length - 1) {
      pairEnd = Math.max(pairStart + 0.6, chunks[ci + 1][0].outStart);
    } else {
      pairEnd = chunkEnd + 0.5;
    }
    // 2) قسّم لمجموعة سطرين متوازنين.
    const lineWords = balancedSplit2(group);
    lineWords.forEach((lw, li) => {
      const raw = lw.map((w) => w.content).join(" ");
      const golden = /\(.*\)/.test(raw);
      // ف١٣: تطويل أطول كلمة في كل سطر (فوق وتحت).
      const text = tatwilLongest(raw.replace(/[()]/g, "").trim());
      const isBottom = li === 1;
      const lineStart = isBottom ? Math.min(pairStart + BOTTOM_DELAY, pairEnd - 0.15) : pairStart;
      result.push({
        text,
        slot: li,
        enter: li === 0 ? "right" : "bottom",
        color: golden ? "#FFD23F" : "#ffffff",
        lineStart,
        pairEnd,
      });
    });
  }
  return result;
}

// expo.out easing (يطابق GSAP) لحركة دخول السطر.
export function expoOut(t) {
  const x = Math.max(0, Math.min(1, t));
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
}
