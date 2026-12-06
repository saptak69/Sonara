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
      return await serverCache.getOrFetch(`itunes_artist_songs_${raw}_${data.limit}`, CACHE_TTL.ARTIST_PROFILE, () =>
        lookupItunesArtistSongs(raw, data.limit),
      );
    } catch {
      return [];
    }
  });

export const getItunesAlbumServerFn = createServerFn({ method: "GET" })
  .validator((d: { id: string }) => IdInput.parse(d))
  .handler(async ({ data }): Promise<Playlist | null> => {
    const raw = albumRawId(data.id);
    try {
      return await serverCache.getOrFetch(`itunes_album_${raw}`, CACHE_TTL.ALBUM_DETAILS, () => lookupItunesAlbum(raw));
    } catch {
      return null;
    }
  });
