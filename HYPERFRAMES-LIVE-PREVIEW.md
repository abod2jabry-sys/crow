# HyperFrames Live Preview Pipeline

Status: **Phase 1 + 2 done.** Phase 3 (Remotion-free export) deferred.

## What changed

The editor preview now shows motion graphics + captions LIVE, with no
rendering step. Each motion is a unique AI-designed HTML composition;
captions render directly in the React preview.

## Files

| Path | Purpose |
|------|---------|
| `public/motion/hyperframes/lib/harness.js` | Shared harness — palette, Ken Burns, fit-to-iframe, postMessage seek |
| `public/motion/hyperframes/lib/gsap.min.js` | Bundled GSAP (CDN blocked in some environments) |
| `public/motion/hyperframes/counter/index.html` | Reference composition (Phase 1 prototype, kept for fallback testing) |
| `src/app/api/project/generate-motion-html/route.js` | AI generation endpoint — Claude designs each motion's HTML |
| `src/app/api/project/regenerate-motion/route.js` | Existing prop-regen endpoint — now also clears `htmlPath` so live preview rebuilds |
| `src/app/editor/[id]/components/HyperframesMotionOverlay.jsx` | Mounts iframes over the video, drives them via postMessage |
| `src/app/editor/[id]/components/LiveCaptionsOverlay.jsx` | Renders the active caption (creator style) directly in React DOM |
| `projects/<id>/hyperframes/motion_<idx>.html` | Per-motion AI-designed HTML (cached on disk) |

## Lifecycle of a motion

1. AI pipeline writes a motion to `motion_codes.json` (existing flow)
2. Editor opens → `HyperframesMotionOverlay` sees motion has no `htmlPath`
3. Overlay POSTs `/api/project/generate-motion-html` with the motion index
4. Endpoint reads `final_segments.json`, finds the spoken text for this
   motion's segment, builds an Arabic prompt with full context (segment
   text, motion description, focal keyword, palette seed, duration), calls
   Claude to design a `<script>HF.boot({ build({ ... }){ /* free */ } })</script>`
5. Endpoint writes the HTML to `projects/<id>/hyperframes/motion_<idx>.html`
   and stamps `motion.htmlPath`
6. Endpoint dispatches `hf:project-changed` window event → page refetches
   the project → React state has `htmlPath` → iframe mounts
7. Iframe sends `hf-ready` postMessage → overlay sends current playhead
8. Each `currentTime` change → overlay sends `{type:'seek', time}` →
   iframe's harness calls `tl.seek(time, false)` → AI's onUpdate callbacks
   compute eased values from `tl.time()` and update the DOM

## When motions are regenerated

- A motion has no `htmlPath` (first time the editor sees it)
- The AI props/description are regenerated (regenerate-motion clears
  `htmlPath` so the next overlay render re-triggers generation)

## Motion vs caption visual coordination

Captions hide while a motion is on screen — `LiveCaptionsOverlay` reads
the same `computeOverlayPlan` output as the Remotion render, so the
hide/show windows match the export.

## What still uses Remotion

- Final video export (`final_output.mp4`). Remotion + AWS Lambda pipeline
  remains untouched. Phase 3 of the migration plan replaces this with a
  HyperFrames-based render server.
- `MotionLibrary.jsx` patterns. Each pattern is still rendered at export
  time via `MOTION_COMPONENTS`. The live preview no longer uses them.

## Authoring rules for AI-generated motion HTML

The harness wraps every composition in a 1080×1920 portrait stage with a
background image and Ken Burns. The AI's `build` function writes inside.

Hard rules baked into the prompt:

- One `<script>` tag with `HF.boot({ build({ layers, c, params, tl, dur, autoFit, W, H }) { ... } })`
- No external scripts, fonts, or stylesheets
- No `setInterval` / `requestAnimationFrame` — animations live on `tl`
- Numeric counters use the `tl.time()` + `gsap.parseEase()` pattern, never
  `tl.to(plain_object, { val, onUpdate })` — the latter doesn't tick
  during paused-timeline seek

## Known limitations

- The AI can produce HTML that doesn't render correctly. There is no
  schema validation yet — broken compositions just fail silently in the
  iframe (the `<video>` shows through).
- Captions use the `creator` style only. Other styles
  (`wordbyword`, `karaoke`, etc.) are not yet ported to the live preview.
- The first time a project loads, motion HTML generation takes a few
  seconds per motion (Claude latency). Iframes mount as each generation
  completes via the `hf:project-changed` event.
