// project-lock.js
// Per-key async mutex + atomic JSON write.
//
// Why: when the editor opens a freshly-processed video it fires build-motion-template
// for EVERY pending motion at once. Each call does read-modify-write on the shared
// motion_codes.json. Without serialization those concurrent writes interleave and
// corrupt the file ("Unexpected non-whitespace character after JSON"), which then
// makes every subsequent build throw → motions stick on "جاري إنشاء الموشن".
//
// withProjectLock chains async critical sections per key (projectId) so they run
// one after another; writeJsonAtomic writes via a temp file + rename so a reader
// never sees a half-written file.

import { writeFile, rename } from "fs/promises";

const chains = new Map();

// Run `fn` after any previously-queued work for `key` finishes (success or fail).
// Returns fn's result. Serializes concurrent callers sharing the same key.
export function withProjectLock(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const run = prev.then(fn, fn); // run regardless of prior outcome
  // Keep the chain alive without leaking unhandled rejections.
  chains.set(key, run.then(() => {}, () => {}));
  return run;
}

export async function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
  await rename(tmp, filePath);
}
