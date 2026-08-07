export const CAPTION_STYLES = [
  {
    id: "netflix",
    name: "نتفليكس",
    desc: "نص على خلفية شفافة — كلاسيكي ومقروء",
    preview: { bg: "rgba(0,0,0,0.65)", color: "#fff", radius: "6px", padding: "4px 8px", fontSize: "8px" },
  },
  {
    id: "creator",
    name: "كونتنت كريتور",
    desc: "كلمة كلمة مع حركة من تحت لفوق",
    preview: { bg: "transparent", color: "#fff", radius: "0", padding: "4px", fontSize: "10px", shadow: true },
  },
  {
    id: "wordbyword",
    name: "كلمة كلمة",
    desc: "كلمة واحدة كبيرة بكل لحظة",
    preview: { bg: "transparent", color: "#fff", radius: "0", padding: "4px", fontSize: "14px", shadow: true, bold: true },
  },
  {
    id: "dynamic",
    name: "توزيع متغيّر",
    desc: "كل جملة بشكل مختلف — أحجام متفاوتة وكلمة مميّزة",
    preview: { bg: "transparent", color: "#FFD23F", radius: "0", padding: "4px", fontSize: "12px", shadow: true, bold: true },
  },
  {
    id: "highlight",
    name: "هايلايت",
    desc: "بلا حركة — جملة على خلفية بيضاء ونص أسود",
    preview: { bg: "#ffffff", color: "#000000", radius: "3px", padding: "4px 8px", fontSize: "9px", bold: true },
  },
  {
    // م١٩: ستايل Dialogue — سطرين فوق بعض يظهرون معاً (بدون هدلاين).
    id: "dialogue",
    name: "حوار (سطرين)",
    desc: "جملتين فوق بعض — يدخلون معاً، بدون هدلاين",
    preview: { bg: "transparent", color: "#fff", radius: "0", padding: "4px", fontSize: "11px", shadow: true, bold: true },
  },
];

export const HEADLINE_STYLES = [
  {
    id: "dark",
    name: "هايلايت",
    desc: "نص أبيض مع هايلايت رمادي نصفي — أعلى الشاشة",
    preview: { bg: "rgba(50,50,50,0.85)", color: "#fff", highlightHeight: "45%" },
  },
  {
    id: "white",
    name: "TikTok",
    desc: "نص أسود على خلفية بيضاء — أعلى الشاشة",
    preview: { bg: "#fff", color: "#000", highlightHeight: "100%" },
  },
  {
    id: "yellow",
    name: "ثمانية",
    desc: "نص أسود على خلفية صفراء — فوق الكابشن",
    preview: { bg: "#FFE500", color: "#000", highlightHeight: "100%" },
  },
];

export function formatTime(sec) {
  if (!sec || isNaN(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec % 1) * 10);
  return `${m}:${s.toString().padStart(2, "0")}.${ms}`;
}

// طلب المستخدم: عند سحب قالب موشن/لقطة بيرول من الشريط الجانبي، ما يبي صورة
// المتصفح الافتراضية (لقطة من العنصر نفسه) تتبع المؤشر — يبي بس كليب التمويه
// الظاهر بالتايم لاين (Timeline.jsx). استدعِها أول سطر بكل onDragStart.
export function hideDragImage(e) {
  const img = new Image();
  img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  e.dataTransfer.setDragImage(img, 0, 0);
}

// dataTransfer.getData() محجوب أثناء dragover لأمان المتصفح (يشتغل فقط عند
// drop)، لكن dataTransfer.types (أسماء الأنواع بلا قيمها) مقروءة طول السحب —
// نشفّر مدة العنصر المسحوب داخل اسم نوع MIME وهمي حتى يقدر كليب التمويه
// بالتايم لاين (Timeline.jsx) يعرض عرضه/مدته الحقيقية أثناء السحب لا مدة
// تخمينية ثابتة. استدعِها بعد hideDragImage بكل onDragStart إذا المدة معروفة.
export function setDragDuration(e, seconds) {
  const s = Math.max(0.1, Number(seconds) || 3);
  e.dataTransfer.setData(`application/x-hf-dur-${s}`, "");
}

export function readDragDuration(e, fallback = 3) {
  const types = e.dataTransfer?.types;
  if (!types) return fallback;
  const t = Array.from(types).find((x) => x.startsWith("application/x-hf-dur-"));
  if (!t) return fallback;
  const v = parseFloat(t.slice("application/x-hf-dur-".length));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
