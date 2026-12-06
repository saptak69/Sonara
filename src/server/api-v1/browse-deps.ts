import type { BrowseDeps } from "./browse.ts";

/** Real services for the browse handlers; lazy imports keep the pure handlers testable. */
export const browseDeps: BrowseDeps = {
  async stations(query, limit) {
    const { fetchRadioStations, searchRadio, radioToTrack } = await import("../../lib/music-api.ts");
    const stations = query ? await searchRadio(query, limit) : await fetchRadioStations(limit);
    return stations.map(radioToTrack);
  },
  async artist(id) {
    const { fetchArtist, fetchArtistTracks, fetchArtistAlbums } = await import("../../lib/music-api.ts");
    const artist = await fetchArtist(id);
    if (!artist) return null;
    const [tracks, albums] = await Promise.all([
      fetchArtistTracks(id, 30).catch(() => []),
      fetchArtistAlbums(id, 20).catch(() => []),
    ]);
    return { artist, tracks, albums };
  },
  async album(id) {
    const { fetchPlaylist } = await import("../../lib/music-api.ts");
    return fetchPlaylist(id);
  },
};
