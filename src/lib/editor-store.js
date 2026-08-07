"use client";
/**
 * Central editor store with global undo/redo + autosave.
 *
 * Scope (what undo tracks):
 *   - captionStyle, headlineStyle, fontId, headlineYPosition
 *   - logoUrl, logoPosition
 *   - colorSettings (brightness, contrast, saturation, etc.)
 *   - effectsSettings (autoZoom, bgBlur, vignette, etc.)
 *
 * Out of scope (kept as local useState in editor/page.js):
 *   - timelineItems (already has its own undo stack — refactoring would be risky)
 *   - currentTime, isPlaying, dragging, hover state, etc. (transient UI)
 *
 * Autosave: 700ms after the last change, the snapshot is persisted to
 * localStorage under `editor:settings:{projectId}`. On mount we hydrate from
 * localStorage if a snapshot exists.
 */

import { create } from "zustand";
import { temporal } from "zundo";
import { useEffect } from "react";

const DEFAULT_STATE = {
  captionStyle: "creator",
  // تك الكابشن: صوت خفيف مع ظهور كل كلمة (وفي نمط الحوار مع كل جملة).
  // غير متاح لنمط نتفليكس — الخيار نفسه مخفي بالواجهة عند اختياره.
  captionTick: false,
  // إزاحة الكابشن عمودياً بالـcqh (+ يرفعه، − ينزله). 0 = الموضع الافتراضي.
  captionYPosition: 0,
  // مُضاعِف حجم الكابشن (1 = افتراضي، 0.6 أصغر، 1.8 أكبر).
  captionScale: 1,
  // وضع دمج الكابشن: "" عادي · "difference" طرح ألوان الخلفية.
  captionBlend: "",
  // ألوان نمط «هايلايت» (الافتراضي: نص أسود على أبيض).
  hlText: "#000000",
  hlBg: "#ffffff",
  // م١٢: ستايل الهوك (افتتاحية الفيديو). 1 = هدلاين + كابشن هوك (الحالي)،
  // 2 = سبلت + هدلاين عند التقاطع، 3 = شاشة سوداء 45% + كابشن هوك مركزي
  // كلمة-بكلمة (≤7 كلمات) بدون هدلاين.
  hookStyle: 1,
  headlineStyle: "dark",
  fontId: "ibm-plex",
  headlineYPosition: 0,
  // New: free X position + scale for the headline. Pairs with the existing
  // Y slider so the user can move the headline anywhere on the frame and
  // resize it. Values: X in [-50,50] (% of width), scale in [0.5, 2].
  headlineXPosition: 0,
  headlineScale: 1,
  logoUrl: null,
  logoPosition: "top-right",
  colorSettings: {
    brightness: 100, contrast: 100, saturation: 100, vibrance: 100,
    temperature: 0, tint: 0, vignette: 0, grain: 0, blur: 0,
  },
  effectsSettings: {
    autoZoom: false, zoomIntensity: 1.2, zoomSpeed: 3,
    bgBlur: false,
  },
  backgroundOverlay: {
    enabled: true,
    gradientId: "black",     // "blue" | "blue-light" | "yellow" | "yellow-light" | "gray" | "black"
  },
};

// Build the store
export const useEditorStore = create()(
  temporal(
    (set) => ({
      ...DEFAULT_STATE,
      // Generic setter — preferred entry point for any settings change
      setSetting: (key, value) => set({ [key]: value }),
      // Bulk update — replaces multiple keys at once (used during hydration)
      setMany: (patch) => set(patch),
      // Reset to defaults (without losing project context — caller decides)
      reset: () => set({ ...DEFAULT_STATE }),
    }),
    {
      // History limit — keep last 100 snapshots (~enough for a typical session)
      limit: 100,
      // Equality: skip pushing a snapshot when nothing changed
      equality: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  )
);

// Convenience selector hooks — each returns ONE field so components don't re-render on unrelated changes.
export const useCaptionStyle = () => useEditorStore((s) => s.captionStyle);
export const useHookStyle = () => useEditorStore((s) => s.hookStyle);
export const useHeadlineStyle = () => useEditorStore((s) => s.headlineStyle);
export const useFontId = () => useEditorStore((s) => s.fontId);
export const useHeadlineYPosition = () => useEditorStore((s) => s.headlineYPosition);
export const useLogoUrl = () => useEditorStore((s) => s.logoUrl);
export const useLogoPosition = () => useEditorStore((s) => s.logoPosition);
export const useColorSettings = () => useEditorStore((s) => s.colorSettings);
export const useEffectsSettings = () => useEditorStore((s) => s.effectsSettings);
export const useBackgroundOverlay = () => useEditorStore((s) => s.backgroundOverlay);
export const useSetSetting = () => useEditorStore((s) => s.setSetting);

// Undo/redo hooks (zundo exposes a temporal store)
export const useUndoRedo = () => {
  const { undo, redo, clear, pastStates, futureStates } = useEditorStore.temporal.getState();
  // Subscribe so React re-renders when history changes
  useEffect(() => {
    const unsub = useEditorStore.temporal.subscribe(() => {});
    return unsub;
  }, []);
  return {
    undo, redo, clear,
    canUndo: pastStates.length > 0,
    canRedo: futureStates.length > 0,
    undoCount: pastStates.length,
    redoCount: futureStates.length,
  };
};

// === Hydration + Autosave hook ===
// Call once near the top of the editor page. Loads saved settings on mount,
// and writes back to localStorage 700ms after the last change.
const SAVE_DEBOUNCE_MS = 700;

export function useEditorPersistence(projectId) {
  useEffect(() => {
    if (!projectId) return;
    const key = `editor:settings:${projectId}`;

    // Hydrate
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const saved = JSON.parse(raw);
        // Only restore known keys (security: ignore anything extra)
        const safe = {};
        for (const k of Object.keys(DEFAULT_STATE)) {
          if (k in saved) safe[k] = saved[k];
        }
        useEditorStore.getState().setMany(safe);
        // Clear undo history for the freshly hydrated state
        useEditorStore.temporal.getState().clear();
      }
    } catch (e) {
      console.warn("[editor-store] hydration failed:", e.message);
    }

    // Subscribe to changes → debounced autosave
    let timer = null;
    const unsub = useEditorStore.subscribe((state) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          const snapshot = {};
          for (const k of Object.keys(DEFAULT_STATE)) snapshot[k] = state[k];
          localStorage.setItem(key, JSON.stringify(snapshot));
        } catch (e) {
          console.warn("[editor-store] autosave failed:", e.message);
        }
      }, SAVE_DEBOUNCE_MS);
    });

    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [projectId]);
}
