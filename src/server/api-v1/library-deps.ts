import type { Track } from "../../lib/types.ts";
import type { LibraryDeps } from "./library.ts";

/**
 * Real services for the library handlers. The SQL lives in library-store.ts and
 * runs on the shared getSql() client; the weekly mix calls the existing
 * generateWeeklyMixServerFn in-process (it has no auth middleware, it just takes
 * the listener's recent tracks). Imports are lazy so handlers load under plain node.
 */
async function store() {
  const [{ getSql }, { createLibraryStore }] = await Promise.all([import("../../lib/db.ts"), import("./library-store.ts")]);
  return createLibraryStore(await getSql());
}

/**
 * Fire-and-forget after a history write: the Gemini taste job. It never throws, never delays the
 * response, and does nothing without GEMINI_API_KEY. (On a serverless host the instance may be frozen
 * once the response is sent; the job then simply runs on a later write.)
 */
async function refreshAiInBackground(userId: string): Promise<void> {
  try {
    const { createGeminiClient } = await import("./gemini.ts");
    const client = createGeminiClient(process.env);
    if (!client) return;
    const [{ getSql }, { createTasteStore }, { maybeRefreshAi }] = await Promise.all([
      import("../../lib/db.ts"),
      import("./taste-store.ts"),
      import("./taste-ai.ts"),
    ]);
    await maybeRefreshAi(userId, Date.now(), client, createTasteStore(await getSql()));
  } catch (e) {
    console.error("[api-v1] taste ai refresh failed", e instanceof Error ? e.name : "error");
  }
}

export const libraryDeps: LibraryDeps = {
  snapshot: async (u) => (await store()).snapshot(u),
  setLiked: async (u, t, l) => (await store()).setLiked(u, t, l),
  createPlaylist: async (u, i) => (await store()).createPlaylist(u, i),
  listPlaylists: async (u) => (await store()).listPlaylists(u),
  getPlaylist: async (u, id) => (await store()).getPlaylist(u, id),
  updatePlaylist: async (u, id, p) => (await store()).updatePlaylist(u, id, p),
  deletePlaylist: async (u, id) => (await store()).deletePlaylist(u, id),
  addTrack: async (u, id, t) => (await store()).addTrack(u, id, t),
  removeTrack: async (u, id, t) => (await store()).removeTrack(u, id, t),
  async recordHistory(u, e, tz) {
    const stored = await (await store()).recordHistory(u, e, tz);
    if (stored > 0) void refreshAiInBackground(u);
    return stored;
  },
  async resetTaste(u) {
    const [{ getSql }, { createTasteStore }] = await Promise.all([import("../../lib/db.ts"), import("./taste-store.ts")]);
    await createTasteStore(await getSql()).resetTaste(u);
  },
  getSettings: async (u) => (await store()).getSettings(u),
  saveSettings: async (u, s) => (await store()).saveSettings(u, s),
  recentSeeds: async (u) => (await store()).recentSeeds(u),
  async weeklyMix(seeds) {
    const { generateWeeklyMixServerFn } = await import("../../lib/music-api.ts");
    return (await generateWeeklyMixServerFn({ data: { recents: seeds } })) as Track[];
  },
};
