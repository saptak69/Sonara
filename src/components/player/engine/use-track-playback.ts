import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { getNextIndex, usePlayer } from "@/lib/player-store";
import { getOfflineAudioUrl, isTrackDownloaded } from "@/lib/offline-cache";
import { resolveFullTrackStreamServerFn } from "@/lib/saavn-api";
import { isPreviewTrack, resolvePlayableUrl } from "./playable-url";
import { replaceStreamInQueue } from "./replace-stream";
import type { Deck } from "./use-deck";
import type { PlayTelemetry } from "./use-play-telemetry";

/**
 * Loads and starts the current song on the active element, swaps to the preloaded
 * element when the next song is ready, and resolves preview entries to full original
 * tracks before playback.
 */
export function useTrackPlayback(deck: Deck, telemetry: PlayTelemetry) {
  const current = usePlayer((s) => s.queue[s.index]);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const setPlaying = usePlayer((s) => s.setPlaying);
  const setDuration = usePlayer((s) => s.setDuration);

  const loadedTrackIdRef = useRef<string | null>(null);
  const preloadedTrackIdRef = useRef<string | null>(null);

  const playActive = (audio: HTMLAudioElement) => {
    audio.play().catch((err) => {
      if (err.name !== "AbortError") setPlaying(false);
    });
  };

  useEffect(() => {
    if (!current) {
      [deck.audio1Ref.current, deck.audio2Ref.current].forEach((audio) => {
        if (!audio) return;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      });
      loadedTrackIdRef.current = null;
      telemetry.trackChanged(null);
      return;
    }

    const active = deck.getActive();
    const inactive = deck.getInactive();
    if (!active || !inactive) return;

    if (loadedTrackIdRef.current === current.id) {
      if (isPlaying) playActive(active);
      else active.pause();
      return;
    }

    telemetry.trackChanged(current);
    loadedTrackIdRef.current = current.id;

    if (preloadedTrackIdRef.current === current.id) {
      deck.swap();
      inactive.pause();
      inactive.removeAttribute("src");
      const nowActive = deck.getActive();
      if (nowActive && isPlaying) playActive(nowActive);
      return;
    }

    active.pause();
    try {
      active.currentTime = 0;
    } catch {
      // Nothing loaded yet.
    }

    const startTrack = (streamUrl: string) => {
      const el = deck.getActive();
      if (!el || loadedTrackIdRef.current !== current.id) return;
      el.src = resolvePlayableUrl({ ...current, streamUrl });
      el.load();
      if (usePlayer.getState().isPlaying) playActive(el);
    };

    const startOnline = () => {
      if (isPreviewTrack(current)) {
        void resolveFullTrackStreamServerFn({
          data: { title: current.title, artist: current.artist, duration: current.duration },
        })
          .then((full) => {
            if (loadedTrackIdRef.current !== current.id) return;
            if (full?.streamUrl) {
              replaceStreamInQueue(current.id, full.streamUrl, full.duration, full.source);
              setDuration(full.duration);
              startTrack(full.streamUrl);
              return;
            }
            toast.error(`Full original track unavailable for "${current.title}"`, { id: "fallback" });
            const state = usePlayer.getState();
            if (state.isPlaying) {
              if (getNextIndex(state) != null) state.next();
              else state.setPlaying(false);
            }
          })
          .catch(() => {
            if (loadedTrackIdRef.current !== current.id) return;
            toast.error(`Couldn't load full track for "${current.title}"`, { id: "fallback" });
            usePlayer.getState().setPlaying(false);
          });
        return;
      }
      startTrack(current.streamUrl);
    };

    if (isTrackDownloaded(current.id)) {
      void getOfflineAudioUrl(current.id).then((blobUrl) => {
        if (loadedTrackIdRef.current !== current.id) return;
        const el = deck.getActive();
        if (!el) return;
        if (blobUrl) {
          el.src = blobUrl;
          el.load();
          if (usePlayer.getState().isPlaying) el.play().catch(() => {});
        } else {
          startOnline();
        }
      });
      return;
    }

    startOnline();

    // A copy saved without up-to-date metadata still wins over the network.
    void getOfflineAudioUrl(current.id).then((blobUrl) => {
      if (!blobUrl || loadedTrackIdRef.current !== current.id) return;
      const el = deck.getActive();
      if (!el || el.src === blobUrl) return;
      const position = el.currentTime;
      const wasPlaying = !el.paused;
      el.src = blobUrl;
      try {
        el.currentTime = position;
      } catch {
        // Not seekable yet.
      }
      if (wasPlaying || usePlayer.getState().isPlaying) el.play().catch(() => {});
    });
    // The effect reacts to the song and the play state only; the rest is read live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, current?.streamUrl, isPlaying, setPlaying]);

  // Preload the next song on the idle element so the change is instant.
  useEffect(() => {
    return usePlayer.subscribe((state) => {
      const playing = state.queue[state.index];
      if (!playing) return;
      const nextIndex = getNextIndex(state);
      const upcoming = nextIndex != null ? state.queue[nextIndex] : null;
      if (!upcoming || upcoming.id === preloadedTrackIdRef.current || upcoming.id === playing.id) return;

      const idle = deck.getInactive();
      if (!idle) return;
      if (isTrackDownloaded(upcoming.id)) {
        void getOfflineAudioUrl(upcoming.id).then((blobUrl) => {
          if (!blobUrl) return;
          idle.src = blobUrl;
          idle.load();
          preloadedTrackIdRef.current = upcoming.id;
        });
      } else if (!isPreviewTrack(upcoming)) {
        idle.src = resolvePlayableUrl(upcoming);
        idle.load();
        preloadedTrackIdRef.current = upcoming.id;
      }
    });
  }, [deck]);
}
