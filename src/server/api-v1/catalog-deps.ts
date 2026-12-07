import type { Track } from "../../lib/types.ts";
import { legacySourcesEnabled } from "../../lib/music/providers.ts";
import type { CatalogDeps, Lyrics } from "./catalog.ts";
import type { MomentDeps } from "./moment.ts";

/**
 * Real services for the catalog handlers. Imports are lazy so the pure handlers
 * (and their tests) load without the server-function stack. These call the
 * existing createServerFn wrappers directly in-process (on the server this runs
 * the handler without any HTTP hop; verified against the dev server). Plain
 * functions were not extracted because that pulled cache.server code into the
 * client graph and failed vite import-protection.
 */
export const catalogDeps: CatalogDeps = {
  async search(q, limit) {
    const { searchCatalogTracksServerFn } = await import("../../lib/music/catalog.ts");
    return searchCatalogTracksServerFn({ data: { query: q, limit } });
  },
  async suggest(q) {
    const { fetchSearchSuggestionsServerFn } = await import("../../lib/suggestions-api.ts");
    return fetchSearchSuggestionsServerFn({ data: { query: q } });
  },
  async track(id) {
    const { fetchTrack } = await import("../../lib/music-api.ts");
    return fetchTrack(id);
  },
  async trending(limit, genre) {
    const { getIndependentTrendingServerFn } = await import("../../lib/music/catalog.ts");
    return getIndependentTrendingServerFn({ data: { limit, genre } });
  },
  legacyEnabled() {
    return legacySourcesEnabled();
  },
  async legacyTrending(limit) {
    const { getSaavnTrendingServerFn } = await import("../../lib/saavn-api.ts");
    return (await getSaavnTrendingServerFn({ data: { limit } })) as Track[];
  },
  async resolveFull(title, artist) {
    const { resolveFullTrackStreamServerFn } = await import("../../lib/saavn-api.ts");
    return resolveFullTrackStreamServerFn({ data: { title, artist } });
  },
  async radio(input) {
    const { getSongRadioServerFn } = await import("../../lib/music/catalog.ts");
    return getSongRadioServerFn({ data: input });
  },
  async lyrics(title, artist, duration) {
    const { fetchLyricsServerFn } = await import("../../lib/music-api.ts");
    return (await fetchLyricsServerFn({ data: { title, artist, duration } })) as Lyrics | null;
  },
};

/** Taste lookup for the moment-aware routes (Home, weekly mix, radio). Lazy for the same reason as above. */
export const momentDeps: MomentDeps = {
  async ensureTaste(userId, tz) {
    const [{ getSql }, { createTasteStore }] = await Promise.all([import("../../lib/db.ts"), import("./taste-store.ts")]);
    return createTasteStore(await getSql()).ensureFresh(userId, tz);
  },
};
