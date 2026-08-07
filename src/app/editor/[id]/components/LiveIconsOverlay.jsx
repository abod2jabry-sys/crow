"use client";
// Renders animated line-md icons via the Iconify SVG API. Each icon is a
// small absolute-positioned <img> sourced from
// `https://api.iconify.design/<iconName>.svg` (line-md returns SMIL-animated
// SVGs so the animation plays natively in the player). The user can click
// an icon to select it, drag it to reposition, or grab a corner to resize.
// Persistence is via /api/project/icons.

import { useEffect, useMemo, useRef, useState } from "react";
import { sfxUrl, SFX_LIBRARY, iconWhooshTimes } from "@/lib/sfx-library";

const FADE_SEC = 0.2;
// حركة الدخول: ترتفع من تحت لفوق، سريعة ثم بطيئة (power3.out).
// RISE_CQH = ارتفاع البداية أسفل الموضع النهائي (٪ من ارتفاع الفيديو 1920).
// نفس القيم في الرندر (render-hyperframes) ⇒ المعاينة == الرندر.
const ENTRANCE_SEC = 0.6;
const RISE_CQH = 7;
const easeOutCubic = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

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

export default function LiveIconsOverlay({ project, projectId, currentTime, isPlaying = false, setProject, selectable = true }) {
  const icons = project?.icons || [];
  const [selectedId, setSelectedId] = useState(null);
  const dragState = useRef(null);

  // ───── ووش مع ظهور كل أيقونة ─────
  // نفس معادلة الرندر حرفياً (time − ICON_WHOOSH_LEAD) من نفس الثابت المشترك،
  // فالمعاينة == الرندر. مشتقّ من الأيقونات مباشرة لا من audio_tracks: الأيقونات
  // تُضاف/تُحرَّك/تُحذف من عدة مواضع لا تعيد بناء مسارات auto-sfx.
  const whooshTimes = useMemo(() => iconWhooshTimes(icons), [icons]);
  const whooshIdx = useMemo(() => {
    let lo = -1;
    for (let i = 0; i < whooshTimes.length; i++) {
      if (currentTime >= whooshTimes[i] - 0.02) lo = i; else break;
    }
    return lo;
  }, [whooshTimes, currentTime]);
  const whooshRef = useRef(-1);
  useEffect(() => {
    if (!whooshTimes.length) { whooshRef.current = -1; return; }
    // أثناء التشغيل فقط — السحب على التايم لاين ما يفرقع أصوات.
    if (!isPlaying) { whooshRef.current = whooshIdx; return; }
    if (whooshIdx >= 0 && whooshIdx !== whooshRef.current) {
      const jumped = whooshIdx - whooshRef.current > 1; // قفزة (seek) لا تشغيل متسلسل
      whooshRef.current = whooshIdx;
      if (!jumped) {
        const def = SFX_LIBRARY.motionWhoosh;
        try { const a = new Audio(sfxUrl(def.file)); a.volume = def.volume; a.play().catch(() => {}); } catch {}
      }
    }
  }, [whooshTimes, whooshIdx, isPlaying]);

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
        // الدخول من تحت لفوق: ty يبدأ +RISE_CQH (تحت) ويصل 0 بإيزنج سريع→بطيء.
        const ty = RISE_CQH * (1 - easeOutCubic(local / ENTRANCE_SEC));
        return { ...ic, idx, opacity, ty };
      })
      .filter(Boolean);
  }, [icons, currentTime]);

  // Pointer handling — dragging moves x/y, resize handle changes size.
  // Pointer Events (لا Mouse Events): نفس السلوك بالماوس تماماً، ويشتغل باللمس
  // على الآيباد. touchAction:"none" على الأيقونة والمقبض يمنع سكرول الصفحة أثناء السحب.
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
    const onUp = () => {
      dragState.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragState.current]);

  if (visible.length === 0) return null;
  // طبقة الأيقونات تحت الموشن (z=6) والبرول (z=5) — تظهر على الفيديو الأصلي فقط،
  // ولو تقاطعت مع لقطة/موشن تغطّيها (طلب المستخدم: خلي طبقتها تحت). يطابق الرندر
  // حيث الأيقونات z=12 < البرول 20 < الموشن 30.
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4 }}>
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
              transform: `translate(-50%, calc(-50% + ${(ic.ty || 0).toFixed(2)}cqh))`,
              opacity: ic.opacity,
              pointerEvents: selectable ? "auto" : "none",
              cursor: selectable ? "grab" : "default",
              touchAction: selectable ? "none" : undefined,
              padding: 6,
              borderRadius: 8,
              outline: isSel ? "2px dashed rgba(255,255,255,0.55)" : "none",
              outlineOffset: 2,
              transition: "outline 0.12s",
            }}
            onPointerDown={(e) => {
              if (!selectable || e.button > 0) return;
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
              const onUp = () => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
                window.removeEventListener("pointercancel", onUp);
                dragState.current = null;
              };
              window.addEventListener("pointermove", onMove);
              window.addEventListener("pointerup", onUp);
              window.addEventListener("pointercancel", onUp);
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
                onPointerDown={(e) => {
                  if (e.button > 0) return;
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
                  const onUp = () => {
                    window.removeEventListener("pointermove", onMove);
                    window.removeEventListener("pointerup", onUp);
                    window.removeEventListener("pointercancel", onUp);
                  };
                  window.addEventListener("pointermove", onMove);
                  window.addEventListener("pointerup", onUp);
                  window.addEventListener("pointercancel", onUp);
                }}
                title="اسحب للتكبير/التصغير"
                style={{
                  position: "absolute", bottom: -10, right: -10,
                  width: 16, height: 16, borderRadius: "50%",
                  background: "var(--accent, #c9a04e)", color: "#000",
                  fontSize: 10, fontWeight: 700,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  cursor: "nwse-resize", touchAction: "none", boxShadow: "0 2px 6px rgba(0,0,0,0.4)",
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
