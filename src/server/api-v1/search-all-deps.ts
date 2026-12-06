import type { SearchAllDeps } from "./search-all.ts";

/** Real services for /search/all; lazy imports keep the pure handler testable. */
export const searchAllDeps: SearchAllDeps = {
  async tracks(q, limit) {
    const { searchCatalogTracksServerFn } = await import("../../lib/music/catalog.ts");
    return searchCatalogTracksServerFn({ data: { query: q, limit } });
  },
  async albums(q, limit) {
    const { searchAlbums } = await import("../../lib/music-api.ts");
    return searchAlbums(q, limit);
  },
  async artists(q, limit) {
    const { searchArtists } = await import("../../lib/music-api.ts");
    return searchArtists(q, limit);
  },
  async artistTracks(artistId, limit) {
    const { fetchArtistTracks } = await import("../../lib/music-api.ts");
    return fetchArtistTracks(artistId, limit);
  },
};
