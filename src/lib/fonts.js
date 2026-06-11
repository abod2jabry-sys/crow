// Centralized Arabic font catalog — used by Caption + Headline + UI selectors.
// To add a new font: append here, and it will appear in all selectors automatically.
// Google Fonts loaded once globally in app/layout.js via a single combined link.

export const FONTS = [
  { id: "ibm-plex", name: "IBM Plex Sans Arabic", family: "'IBM Plex Sans Arabic', Arial, sans-serif", googleFamily: "IBM+Plex+Sans+Arabic:wght@400;500;600;700", isDefault: true },
  { id: "cairo", name: "Cairo", family: "'Cairo', Arial, sans-serif", googleFamily: "Cairo:wght@400;600;700;900" },
  { id: "tajawal", name: "Tajawal", family: "'Tajawal', Arial, sans-serif", googleFamily: "Tajawal:wght@400;500;700;900" },
  { id: "almarai", name: "Almarai", family: "'Almarai', Arial, sans-serif", googleFamily: "Almarai:wght@400;700;800" },
  { id: "rubik", name: "Rubik", family: "'Rubik', Arial, sans-serif", googleFamily: "Rubik:wght@400;500;700;900" },
  { id: "noto-arabic", name: "Noto Sans Arabic", family: "'Noto Sans Arabic', Arial, sans-serif", googleFamily: "Noto+Sans+Arabic:wght@400;600;700;900" },
  { id: "amiri", name: "Amiri", family: "'Amiri', serif", googleFamily: "Amiri:wght@400;700" },
  { id: "lateef", name: "Lateef", family: "'Lateef', serif", googleFamily: "Lateef:wght@400;700;800" },
  { id: "reem-kufi", name: "Reem Kufi", family: "'Reem Kufi', sans-serif", googleFamily: "Reem+Kufi:wght@400;500;600;700" },
  { id: "markazi", name: "Markazi Text", family: "'Markazi Text', serif", googleFamily: "Markazi+Text:wght@400;500;600;700" },
];

export const DEFAULT_FONT_ID = "ibm-plex";

// Build a single Google Fonts URL that loads all fonts at once
export const GOOGLE_FONTS_URL =
  "https://fonts.googleapis.com/css2?" +
  FONTS.map((f) => `family=${f.googleFamily}`).join("&") +
  "&display=swap";

export function getFontFamily(fontId, customFonts = []) {
  // Custom uploaded fonts win over built-in Google Fonts. The picker shows
  // them at the top of the list with id `custom-<timestamp>` — so when the
  // user selects one we resolve it here and return a CSS font-family value
  // that includes the original safe-fallback chain.
  if (Array.isArray(customFonts)) {
    const custom = customFonts.find((f) => f.id === fontId);
    if (custom) {
      const safe = String(custom.name).replace(/'/g, "");
      return `'${safe}', 'IBM Plex Sans Arabic', Arial, sans-serif`;
    }
  }
  const font = FONTS.find((f) => f.id === fontId);
  return font ? font.family : FONTS.find((f) => f.id === DEFAULT_FONT_ID).family;
}

// Build a <style> string that registers each custom font via @font-face.
// Caller passes the URL builder (so the same helper works for the editor
// preview AND the render's master.html — different baseUrl logic).
export function buildCustomFontFaces(customFonts, urlForFilename) {
  if (!Array.isArray(customFonts) || customFonts.length === 0) return "";
  return customFonts.map((f) => {
    const safe = String(f.name).replace(/'/g, "");
    return `@font-face { font-family: '${safe}'; src: url('${urlForFilename(f.filename)}'); font-display: swap; }`;
  }).join("\n");
}
