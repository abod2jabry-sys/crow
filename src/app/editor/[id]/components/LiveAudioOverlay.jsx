"use client";
import { sfxUrl } from "@/lib/sfx-library";
// Live audio (sound effects / music) overlay — plays user-uploaded audio
// tracks in sync with the editor playhead so the preview hears what the
// rendered video will hear.
//
// Each entry in project.audioTracks has:
//   filename:  the file inside projects/<id>/audio-tracks/
//   startTime: output-time second when the track starts
//   duration:  seconds the track plays for
//   volume:    0..1 (default 0.5)
//
// Implementation: render an <audio> element per track. As currentTime changes,
// either pause the audio (if outside its window) or align the audio's
// currentTime with the playhead and ensure it's playing when the editor's
// video is playing.

import { useEffect, useRef, useMemo } from "react";

export default function LiveAudioOverlay({ project, projectId, currentTime, isPlaying, sfxVolume = 0.5 }) {
  const tracks = useMemo(() => Array.isArray(project?.audioTracks) ? project.audioTracks : [], [project?.audioTracks]);
  const audioRefs = useRef(new Map()); // filename → HTMLAudioElement

  // Sync each track to the playhead.
  useEffect(() => {
    for (const t of tracks) {
      const el = audioRefs.current.get(t.filename);
      if (!el) continue;
      const start = t.startTime || 0;
      const dur = t.duration || 5;
      const local = currentTime - start;
      const inside = local >= 0 && local < dur;
      const targetVolume = (t.volume != null ? t.volume : 0.5) * sfxVolume;
      el.volume = Math.max(0, Math.min(1, targetVolume));

      if (!inside) {
        if (!el.paused) el.pause();
        // Reset to 0 so the next entry plays from the start.
        if (el.currentTime !== 0 && local < 0) el.currentTime = 0;
        continue;
      }

      // Inside the window. Align local time + play/pause based on editor.
      const drift = Math.abs((el.currentTime || 0) - local);
      if (drift > 0.12) {
        try { el.currentTime = local; } catch (e) { /* range error */ }
      }
      if (isPlaying && el.paused) {
        el.play().catch(() => {});
      } else if (!isPlaying && !el.paused) {
        el.pause();
      }
    }
  }, [tracks, currentTime, isPlaying, sfxVolume]);

  if (!projectId || tracks.length === 0) return null;

  return (
    <>
      {tracks.map((t, i) => {
        // `library: true` tracks live in /public/sounds/<category>/ — they're
        // shipped with the app (the auto-SFX layer adds them automatically).
        // sfxUrl() resolves the basename to its sub-folder. User uploads go
        // through /api/video as audiotrack files.
        const src = t.library
          ? sfxUrl(t.filename)
          : `/api/video?id=${projectId}&type=audiotrack&filename=${encodeURIComponent(t.filename)}`;
        return (
          <audio
            key={`sfx-${t.filename}-${i}`}
            ref={(el) => {
              if (el) audioRefs.current.set(t.filename, el);
              else audioRefs.current.delete(t.filename);
            }}
            src={src}
            preload="auto"
            // No `controls` — the editor controls it via currentTime/play.
          />
        );
      })}
    </>
  );
}
