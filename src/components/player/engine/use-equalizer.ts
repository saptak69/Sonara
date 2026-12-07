import { useCallback, useEffect, useRef } from "react";
import { usePlayer } from "@/lib/player-store";
import type { Deck } from "./use-deck";

const BAND_FREQUENCIES = [60, 250, 1000, 4000, 12000];
const BAND_TYPES: BiquadFilterType[] = ["peaking", "peaking", "peaking", "peaking", "highshelf"];

/**
 * Web Audio chain shared by both audio elements:
 * bass boost -> 5-band equalizer -> compressor ("sound check") -> speakers.
 *
 * Lazily created on user gesture / playback only when EQ or volume normalization is
 * enabled so browsers never stall <audio> on an unresumed AudioContext.
 */
export function useEqualizer(deck: Deck) {
  const equalizerEnabled = usePlayer((s) => s.equalizerEnabled);
  const equalizerBands = usePlayer((s) => s.equalizerBands);
  const bassBoost = usePlayer((s) => s.bassBoost);
  const volumeNormalization = usePlayer((s) => s.volumeNormalization);
  const isPlaying = usePlayer((s) => s.isPlaying);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const bassBoostNodeRef = useRef<BiquadFilterNode | null>(null);
  const bandNodesRef = useRef<BiquadFilterNode[]>([]);
  const compressorRef = useRef<DynamicsCompressorNode | null>(null);
  const connectedElementsRef = useRef<WeakSet<HTMLAudioElement>>(new WeakSet());

  const ensureWebAudio = useCallback(() => {
    if (typeof window === "undefined") return;
    const state = usePlayer.getState();

    if (!audioCtxRef.current) {
      if (!state.equalizerEnabled && !state.volumeNormalization) return;
      try {
        const AudioContextClass =
          window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextClass) return;
        const ctx = new AudioContextClass();
        audioCtxRef.current = ctx;

        const bassNode = ctx.createBiquadFilter();
        bassNode.type = "lowshelf";
        bassNode.frequency.value = 80;
        bassNode.gain.value = state.equalizerEnabled ? state.bassBoost : 0;
        bassBoostNodeRef.current = bassNode;

        const bandNodes: BiquadFilterNode[] = [];
        let previous: AudioNode = bassNode;
        BAND_FREQUENCIES.forEach((frequency, i) => {
          const filter = ctx.createBiquadFilter();
          filter.type = BAND_TYPES[i];
          filter.frequency.value = frequency;
          filter.Q.value = 1.0;
          filter.gain.value = state.equalizerEnabled ? (state.equalizerBands[i] ?? 0) : 0;
          previous.connect(filter);
          previous = filter;
          bandNodes.push(filter);
        });
        bandNodesRef.current = bandNodes;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = state.volumeNormalization ? -24 : 0;
        compressor.knee.value = 30;
        compressor.ratio.value = state.volumeNormalization ? 12 : 1;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;
        compressorRef.current = compressor;
        previous.connect(compressor);
        compressor.connect(ctx.destination);
      } catch {
        // Web Audio unavailable: playback continues without the equalizer.
        return;
      }
    }

    const ctx = audioCtxRef.current;
    const bass = bassBoostNodeRef.current;
    if (!ctx || !bass) return;

    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    [deck.audio1Ref.current, deck.audio2Ref.current].forEach((element) => {
      if (!element || connectedElementsRef.current.has(element)) return;
      try {
        ctx.createMediaElementSource(element).connect(bass);
        connectedElementsRef.current.add(element);
      } catch {
        // Already connected, or the browser refuses (cross-origin audio without CORS).
      }
    });
  }, [deck]);

  // Resume / attach Web Audio synchronously on a user gesture.
  useEffect(() => {
    const onGesture = () => {
      const ctx = audioCtxRef.current;
      if (ctx?.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const { equalizerEnabled: eq, volumeNormalization: norm } = usePlayer.getState();
      if (eq || norm) ensureWebAudio();
    };
    window.addEventListener("pointerdown", onGesture, { capture: true, passive: true });
    window.addEventListener("keydown", onGesture, { capture: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", onGesture, { capture: true });
      window.removeEventListener("keydown", onGesture, { capture: true });
    };
  }, [ensureWebAudio]);

  // Attach when EQ / Volume Normalization is enabled or when playback starts while enabled.
  useEffect(() => {
    if (equalizerEnabled || volumeNormalization || isPlaying) {
      if (equalizerEnabled || volumeNormalization || audioCtxRef.current) {
        ensureWebAudio();
      }
    }
  }, [equalizerEnabled, volumeNormalization, isPlaying, ensureWebAudio]);

  // Ensure a suspended AudioContext resumes whenever an <audio> element starts playing.
  useEffect(() => {
    const elements = [deck.audio1Ref.current, deck.audio2Ref.current].filter(
      (el): el is HTMLAudioElement => Boolean(el),
    );
    const onPlay = () => {
      if (audioCtxRef.current?.state === "suspended") {
        void audioCtxRef.current.resume().catch(() => {});
      }
    };
    elements.forEach((el) => el.addEventListener("play", onPlay));
    return () => elements.forEach((el) => el.removeEventListener("play", onPlay));
  }, [deck]);

  useEffect(() => {
    const bass = bassBoostNodeRef.current;
    const bands = bandNodesRef.current;
    if (!bass || !bands.length) return;
    bass.gain.value = equalizerEnabled ? bassBoost : 0;
    bands.forEach((node, i) => {
      node.gain.value = equalizerEnabled ? (equalizerBands[i] ?? 0) : 0;
    });
  }, [equalizerEnabled, equalizerBands, bassBoost]);

  useEffect(() => {
    const compressor = compressorRef.current;
    if (!compressor) return;
    compressor.threshold.value = volumeNormalization ? -24 : 0;
    compressor.ratio.value = volumeNormalization ? 12 : 1;
  }, [volumeNormalization]);
}
