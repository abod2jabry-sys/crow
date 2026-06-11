// kinetic-handoff.js
// Shared, resolution-independent Kinetic Handoff math for TEMPLATE motions (m14).
//
// The renderer applies the handoff to #cut via GSAP tweens; the editor preview
// applies the SAME motion to the live <video> via a CSS transform driven by
// currentTime. To guarantee preview == render, both express the slide as a
// PERCENT of the frame width (80px on the skill's 1080px stage = 7.407%) and use
// the same power2 easing — so the shift looks identical regardless of the
// preview's scaled-down size.
//
//   ENTRY: zoom 1.0→1.2 over [T0-0.7, T0-0.3] (power2.in),
//          slide x 0→-7.407% over [T0-0.3, T0] (power2.in), then INSTANT CUT.
//   HOLD : x -7.407%, scale 1.2 for [T0, SC) — hidden behind the opaque scene.
//   EXIT : instant jump to x +7.407% scale 1.2 at SC,
//          slide x →0 over [SC, SC+0.4] (power2.out),
//          zoom →1.0 over [SC+0.3, SC+0.6] (power2.out).
//
//   T0 = motion startSec (scene reveal) · SC = motion endSec (scene cleared).

export const HANDOFF_SCALE = 1.2;
export const HANDOFF_SLIDE_PCT = (80 / 1080) * 100; // 7.4074% — mirrors x:-80 on a 1080px stage

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const power2In = (t) => t * t;
const power2Out = (t) => 1 - (1 - t) * (1 - t);

// Transform for a single motion at time `ct`, or null when ct is outside the
// handoff windows (entry / hold / exit).
function handoffForMotion(T0, SC, ct) {
  // ENTRY [T0-0.7, T0)
  if (ct >= T0 - 0.7 && ct < T0) {
    const sK = clamp01((ct - (T0 - 0.7)) / 0.4);
    const scale = 1 + (HANDOFF_SCALE - 1) * power2In(sK);
    let xPct = 0;
    if (ct >= T0 - 0.3) {
      const xK = clamp01((ct - (T0 - 0.3)) / 0.3);
      xPct = -HANDOFF_SLIDE_PCT * power2In(xK);
    }
    return { scale, xPct };
  }
  // HOLD [T0, SC) — held at the entry end-state (covered by the scene).
  if (ct >= T0 && ct < SC) return { scale: HANDOFF_SCALE, xPct: -HANDOFF_SLIDE_PCT };
  // EXIT [SC, SC+0.7]
  if (ct >= SC && ct <= SC + 0.7) {
    const xK = clamp01((ct - SC) / 0.4);
    const xPct = HANDOFF_SLIDE_PCT * (1 - power2Out(xK)); // +7.407% → 0
    let scale = HANDOFF_SCALE;
    if (ct >= SC + 0.3) {
      const sK = clamp01((ct - (SC + 0.3)) / 0.3);
      scale = HANDOFF_SCALE - (HANDOFF_SCALE - 1) * power2Out(sK); // 1.2 → 1.0
    }
    return { scale, xPct };
  }
  return null;
}

// motions: [{ startSec, endSec }] — only TEMPLATE motions WITHOUT noKineticHandoff.
// Returns { scale, xPct }; identity { scale:1, xPct:0 } when no handoff is active.
export function computeHandoffTransform(motions, ct) {
  for (const m of motions || []) {
    const r = handoffForMotion(m.startSec, m.endSec, ct);
    if (r) return r;
  }
  return { scale: 1, xPct: 0 };
}

// Convenience for inline styles: a CSS transform string, or null when identity.
export function handoffTransformCss(motions, ct) {
  const { scale, xPct } = computeHandoffTransform(motions, ct);
  if (scale === 1 && xPct === 0) return null;
  return `translateX(${xPct.toFixed(3)}%) scale(${scale.toFixed(4)})`;
}
