"use client";
// Renders animated line-md icons via the Iconify SVG API. Each icon is a
// small absolute-positioned <img> sourced from
// `https://api.iconify.design/<iconName>.svg` (line-md returns SMIL-animated
// SVGs so the animation plays natively in the player). The user can click
// an icon to select it, drag it to reposition, or grab a corner to resize.
// Persistence is via /api/project/icons.

import { useEffect, useMemo, useRef, useState } from "react";

const FADE_SEC = 0.2;

// Iconify "colored" sets (emoji families, brand logos, flat-color-icons)
// ship their own palette inside the SVG. Passing a ?color overrides every
// path with a single fill, which destroys the colored look. So we ONLY
// apply ?color when the requested icon is from a monochrome set (line-md,
// mdi, tabler, etc).
const COLORED_PREFIXES = new Set([
  "fluent-emoji-flat", "flat-color-icons", "fluent-emoji",
  "noto", "twemoji", "logos", "streamline-emojis", "emojione",
  "vscode-icons", "openmoji", "fxemoji",
]);
function buildIconUrl(iconName, color) {
  const prefix = (iconName || "").split(":")[0];
  if (COLORED_PREFIXES.has(prefix)) {
    return `https://api.iconify.design/${encodeURIComponent(iconName)}.svg`;
  }
  const c = (color || "#ffffff").replace(/^#/, "");
  return `https://api.iconify.design/${encodeURIComponent(iconName)}.svg?color=%23${c}`;
}

export default function LiveIconsOverlay({ project, projectId, currentTime, setProject, selectable = true }) {
  const icons = project?.icons || [];
  const [selectedId, setSelectedId] = useState(null);
  const dragState = useRef(null);

  // Throttle network writes — drags emit many move events, we only need the
  // final state to hit the server.
  const saveTimer = useRef(null);
  const scheduleSave = (next) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        await fetch("/api/project/icons", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, icons: next }),
        });
      } catch {}
    }, 220);
  };

  // Apply a partial update to a single icon — used by drag/resize callbacks.
  const patchIcon = (id, partial) => {
    if (!setProject) return;
    const next = (project?.icons || []).map((ic) => ic.id === id ? { ...ic, ...partial } : ic);
    setProject((p) => ({ ...p, icons: next }));
    scheduleSave(next);
  };

  const visible = useMemo(() => {
    return icons
      .map((ic, idx) => {
        const start = ic.time;
        const end = ic.time + ic.duration;
        if (currentTime < start || currentTime >= end) return null;
        const local = currentTime - start;
        const fadeIn = Math.min(1, local / FADE_SEC);
        const fadeOut = Math.min(1, (ic.duration - local) / FADE_SEC);
        const opacity = Math.max(0, Math.min(fadeIn, fadeOut));
        return { ...ic, idx, opacity };
      })
      .filter(Boolean);
  }, [icons, currentTime]);

  // Mouse handling — dragging moves x/y, resize handle changes size.
  useEffect(() => {
    if (!dragState.current) return;
    const onMove = (e) => {
      const st = dragState.current;
      if (!st) return;
      const stage = st.stage;
      const rect = stage.getBoundingClientRect();
      if (st.mode === "move") {
        const xPct = clamp(((e.clientX - rect.left) / rect.width) * 100, 0, 100);
        const yPct = clamp(((e.clientY - rect.top) / rect.height) * 100, 0, 100);
        patchIcon(st.id, { x: xPct, y: yPct });
      } else if (st.mode === "resize") {
        // Resize: change `size` proportionally to vertical distance from origin
        const dy = e.clientY - st.startY;
        const next = clamp(st.startSize + dy * 1.6, 24, 600);
        patchIcon(st.id, { size: Math.round(next) });
      }
    };
    const onUp = () => { dragState.current = null; window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragState.current]);

  if (visible.length === 0) return null;
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 12 }}>
      {visible.map((ic) => {
        const isSel = selectable && ic.id === selectedId;
        // Position icon center at (x%, y%) of the stage so user math is intuitive.
        return (
          <div
            key={ic.id}
            style={{
              position: "absolute",
              left: `${ic.x}%`,
              top: `${ic.y}%`,
              transform: "translate(-50%, -50%)",
              opacity: ic.opacity,
              pointerEvents: selectable ? "auto" : "none",
              cursor: selectable ? "grab" : "default",
              padding: 6,
              borderRadius: 8,
              outline: isSel ? "2px dashed rgba(255,255,255,0.55)" : "none",
              outlineOffset: 2,
              transition: "outline 0.12s",
            }}
            onMouseDown={(e) => {
              if (!selectable) return;
              e.stopPropagation();
              const stage = e.currentTarget.closest(".player-container");
              if (!stage) return;
              setSelectedId(ic.id);
              dragState.current = { mode: "move", id: ic.id, stage };
              // Force re-run effect that attaches mouse listeners.
              const evt = new Event("__icon_drag_start");
              window.dispatchEvent(evt);
              const onMove = (mv) => {
                const r = stage.getBoundingClientRect();
                const xPct = clamp(((mv.clientX - r.left) / r.width) * 100, 0, 100);
                const yPct = clamp(((mv.clientY - r.top) / r.height) * 100, 0, 100);
                patchIcon(ic.id, { x: xPct, y: yPct });
              };
              const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); dragState.current = null; };
              window.addEventListener("mousemove", onMove);
              window.addEventListener("mouseup", onUp);
            }}
            onDoubleClick={(e) => { e.stopPropagation(); setSelectedId(ic.id); }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={buildIconUrl(ic.iconName, ic.color)}
              alt={ic.iconName}
              draggable={false}
              /* ك٨: الحجم بوحدة cqh (نسبة لارتفاع الفيديو 1920) بدل px خام —
                 كان يطلع ضخماً في المعاينة لأن px ما يتناسب مع حجم المشغّل. */
              style={{ width: `${(ic.size / 19.2).toFixed(2)}cqh`, height: `${(ic.size / 19.2).toFixed(2)}cqh`, display: "block", pointerEvents: "none", userSelect: "none" }}
            />
            {isSel && (
              <div
                onMouseDown={(e) => {
                  e.stopPropagation();
                  const stage = e.currentTarget.closest(".player-container");
                  if (!stage) return;
                  const startY = e.clientY;
                  const startSize = ic.size;
                  const onMove = (mv) => {
                    const dy = mv.clientY - startY;
                    const next = clamp(startSize + dy * 1.6, 24, 600);
                    patchIcon(ic.id, { size: Math.round(next) });
                  };
                  const onUp = () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
                  window.addEventListener("mousemove", onMove);
                  window.addEventListener("mouseup", onUp);
                }}
                title="اسحب للتكبير/التصغير"
                style={{
                  position: "absolute", bottom: -10, right: -10,
                  width: 16, height: 16, borderRadius: "50%",
                  background: "var(--accent, #c9a04e)", color: "#000",
                  fontSize: 10, fontWeight: 700,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  cursor: "nwse-resize", boxShadow: "0 2px 6px rgba(0,0,0,0.4)",
                  border: "1px solid rgba(0,0,0,0.4)",
                }}
              >⇲</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}
