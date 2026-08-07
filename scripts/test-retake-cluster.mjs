// Test harness for the deterministic retake-cluster collapser.
// Validates against REAL project data before wiring into the pipeline.
//   node scripts/test-retake-cluster.mjs <projectId> [projectId...]
import { readFileSync } from "fs";
import { join } from "path";

// ── normalization (mirrors programmaticDedup's fuzzyTokens) ──
const arabicNormToken = (s) => {
  let t = (s || "").toLowerCase();
  t = t.replace(/[ً-ْٰ]/g, "");
  t = t.replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
  t = t.replace(/[^؀-ۿa-z0-9\s]/g, " ").trim();
  t = t.replace(/\s+/g, " ");
  t = t.replace(/^(ف|و|ب|ل|ال)+/, "");
  return t;
};
const fuzzyTokens = (text) => (text || "")
  .split(/\s+/)
  .flatMap(t => arabicNormToken(t).split(/\s+/))
  .filter(Boolean);

// stopwords that recur naturally and must NOT count as an anchor
const STOP = new Set("يعني ممكن طبعا بس هو هي هي اللي الي وش ايش انا انت احنا هذا هاي هاد هيك كذا عشان علي في من الي مع كل لك لكم عم".split(/\s+/));
const contentTokens = (text) => {
  const seen = new Set();
  for (const t of fuzzyTokens(text)) {
    if (t.length >= 3 && !STOP.has(t)) seen.add(t);
  }
  return seen;
};
const isFragment = (text) => {
  const t = (text || "").trim();
  // ends with a dash/ellipsis (broken restart) or is very short
  return /[–—\-…]$|…/.test(t) || fuzzyTokens(t).length <= 4;
};

// ── the collapser (pure: returns array of indices to remove) ──
function collapseRetakeClusters(blocks, keepMask) {
  const GAP = 10;        // max seconds between successive cluster members
  const MIN_MEMBERS = 3; // need at least 3 takes to call it a retake cluster
  const remove = [];
  const removed = new Set();

  const keptIdx = blocks.map((_, i) => i).filter(i => keepMask[i] && !removed.has(i));

  for (let a = 0; a < keptIdx.length; a++) {
    const i = keptIdx[a];
    if (removed.has(i)) continue;
    const ci = contentTokens(blocks[i].text);
    if (ci.size < 2) continue;

    // grow a time-contiguous run starting at i
    const run = [i];
    let lastEnd = blocks[i].end;
    for (let b = a + 1; b < keptIdx.length; b++) {
      const j = keptIdx[b];
      if (removed.has(j)) continue;
      if (blocks[j].start - lastEnd > GAP) break;
      run.push(j);
      lastEnd = blocks[j].end;
    }
    if (run.length < MIN_MEMBERS) continue;

    // token frequency across run members
    const freq = new Map();
    for (const m of run) for (const t of contentTokens(blocks[m].text)) freq.set(t, (freq.get(t) || 0) + 1);
    const need = Math.max(3, Math.ceil(run.length * 0.5));
    const anchor = new Set([...freq.entries()].filter(([, c]) => c >= need).map(([t]) => t));
    if (anchor.size < 2) continue;

    // candidate members: carry ≥2 anchor tokens, OR are broken fragments
    // carrying ≥1 anchor token (incomplete restarts of the same line)
    const members = run.filter(m => {
      const cm = contentTokens(blocks[m].text);
      const hit = [...cm].filter(t => anchor.has(t)).length;
      return hit >= 2 || (isFragment(blocks[m].text) && hit >= 1);
    });
    if (members.length < MIN_MEMBERS) continue;

    // best take = the LAST complete (non-fragment) member; fallback last member
    const complete = members.filter(m => !isFragment(blocks[m].text));
    const keep = (complete.length ? complete : members)[(complete.length ? complete : members).length - 1];
    const keepTokens = contentTokens(blocks[keep].text);

    // Aggressiveness scales with cluster size:
    //   BIG (≥5 members on one anchor) = unmistakable retake hammering → collapse
    //     every member to the best take.
    //   SMALL (3-4) = could be a worked example / list that shares vocabulary
    //     (e.g. a computation that reuses the same words with different numbers).
    //     Only remove broken fragments (no payload) + complete members that are
    //     near-identical to the kept take (≥70% of their content is in `keep`).
    const BIG = members.length >= 5;
    for (const m of members) {
      if (m === keep) continue;
      const frag = isFragment(blocks[m].text);
      let drop = false, why = "";
      if (frag) { drop = true; why = "fragment"; }
      else if (BIG) { drop = true; why = "big-cluster"; }
      else {
        const cm = contentTokens(blocks[m].text);
        const coverByKeep = cm.size ? [...cm].filter(t => keepTokens.has(t)).length / cm.size : 0;
        if (coverByKeep >= 0.7) { drop = true; why = `cover ${coverByKeep.toFixed(2)}`; }
      }
      if (drop) { remove.push({ idx: m, keep, why, size: members.length }); removed.add(m); }
    }
  }
  return remove;
}

// ── run against projects ──
const PROJ_DIR = join(process.cwd(), "projects");
const ids = process.argv.slice(2);
if (!ids.length) { console.error("usage: node scripts/test-retake-cluster.mjs <id> [id...]"); process.exit(1); }

for (const id of ids) {
  let blocks;
  try { blocks = JSON.parse(readFileSync(join(PROJ_DIR, id, "speech_blocks.json"), "utf8")); }
  catch (e) { console.log(`\n### ${id}: no speech_blocks.json (${e.message})`); continue; }
  // start from "all keep" (worst case — what programmatic passes would see fresh)
  const keepMask = blocks.map(() => true);
  const rem = collapseRetakeClusters(blocks, keepMask);
  console.log(`\n### ${id} — ${blocks.length} blocks, collapser removes ${rem.length}`);
  for (const r of rem) {
    const t = (blocks[r.idx].text || "").slice(0, 56);
    console.log(`  - remove [${r.idx}] (→${r.keep}, ${r.why}, cluster=${r.size})  "${t}"`);
  }
  if (!rem.length) console.log("  (no retake clusters detected)");
}
