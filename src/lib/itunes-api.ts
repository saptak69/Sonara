import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { serverCache, CACHE_TTL } from "./cache.server";
import type { Artist, Playlist, Track } from "./types";
import {
  albumRawId,
  artistRawId,
  lookupItunesAlbum,
  lookupItunesArtist,
  lookupItunesArtistSongs,
  mapItunesAlbum,
  mapItunesArtist,
  searchItunesAlbums,
  searchItunesArtists,
} from "./music/itunes-catalog.ts";

/** Server functions over the iTunes browse catalogue (see music/itunes-catalog.ts). All cached; failures give empty/null. */

/** Resolves iTunes preview-only track entries to full original streams and drops any that have no full stream. */
async function upgradeItunesTracksToFull(tracks: Track[]): Promise<Track[]> {
  if (!tracks.length) return [];
  const { resolveFullTrackStreamServerFn } = await import("./saavn-api");
  const CONCURRENCY = 6;
  const resolved: (Track | null)[] = new Array(tracks.length).fill(null);
  let cursor = 0;

  async function worker() {
    while (cursor < tracks.length) {
      const i = cursor++;
      const t = tracks[i];
      if (!t) continue;
      if (!t.preview && t.streamUrl && !t.streamUrl.includes("itunes.apple.com")) {
        resolved[i] = t;
        continue;
      }
      const full = await resolveFullTrackStreamServerFn({
        data: { title: t.title, artist: t.artist, duration: t.duration },
      }).catch(() => null);
      if (full?.streamUrl) {
        resolved[i] = {
          ...t,
          id: full.id,
          streamUrl: full.streamUrl,
          duration: full.duration || t.duration,
          source: full.source,
          preview: false,
        };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tracks.length) }, () => worker()));
  return resolved.filter((t): t is Track => t !== null);
}

/** Failures throw inside the cached fetcher so an outage is never cached; callers turn them into empty/null. */
async function artistWithImage(rawId: string): Promise<{ artist: Artist; albums: Playlist[] } | null> {
  try {
    return await serverCache.getOrFetch(`itunes_artist_page_${rawId}`, CACHE_TTL.ARTIST_PROFILE, async () => {
      const { artist, albums } = await lookupItunesArtist(rawId);
      if (!artist) return null;
      const mappedAlbums = albums.map((a) => mapItunesAlbum(a)).filter((a): a is Playlist => a !== null);
      const mapped = mapItunesArtist(artist, albums[0]?.artworkUrl100 ?? null);
      return mapped ? { artist: mapped, albums: mappedAlbums } : null;
    });
  } catch {
    return null;
  }
}

export const searchItunesArtistsServerFn = createServerFn({ method: "GET" })
  .validator((d: { query: string; limit?: number }) =>
    z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(25).default(8) }).parse(d),
  )
  .handler(async ({ data }): Promise<Artist[]> => {
    const key = `itunes_search_artists_${data.query.trim().toLowerCase()}_${data.limit}`;
    try {
      return await serverCache.getOrFetch(key, CACHE_TTL.SEARCH_RESULTS, async () => {
        const found = await searchItunesArtists(data.query, data.limit);
        const withImages = await Promise.all(
          found.map(async (a) => {
            const page = a.artistId ? await artistWithImage(String(a.artistId)) : null;
            return page?.artist ?? mapItunesArtist(a);
          }),
        );
        return withImages.filter((a): a is Artist => a !== null);
      });
    } catch {
      return [];
    }
  });

export const searchItunesAlbumsServerFn = createServerFn({ method: "GET" })
  .validator((d: { query: string; limit?: number }) =>
    z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(50).default(12) }).parse(d),
  )
  .handler(async ({ data }): Promise<Playlist[]> => {
    const key = `itunes_search_albums_${data.query.trim().toLowerCase()}_${data.limit}`;
    try {
      return await serverCache.getOrFetch(key, CACHE_TTL.SEARCH_RESULTS, async () => {
        const found = await searchItunesAlbums(data.query, data.limit);
        return found.map((c) => mapItunesAlbum(c)).filter((a): a is Playlist => a !== null);
      });
    } catch {
      return [];
    }
  });

const IdInput = z.object({ id: z.string().regex(/^itunes_(artist|album)_\d+$/) });

export const getItunesArtistServerFn = createServerFn({ method: "GET" })
  .validator((d: { id: string }) => IdInput.parse(d))
  .handler(async ({ data }): Promise<Artist | null> => (await artistWithImage(artistRawId(data.id)))?.artist ?? null);

export const getItunesArtistAlbumsServerFn = createServerFn({ method: "GET" })
  .validator((d: { id: string; limit?: number }) => IdInput.extend({ limit: z.number().int().min(1).max(60).default(20) }).parse(d))
  .handler(async ({ data }): Promise<Playlist[]> => ((await artistWithImage(artistRawId(data.id)))?.albums ?? []).slice(0, data.limit));

export const getItunesArtistTracksServerFn = createServerFn({ method: "GET" })
  .validator((d: { id: string; limit?: number }) => IdInput.extend({ limit: z.number().int().min(1).max(60).default(30) }).parse(d))
  .handler(async ({ data }): Promise<Track[]> => {
    const raw = artistRawId(data.id);
    try {
      return await serverCache.getOrFetch(`itunes_artist_full_songs_${raw}_${data.limit}`, CACHE_TTL.ARTIST_PROFILE, async () => {
        const songs = await lookupItunesArtistSongs(raw, data.limit);
        return upgradeItunesTracksToFull(songs);
      });
    } catch {
      return [];
    }
  });

export const getItunesAlbumServerFn = createServerFn({ method: "GET" })
  .validator((d: { id: string }) => IdInput.parse(d))
  .handler(async ({ data }): Promise<Playlist | null> => {
    const raw = albumRawId(data.id);
    try {
      return await serverCache.getOrFetch(`itunes_album_full_${raw}`, CACHE_TTL.ALBUM_DETAILS, async () => {
        const album = await lookupItunesAlbum(raw);
        if (!album) return null;
        const tracks = await upgradeItunesTracksToFull(album.tracks ?? []);
        return {
          ...album,
          tracks,
          trackCount: tracks.length || album.trackCount,
        };
      });
    } catch {
      return null;
    }
  });
