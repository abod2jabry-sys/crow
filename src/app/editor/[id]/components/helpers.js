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
