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
  recordHistory: async (u, e, tz) => (await store()).recordHistory(u, e, tz),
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
