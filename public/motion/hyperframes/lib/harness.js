// Shared HyperFrames harness for the live-preview overlays.
// Provides: palette table, query parsing, stage-fit, postMessage seek/play
// hooks, and a small GSAP timeline factory. Each motion HTML file calls
// HF.boot({ build(stage, params, c, tl) { ... } }) to wire itself in.
//
// This file is the porting glue between MotionLibrary.jsx (Remotion source)
// and the HyperFrames previews. The patterns themselves are 1:1 ports —
// we don't redesign here. Anything that drifts visually between the two
// is a bug in the port, not a deliberate change.

(function (global) {
  // Mirror of MotionLibrary.jsx BACKGROUNDS (do not change). Kept inline
  // so each composition is self-contained and matches Remotion exactly.
  const BACKGROUNDS = [
    { file: "/backgrounds/IMG_2946.JPG", tone: "light", text: "#1a1a1a", textSub: "#4a4a4a", accent: "#7a5236", highlight: "#c9a04e", highlightText: "#ffffff", shape: "rgba(0,0,0,0.08)" },
    { file: "/backgrounds/IMG_2947.JPG", tone: "dark",  text: "#ffffff", textSub: "#E3DABB", accent: "#E8C547", highlight: "#E8C547", highlightText: "#1a1a1a", shape: "rgba(255,255,255,0.12)" },
    { file: "/backgrounds/IMG_2948.JPG", tone: "dark",  text: "#ffffff", textSub: "#B0E4CC", accent: "#E8814C", highlight: "#E8814C", highlightText: "#ffffff", shape: "rgba(255,255,255,0.10)" },
    { file: "/backgrounds/IMG_2949.JPG", tone: "light", text: "#1a3a2a", textSub: "#5C7548", accent: "#b8860b", highlight: "#b8860b", highlightText: "#ffffff", shape: "rgba(0,0,0,0.06)" },
    { file: "/backgrounds/IMG_2950.JPG", tone: "dark",  text: "#ffffff", textSub: "#F4EAC8", accent: "#c9a04e", highlight: "#c9a04e", highlightText: "#1a1a1a", shape: "rgba(255,255,255,0.10)" },
    { file: "/backgrounds/IMG_2951.JPG", tone: "dark",  text: "#ffffff", textSub: "#E3DABB", accent: "#d4a843", highlight: "#d4a843", highlightText: "#1a1a1a", shape: "rgba(255,255,255,0.10)" },
    { file: "/backgrounds/IMG_2952.JPG", tone: "light", text: "#1a1a1a", textSub: "#4a4a4a", accent: "#a67c00", highlight: "#a67c00", highlightText: "#ffffff", shape: "rgba(0,0,0,0.07)" },
  ];

  // Mirror of KEN_BURNS preset table (per-bg drift directions).
  const KEN_BURNS = [
    { scaleFrom: 1.10, scaleTo: 1.05, xFrom:   0, xTo: -22 },
    { scaleFrom: 1.05, scaleTo: 1.10, xFrom:  18, xTo:   0 },
    { scaleFrom: 1.09, scaleTo: 1.05, xFrom: -16, xTo:  14 },
    { scaleFrom: 1.05, scaleTo: 1.09, xFrom:   0, xTo:  20 },
    { scaleFrom: 1.11, scaleTo: 1.05, xFrom:  20, xTo:   0 },
    { scaleFrom: 1.05, scaleTo: 1.11, xFrom:   0, xTo: -16 },
    { scaleFrom: 1.09, scaleTo: 1.05, xFrom: -14, xTo:   0 },
  ];

  const W = 1080, H = 1920;

  function getBg(seed) {
    return BACKGROUNDS[Math.abs(seed | 0) % BACKGROUNDS.length];
  }
  function getKenBurns(seed) {
    return KEN_BURNS[Math.abs(seed | 0) % KEN_BURNS.length];
  }

  // Auto-fit helper — same shape as MotionLibrary.jsx.
  function autoFit(text, baseSize, maxChars) {
    maxChars = maxChars || 12;
    const len = [...(text || "")].length;
    if (len <= maxChars) return baseSize;
    const ratio = maxChars / len;
    return Math.max(Math.round(baseSize * 0.55), Math.round(baseSize * ratio));
  }

  // Parse standard query params + everything else as raw strings. Baked
  // params (set on window before harness loads) take precedence — the
  // generator API uses this to pass bgSeed/duration without URL params.
  function readParams() {
    const baked = global.HF_BAKED_PARAMS || {};
    const q = new URLSearchParams(location.search);
    const out = {};
    for (const [k, v] of q.entries()) out[k] = v;
    Object.assign(out, baked);
    out.bgSeed = parseInt(out.bgSeed ?? "0", 10) || 0;
    out.duration = parseFloat(out.duration ?? "3") || 3;
    return out;
  }

  // Build the standard portrait stage with a background image + Ken Burns.
  // Returns { stage, c, kb } so the caller can append overlay layers.
  function mountStage(parent, bgSeed) {
    const c = getBg(bgSeed);
    const kb = getKenBurns(bgSeed);

    parent.innerHTML = `
      <div id="hf-fit" style="position:absolute;inset:0;overflow:hidden;">
        <div id="hf-stage" style="position:absolute;left:50%;top:50%;width:${W}px;height:${H}px;overflow:hidden;direction:rtl;transform:translate(-50%,-50%) scale(1);transform-origin:center center;">
          <img id="hf-bg" src="${c.file}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;will-change:transform;" />
          <div id="hf-layers" style="position:absolute;inset:0;"></div>
        </div>
      </div>
    `;
    const fit = parent.querySelector("#hf-fit");
    const stage = parent.querySelector("#hf-stage");
    const layers = parent.querySelector("#hf-layers");
    function refit() {
      const sx = fit.clientWidth / W;
      const sy = fit.clientHeight / H;
      const s = Math.min(sx, sy);
      stage.style.transform = `translate(-50%,-50%) scale(${s})`;
    }
    window.addEventListener("resize", refit);
    refit();
    return { stage, layers, c, kb, W, H };
  }

  // Add a Ken Burns tween to the timeline so the bg never freezes.
  function addKenBurns(tl, kb, duration) {
    gsap.set("#hf-bg", { scale: kb.scaleFrom, x: kb.xFrom });
    tl.to("#hf-bg",
      { scale: kb.scaleTo, x: kb.xTo, duration, ease: "sine.inOut" }, 0);
  }

  // Create paused timeline + wire postMessage(seek/play/pause).
  // `extraSeek` is invoked with the timeline time — use it for tweens whose
  // onUpdate doesn't fire reliably during paused-timeline seeks (e.g. plain
  // JS object tweens, see counter pattern).
  function makeTimeline(duration, extraSeek) {
    const tl = gsap.timeline({ paused: true });
    function applySeek(t) {
      const clamped = Math.max(0, Math.min(duration, Number(t) || 0));
      // suppressEvents=false: critical so the timeline's onUpdate fires.
      // GSAP defaults suppressEvents=true on seek which silently skips
      // onUpdate — many AI-generated compositions drive their counters
      // via tl.eventCallback("onUpdate", ...) and would freeze otherwise.
      tl.seek(clamped, false);
      tl.pause();
      if (extraSeek) extraSeek(clamped);
    }
    window.addEventListener("message", (e) => {
      const m = e.data;
      if (!m || typeof m !== "object") return;
      if (m.type === "seek") {
        applySeek(m.time);
        // After seek, wait two animation frames so the browser has actually
        // painted the new state — then notify the parent. Remotion's render
        // pipeline uses this signal to know when it's safe to screenshot the
        // iframe (delayRender → continueRender). Without the wait the
        // capture lands on the previous frame's pixels.
        const seq = (typeof m.seq === "number") ? m.seq : null;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ type: "hf-frame-rendered", seq, time: m.time }, "*");
            }
          });
        });
      } else if (m.type === "play") tl.play();
      else if (m.type === "pause") tl.pause();
    });
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "hf-ready", motion: location.pathname }, "*");
    }
    // Expose the timeline + applySeek synchronously on the iframe's
    // window so the master HyperFrames composition can drive seeks
    // directly during render — postMessage is async and HF screenshots
    // before the message arrives, leaving every motion frozen at t=0
    // in the exported MP4. Direct calls avoid that race.
    global.__HF_MOTION_API = { tl, applySeek, duration };
    return { tl, applySeek };
  }

  // High-level helper: builds stage + timeline + Ken Burns; calls the
  // caller's `build(stage, params, c, tl, layers)` to populate layers.
  function boot(spec) {
    const params = readParams();
    const { stage, layers, c, kb } = mountStage(document.body, params.bgSeed);
    const dur = params.duration;
    let extraSeekFn = null;
    function setExtraSeek(fn) { extraSeekFn = fn; }
    const { tl, applySeek } = makeTimeline(dur, (t) => extraSeekFn && extraSeekFn(t));
    addKenBurns(tl, kb, dur);
    const ctx = { stage, layers, c, kb, params, tl, dur, W, H, autoFit, setExtraSeek };
    spec.build(ctx);
    // Seed at t=0 so the initial frame is correct.
    applySeek(0);
  }

  global.HF = { BACKGROUNDS, KEN_BURNS, getBg, getKenBurns, autoFit, readParams, mountStage, addKenBurns, makeTimeline, boot, W, H };
})(window);
