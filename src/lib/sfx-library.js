// Central registry for the bundled SFX library in public/sounds/.
//
// User direction (تنظيم الساوند إفكت): the stock sounds are organized into
// category sub-folders so they're easy to browse. The rest of the app keeps
// referring to each sound by its *basename only* — `sfxPath()` maps a basename
// to its real on-disk location. That keeps old projects working: their
// audio_tracks.json still store flat names like "whoosh.wav", and they resolve
// to the new "transitions/whoosh.wav" path transparently.
//
// THIS FILE IS THE SINGLE SOURCE OF TRUTH. To add/move a sound: drop the file
// into public/sounds/<category>/ and add its basename to SFX_CATEGORIES below.

// category -> the basenames that live in public/sounds/<category>/
export const SFX_CATEGORIES = {
  risers:      ["riser.wav"],                                  // build-up under hooks
  transitions: ["whoosh.wav", "motion-in.wav", "motion-out.wav"], // scene moves
  impacts:     ["hit.wav", "hit2.mp3", "burst.wav"],          // impact / accent hits
  camera:      ["shutter1.wav", "shutter2.wav"],              // shutter / sign-off clicks
};

// basename -> "category/basename" (built once from SFX_CATEGORIES).
const BASENAME_TO_PATH = Object.fromEntries(
  Object.entries(SFX_CATEGORIES).flatMap(([cat, files]) =>
    files.map((f) => [f, `${cat}/${f}`])
  )
);

// Resolve a stored filename (a bare basename OR an already-categorized path)
// to its real path under /sounds/. Unknown names fall through unchanged so a
// future/manual file never silently breaks.
export function sfxPath(filename) {
  if (!filename) return filename;
  const base = filename.split("/").pop();
  return BASENAME_TO_PATH[base] || filename;
}

// Build the public URL for a library sound, encoding each path segment so the
// "/" between folder and file is preserved (encodeURIComponent on the whole
// string would turn it into %2F and 404).
export function sfxUrl(filename, baseUrl = "") {
  const path = sfxPath(filename).split("/").map(encodeURIComponent).join("/");
  return `${baseUrl}/sounds/${path}`;
}

// role -> file + default mix settings, used by the auto-SFX placer.
// `file` stays a basename; sfxUrl()/sfxPath() handle the folder mapping.
export const SFX_LIBRARY = {
  riser:     { file: "riser.wav",      duration: 1.2,  volume: 0.35 },
  whoosh:    { file: "whoosh.wav",     duration: 0.5,  volume: 0.30 },
  hit:       { file: "hit.wav",        duration: 0.3,  volume: 0.40 },
  burst:     { file: "burst.wav",      duration: 0.4,  volume: 0.35 },
  shutter:   { file: "shutter1.wav",   duration: 0.3,  volume: 0.30 },
  // skill-port بند ١: انتقالات الموشن (المدة الكاملة — القص يبتر الصوت).
  motionIn:  { file: "motion-in.wav",  duration: 5.25, volume: 0.35 },
  motionOut: { file: "motion-out.wav", duration: 6.17, volume: 0.35 },
};
