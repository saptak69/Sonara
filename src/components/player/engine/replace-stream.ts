import { usePlayer } from "@/lib/player-store";

/** Points the queue entry for `trackId` at a new full stream and clears any preview flag. */
export function replaceStreamInQueue(trackId: string, streamUrl: string, duration?: number, source?: string) {
  usePlayer.setState((state) => {
    const entry = state.queue[state.index];
    if (!entry || entry.id !== trackId) return {};
    const queue = [...state.queue];
    queue[state.index] = {
      ...entry,
      streamUrl,
      duration: duration || entry.duration,
      preview: false,
      ...(source ? { source } : {}),
    };
    return { queue, duration: duration || state.duration };
  });
}
