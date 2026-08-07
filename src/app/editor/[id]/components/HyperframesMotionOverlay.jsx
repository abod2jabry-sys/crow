"use client";
// Live HyperFrames motion overlay — renders AI-generated compositions live
// on top of the native <video> in the editor preview.
//
// User direction (May 2026):
//   - The AI designs each motion's HTML from scratch (no preset patterns).
//   - The harness at /motion/hyperframes/lib/harness.js wires palette + Ken
//     Burns + postMessage seek; the AI fills in the visual scene.
//   - The motion-distribution rules (when/how many) are owned by the
//     existing pipeline and are not touched here.
//
// This component:
//   1. Reads project.motionCodes
//   2. For motions with a generated `htmlPath`, mounts an iframe sourcing it
//   3. Pushes the playhead position to each iframe via postMessage
//
// Motions without a generated design simply don't appear live. The owner
// triggers generation via the "صمّم الموشن بالذكاء" action on the timeline
// motion clip.

import { useEffect, useMemo, useRef } from "react";
import { computeOverlayPlan } from "@/lib/overlay-timing";

// m14: motions are built from the 8 deterministic templates (build-motion-template)
// instead of free-form AI HTML (generate-motion-html). The AI path is kept as a
// fallback for when a template build fails. Flip to false to force the old AI
// engine for the whole editor.
const USE_MOTION_TEMPLATES = true;

// POST with a hard timeout so a request never hangs forever. The first hit to a
// freshly-edited route triggers a Next.js dev compile that can stall; without a
// timeout the motion stays pending ("جاري تصميم الموشن") indefinitely.
async function postJson(url, body, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const j = await r.json();
    return { ok: r.ok, j };
  } finally {
    clearTimeout(timer);
  }
}

// Generate one motion's HTML. Templates are deterministic, so a failure is almost
// always transient (dev-compile stall / burst contention) — retry the template
// before falling back to the AI engine, which is the genuine last resort. Returns
// the parsed JSON (with `htmlPath`, or `critical`) or throws.
async function generateMotion(projectId, motionIndex) {
  if (USE_MOTION_TEMPLATES) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { ok, j } = await postJson("/api/project/build-motion-template", { projectId, motionIndex });
        if (ok && !j?.error) return { ...j, engine: j.engine || "template" };
        console.warn(`[hf] template build failed (attempt ${attempt + 1})`, motionIndex, j?.error);
      } catch (e) {
        console.warn(`[hf] template build error (attempt ${attempt + 1})`, motionIndex, e?.message);
      }
    }
    console.warn("[hf] template build exhausted retries, falling back to AI", motionIndex);
  }
  const { j } = await postJson("/api/project/generate-motion-html", { projectId, motionIndex });
  return { ...j, engine: "ai" };
}

