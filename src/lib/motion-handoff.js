// motion-handoff.js
// Shared, resolution-independent Kinetic Handoff math for TEMPLATE motions (m14).
// (Supersedes kinetic-handoff.js, which got locked at the filesystem level.)
//
// The renderer applies the handoff to #cut via GSAP tweens; the editor preview
// applies the SAME motion to the live <video> via a requestAnimationFrame loop.
// Both read HANDOFF_TIMING below and express the slide as a PERCENT of the frame
// width (HANDOFF_SLIDE_PCT) with the same power2 easing → preview == render.
//
//   ENTRY: zoom 1.0→SCALE, then slide x 0→-SLIDE% (both power2.in), then CUT.
//   HOLD : x -SLIDE%, scale SCALE for [T0, SC) — hidden behind the opaque scene.
//   EXIT : instant jump to x +SLIDE% scale SCALE at SC,
//          slide x →0 then zoom →1.0 (both power2.out).
//
//   T0 = motion startSec (scene reveal) · SC = motion endSec (scene cleared).
//
// Durations are longer than the skill's 0.3-0.4s — at that speed the camera pan
// was too quick to register. Tweak HANDOFF_TIMING; preview + render update together.

export const HANDOFF_SCALE = 1.2;
export const HANDOFF_SLIDE_PCT = (80 / 1080) * 100; // 7.4074% — mirrors x:-80 on a 1080px stage

export const HANDOFF_TIMING = {
  zoomInDur: 0.5,   // push-in zoom length
  slideInDur: 0.6,  // entry slide length (also its lead, so the slide ends exactly at the cut)
  slideOutDur: 0.6, // exit slide-back length
  zoomOutDur: 0.5,  // exit zoom-out length
  zoomOutLag: 0.3,  // exit zoom starts this long after the scene clears
};
// Entry zoom starts (slideInDur + zoomInDur) before the cut: zoom runs first,
// then the slide finishes right at T0.
export const HANDOFF_ZOOM_IN_LEAD = HANDOFF_TIMING.slideInDur + HANDOFF_TIMING.zoomInDur;

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const power2In = (t) => t * t;
const power2Out = (t) => 1 - (1 - t) * (1 - t);

function handoffForMotion(T0, SC, ct) {
  const T = HANDOFF_TIMING;
  const zoomInStart = T0 - HANDOFF_ZOOM_IN_LEAD;
  const slideInStart = T0 - T.slideInDur;

  // ENTRY [zoomInStart, T0)
  if (ct >= zoomInStart && ct < T0) {
    const sK = clamp01((ct - zoomInStart) / T.zoomInDur);
    const scale = 1 + (HANDOFF_SCALE - 1) * power2In(sK);
    let xPct = 0;
    if (ct >= slideInStart) {
      const xK = clamp01((ct - slideInStart) / T.slideInDur);
      xPct = -HANDOFF_SLIDE_PCT * power2In(xK);
    }
    return { scale, xPct };
  }
  // HOLD [T0, SC)
  if (ct >= T0 && ct < SC) return { scale: HANDOFF_SCALE, xPct: -HANDOFF_SLIDE_PCT };
  // EXIT [SC, exitEnd]
  const exitEnd = SC + Math.max(T.slideOutDur, T.zoomOutLag + T.zoomOutDur);
  if (ct >= SC && ct <= exitEnd) {
    const xK = clamp01((ct - SC) / T.slideOutDur);
    const xPct = HANDOFF_SLIDE_PCT * (1 - power2Out(xK)); // +SLIDE% → 0
    let scale = HANDOFF_SCALE;
    if (ct >= SC + T.zoomOutLag) {
      const sK = clamp01((ct - (SC + T.zoomOutLag)) / T.zoomOutDur);
      scale = HANDOFF_SCALE - (HANDOFF_SCALE - 1) * power2Out(sK); // SCALE → 1.0
    }
    return { scale, xPct };
  }
  return null;
}

// motions: [{ startSec, endSec }] — TEMPLATE motions WITHOUT noKineticHandoff.
export function computeHandoffTransform(motions, ct) {
  for (const m of motions || []) {
    const r = handoffForMotion(m.startSec, m.endSec, ct);
    if (r) return r;
  }
  return { scale: 1, xPct: 0 };
}

export function handoffTransformCss(motions, ct) {
  const { scale, xPct } = computeHandoffTransform(motions, ct);
  if (scale === 1 && xPct === 0) return null;
  return `translateX(${xPct.toFixed(3)}%) scale(${scale.toFixed(4)})`;
}