export default function HyperframesMotionOverlay({ project, projectId: projectIdProp, currentTime, isPlaying }) {
  const segments = project?.segmentData?.segments || [];
  const fps = project?.videoInfo?.fps || 30;
  const motionCodes = project?.motionCodes || [];
  const projectId = projectIdProp || project?.id || project?.projectId;
  const compW = project?.videoInfo?.width || 1080;
  const compH = project?.videoInfo?.height || 1920;

  // Same overlay-window planner Remotion uses, so live preview windows
  // match export windows exactly.
  const plan = useMemo(
    () => computeOverlayPlan({ motionCodes, segments, fps }),
    [motionCodes, segments, fps]
  );

  // Map plan-entry → motion index in the original motionCodes array.
  // computeOverlayPlan returns entries with `m` referencing the original.
  const motionIndexByM = useMemo(() => {
    const m = new Map();
    motionCodes.forEach((mc, i) => m.set(mc, i));
    return m;
  }, [motionCodes]);

  const liveEntries = useMemo(() => {
    if (!projectId) return [];
    return plan.motions
      // م١٦: Critical Moment motions are rendered by LiveCriticalMomentOverlay,
      // not as an iframe — skip them here (no htmlPath, no pending placeholder).
      .filter((entry) => !entry.m?.critical)
      .map((entry) => {
        const m = entry.m;
        const idx = motionIndexByM.get(m);
        return {
          key: entry.key,
          idx,
          startSec: entry.startSec,
          endSec: entry.endSec,
          // Template motions (m14) mount cutLocal seconds before their scene
          // reveals; the iframe is driven with this offset so its internal CUT
          // lands at the motion's start. AI motions have no offset (0).
          seekOffset: m?.seekOffset || 0,
          sceneVideo: !!m?.sceneVideo, // Stage B: embedded speaker video to sync
          // pending = motion is on the timeline but its AI-designed HTML
          // hasn't been generated yet (or the call failed). The overlay
          // still mounts a placeholder so the user sees SOMETHING during
          // the motion window instead of an invisible gap. User report:
          // "ضافه بالتيم لاين بس ماظهر في فديو المعاينه".
          pending: !m?.htmlPath,
          description: m?.motionDescription || m?.props?.label || "موشن",
          src: m?.htmlPath
            ? (() => {
                let u = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(m.htmlPath)}&v=${m.htmlGeneratedAt || 0}`;
                // Stage B (sceneVideo, e.g. circle-reveal-split): feed the embedded
                // speaker video the live input + the source time that aligns with
                // this motion's start. Preview plays it (no exact seek) — light.
                if (m?.sceneVideo) {
                  const seg = segments[m.segmentIndex];
                  // القصّ على بداية المقطع: originalStartTime قد يسبق بداية المقطع
                  // (تقديم lead) فيقع داخل لقطات **محذوفة** — المعاينة كانت تعرض
                  // إطاراً غير موجود بالفيديو النهائي، بينما الرندر يغذّي cut.mp4
                  // من بداية نافذة الموشن. قياس على مشروع حقيقي: فرق 0.281ث.
                  // القصّ يجعل الطرفين يعرضان نفس اللحظة ⇒ المعاينة == الرندر.
                  const raw = m.originalStartTime ?? m.customStartTime ?? seg?.start ?? 0;
                  const base = seg?.start != null ? Math.max(raw, seg.start) : raw;
                  const embedSrc = `/api/video?id=${projectId}&type=input`;
                  u += `&embedSrc=${encodeURIComponent(embedSrc)}&embedBase=${base.toFixed(3)}`;
                }
                return u;
              })()
            : null,
        };
      });
  }, [plan.motions, motionIndexByM, projectId, segments]);

  const iframesRef = useRef(new Map());
  const readyRef = useRef(new Set());

  // Auto-generate AI designs for motions that don't have one yet. Fires once
  // per motion per editor session. The endpoint is idempotent on the server
  // side (it overwrites whatever's there), so a duplicate trigger after a
  // refresh just costs one extra Claude call — acceptable.
  const requestedRef = useRef(new Set());
  useEffect(() => {
    if (!projectId) return;
    const pending = motionCodes
      .map((m, i) => ({ m, i }))
      // Critical motions get stamped (engine:'critical') by build-motion-template
      // on first gen, then have no htmlPath by design — exclude them once stamped
      // so the auto-gen doesn't loop, but still allow the FIRST call to stamp them.
      .filter(({ m }) => m?.type === "motion" && !m.htmlPath && !m.critical);
    for (const { m, i } of pending) {
      const k = `${projectId}#${i}`;
      if (requestedRef.current.has(k)) continue;
      requestedRef.current.add(k);
      // Fire-and-forget. The next motionCodes refresh (auto-save sweep)
      // will pick up the htmlPath and the iframe will mount. Templates first,
      // AI HTML as fallback (see generateMotion).
      generateMotion(projectId, i)
        .then(j => {
          if (j?.error) {
            console.warn("[hf] motion gen failed", i, j.error);
            // Don't permanently block retries on a transient error.
            requestedRef.current.delete(k);
          } else {
            console.log("[hf] motion", i, "→", j.htmlPath, `(${j.engine})`);
            // Tell the editor page to refetch the project so motion.htmlPath
            // is reflected in React state and the iframe mounts.
            window.dispatchEvent(new CustomEvent("hf:project-changed"));
          }
        })
        .catch(err => {
          console.warn("[hf] motion gen network error", i, err);
          requestedRef.current.delete(k);
        });
    }
  }, [motionCodes, projectId]);

  // تعافٍ من موشن «الملف غير موجود»: أحياناً motion_codes فيه htmlPath لكن ملف
  // motion_N.html نفسه مفقود (فشل توليد Step 5 أو معالجة متقطّعة). التوليد التلقائي
  // أعلاه يتخطّى هذي الحالة (htmlPath موجود) فيظهر خطأ 404 في الـiframe. نتحقق مرة
  // من وجود ملف كل موشن قالب، ولو مفقود نعيد بناءه (بلا رصيد — القوالب حتمية).
  const verifiedRef = useRef(new Set());
  useEffect(() => {
    if (!projectId) return;
    motionCodes.forEach((m, i) => {
      if (m?.type !== "motion" || !m.htmlPath || m.critical) return;
      const k = `${projectId}#${i}#${m.htmlGeneratedAt || 0}`;
      if (verifiedRef.current.has(k)) return;
      verifiedRef.current.add(k);
      const url = `/api/video?id=${projectId}&type=file&filename=${encodeURIComponent(m.htmlPath)}&v=${m.htmlGeneratedAt || 0}`;
      fetch(url, { headers: { Range: "bytes=0-0" } })
        .then((res) => {
          if (res.ok || res.status === 206) return; // الملف موجود
          console.warn("[hf] motion file missing → rebuild", i, m.htmlPath);
          return generateMotion(projectId, i).then((j) => {
            if (j && !j.error) window.dispatchEvent(new CustomEvent("hf:project-changed"));
          });
        })
        .catch(() => {});
    });
  }, [motionCodes, projectId]);

  // Stash the latest currentTime in a ref so the message handler can
  // fire an immediate seek on hf-ready without re-attaching the listener.
  const ctRef = useRef(currentTime);
  ctRef.current = currentTime;
  const liveEntriesRef = useRef(liveEntries);
  liveEntriesRef.current = liveEntries;

  // Map an OUTPUT time → the RAW input time the cut-preview video is showing
  // (jumps over deleted parts at segment boundaries). Stage-B embedded videos use
  // this so the speaker inside the circle follows the SAME cuts as the main video
  // instead of playing the uncut footage straight through. Ref so the empty-dep
  // message handler stays fresh.
  const segsRef = useRef(segments);
  segsRef.current = segments;
  const outToRaw = (outT) => {
    for (const s of (segsRef.current || [])) {
      const oStart = s.outputStart ?? 0;
      const oEnd = s.outputEnd ?? (oStart + ((s.end || 0) - (s.start || 0)));
      if (outT >= oStart && outT <= oEnd) return (s.start || 0) + (outT - oStart);
    }
    return outT;
  };

  useEffect(() => {
    const onMsg = (e) => {
      const d = e.data;
      if (!d || typeof d !== "object" || d.type !== "hf-ready") return;
      for (const [key, iframe] of iframesRef.current.entries()) {
        if (iframe?.contentWindow !== e.source) continue;
        readyRef.current.add(key);
        // Push the current playhead immediately so the iframe doesn't
        // show t=0 when the user opens the editor mid-motion.
        const entry = liveEntriesRef.current.find(x => x.key === key);
        if (entry) {
          const local = (ctRef.current - entry.startSec) + (entry.seekOffset || 0);
          const embedTime = entry.sceneVideo ? outToRaw(ctRef.current) : undefined;
          iframe.contentWindow?.postMessage({ type: "seek", time: Math.max(0, local), embedTime }, "*");
        }
        break;
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  useEffect(() => {
    for (const entry of liveEntries) {
      const winLocal = currentTime - entry.startSec;
      const inside = winLocal >= 0 && winLocal <= (entry.endSec - entry.startSec);
      if (!inside) continue;
      const local = winLocal + (entry.seekOffset || 0);
      const embedTime = entry.sceneVideo ? outToRaw(currentTime) : undefined;
      const iframe = iframesRef.current.get(entry.key);
      // Don't gate on readyRef — postMessage is fire-and-forget and the
      // iframe's listener catches every message after it loads. Gating made
      // motions stuck at t=0 when the hf-ready event arrived in a frame
      // where React's ref callback and the message listener raced.
      iframe?.contentWindow?.postMessage({ type: "seek", time: local, embedTime }, "*");
    }
  }, [currentTime, liveEntries]);

  if (liveEntries.length === 0) return null;

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        zIndex: 6,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          position: "relative",
          height: "100%",
          aspectRatio: `${compW} / ${compH}`,
          maxWidth: "100%",
        }}
      >
        {liveEntries.map((entry) => {
          const local = currentTime - entry.startSec;
          const visible = local >= 0 && local <= (entry.endSec - entry.startSec);
          if (entry.pending) {
            // Placeholder shown while the AI design is still being
            // generated (or after a generation failure). At least the
            // user knows a motion will land here at this timestamp.
            return (
              <div
                key={entry.key}
                style={{
                  position: "absolute", inset: 0,
                  display: visible ? "flex" : "none",
                  alignItems: "center", justifyContent: "center",
                  background: "rgba(234,179,8,0.08)",
                  border: "2px dashed rgba(234,179,8,0.45)",
                  borderRadius: 12,
                  pointerEvents: "none",
                }}
              >
                <div style={{
                  background: "rgba(0,0,0,0.7)",
                  color: "#fde047",
                  padding: "8px 16px", borderRadius: 999,
                  fontSize: 13, fontWeight: 600,
                  display: "flex", alignItems: "center", gap: 8,
                  fontFamily: "'IBM Plex Sans Arabic', Arial, sans-serif",
                }}>
                  <span style={{
                    width: 10, height: 10, borderRadius: "50%",
                    border: "2px solid rgba(253,224,71,0.3)",
                    borderTopColor: "#fde047",
                    animation: "spin 0.8s linear infinite",
                  }} />
                  جاري تصميم الموشن… {entry.description?.slice(0, 30)}
                </div>
                <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
              </div>
            );
          }
          return (
            <iframe
              key={entry.key}
              ref={(el) => {
                if (el) iframesRef.current.set(entry.key, el);
                else {
                  iframesRef.current.delete(entry.key);
                  readyRef.current.delete(entry.key);
                }
              }}
              src={entry.src}
              title={`motion-${entry.idx}`}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                border: "none",
                background: "transparent",
                opacity: visible ? 1 : 0,
                pointerEvents: "none",
              }}
              sandbox="allow-scripts allow-same-origin"
            />
          );
        })}
      </div>
    </div>
  );
}
