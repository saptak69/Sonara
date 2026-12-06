/**
 * iTunes Search API as a browse catalogue: artists, albums, an artist page and an album page.
 * Free, no key. Ids are `itunes_artist_<artistId>` and `itunes_album_<collectionId>`; tracks keep
 * the existing `itunes_<trackId>` so they play through the normal /stream flow.
 *
 * Pure mappers and ranking live here (tested); the fetchers take an AbortSignal and are wrapped
 * with caching in itunes-api.ts. iTunes has no artist photo, so an artist image is derived from
 * the artwork of their first album.
 */
import type { Artist, Playlist, Track } from "../types";
import { mapItunesTrack } from "./providers.ts";
import { fetchJson, withTimeout } from "./resilience.ts";

const API = "https://itunes.apple.com";

export type ItunesArtistRaw = {
  wrapperType?: string;
  artistId?: number;
  artistName?: string;
  primaryGenreName?: string;
};

export type ItunesCollectionRaw = {
  wrapperType?: string;
  collectionType?: string;
  artistId?: number;
  collectionId?: number;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  trackCount?: number;
  releaseDate?: string;
  primaryGenreName?: string;
};

export const ARTIST_PREFIX = "itunes_artist_";
export const ALBUM_PREFIX = "itunes_album_";

export function upscaleArtwork(url: string | undefined | null, size: number): string | null {
  return url ? url.replace(/\/\d+x\d+bb\./, `/${size}x${size}bb.`) : null;
}

export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function releaseYear(date?: string): number | undefined {
  const y = date ? Number(date.slice(0, 4)) : NaN;
  return Number.isFinite(y) && y > 1000 ? y : undefined;
}

export function mapItunesArtist(a: ItunesArtistRaw, image: string | null = null): Artist | null {
  if (!a.artistId || !a.artistName) return null;
  return {
    id: `${ARTIST_PREFIX}${a.artistId}`,
    name: a.artistName,
    handle: a.primaryGenreName,
    artwork: upscaleArtwork(image, 300),
    artworkLg: upscaleArtwork(image, 600),
  };
}

export function mapItunesAlbum(c: ItunesCollectionRaw, tracks?: Track[]): Playlist | null {
  if (!c.collectionId || !c.collectionName) return null;
  const year = releaseYear(c.releaseDate);
  return {
    id: `${ALBUM_PREFIX}${c.collectionId}`,
    name: c.collectionName,
    description: year ? String(year) : undefined,
    artwork: upscaleArtwork(c.artworkUrl100, 500),
    artworkLg: upscaleArtwork(c.artworkUrl100, 1000),
    trackCount: c.trackCount ?? tracks?.length ?? 0,
    isAlbum: true,
    owner: c.artistName,
    ownerId: c.artistId ? `${ARTIST_PREFIX}${c.artistId}` : undefined,
    year,
    ...(tracks ? { tracks } : {}),
  };
}

const VARIANT_WORDS = "deluxe|remaster(?:ed)?|expanded|edition|anniversary|bonus|version|reissue|mono|stereo|explicit|clean|collector";

/** "Awake (Deluxe Edition)" -> "Awake"; "Images and Words - 2013 Remaster" -> "Images and Words". */
export function baseAlbumTitle(name: string): string {
  return name
    .replace(new RegExp(`\\s*[\\(\\[][^)\\]]*(?:${VARIANT_WORDS})[^)\\]]*[\\)\\]]`, "gi"), "")
    .replace(new RegExp(`\\s+-\\s+[^-]*(?:${VARIANT_WORDS})[^-]*$`, "i"), "")
    .trim();
}

const isSingle = (name: string) => /\s-\s(single|ep)$/i.test(name);

/** One entry per album title: variants collapse onto the original (untouched title, then earliest release). */
export function dedupeAlbums(raw: ItunesCollectionRaw[]): ItunesCollectionRaw[] {
  const groups = new Map<string, ItunesCollectionRaw>();
  for (const c of raw) {
    if (!c.collectionId || !c.collectionName || isSingle(c.collectionName)) continue;
    const key = `${c.artistId ?? c.artistName}|${normalizeName(baseAlbumTitle(c.collectionName))}`;
    const have = groups.get(key);
    if (!have) {
      groups.set(key, c);
      continue;
    }
    const cPlain = baseAlbumTitle(c.collectionName) === c.collectionName;
    const havePlain = baseAlbumTitle(have.collectionName ?? "") === have.collectionName;
    const earlier = (c.releaseDate ?? "9999") < (have.releaseDate ?? "9999");
    if ((cPlain && !havePlain) || (cPlain === havePlain && earlier)) groups.set(key, c);
  }
  return [...groups.values()];
}

const tokens = (s: string) => normalizeName(s).split(" ").filter(Boolean);

/** Keep artists whose name plausibly answers the query (drops fuzzy-match noise). */
export function relevantArtists(query: string, artists: ItunesArtistRaw[]): ItunesArtistRaw[] {
  const nq = normalizeName(query);
  if (!nq) return [];
  const qt = new Set(tokens(query));
  return artists.filter((a) => {
    const na = normalizeName(a.artistName ?? "");
    if (!na) return false;
    if (na.includes(nq) || nq.includes(na)) return true;
    const at = tokens(na);
    const overlap = at.filter((t) => qt.has(t)).length;
    return overlap / Math.max(at.length, qt.size) >= 0.5;
  });
}

/** Keep albums whose title or artist covers most of the query terms. */
export function relevantAlbums(query: string, albums: ItunesCollectionRaw[]): ItunesCollectionRaw[] {
  const qt = tokens(query);
  if (!qt.length) return [];
  const nq = ` ${normalizeName(query)} `;
  return albums.filter((c) => {
    if (c.artistName && nq.includes(` ${normalizeName(c.artistName)} `)) return true; // artist named in the query
    const hay = new Set(tokens(`${c.collectionName ?? ""} ${c.artistName ?? ""}`));
    return qt.filter((t) => hay.has(t)).length / qt.length >= 0.6;
  });
}

const rawId = (id: string, prefix: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : "");
export const artistRawId = (id: string) => rawId(id, ARTIST_PREFIX);
export const albumRawId = (id: string) => rawId(id, ALBUM_PREFIX);

const TIMEOUT_MS = 5000;

async function call<T>(path: string): Promise<T> {
  return withTimeout("itunes", TIMEOUT_MS, (signal) => fetchJson<T>("itunes", `${API}${path}`, signal));
}

type Results<T> = { results?: T[] };

export async function searchItunesArtists(query: string, limit: number): Promise<ItunesArtistRaw[]> {
  const json = await call<Results<ItunesArtistRaw>>(
    `/search?term=${encodeURIComponent(query)}&entity=musicArtist&limit=${Math.min(25, limit + 5)}`,
  );
  return relevantArtists(query, json.results ?? []).slice(0, limit);
}

export async function searchItunesAlbums(query: string, limit: number): Promise<ItunesCollectionRaw[]> {
  const json = await call<Results<ItunesCollectionRaw>>(
    `/search?term=${encodeURIComponent(query)}&entity=album&limit=${Math.min(50, limit * 2 + 6)}`,
  );
  const albums = (json.results ?? []).filter((c) => c.wrapperType === "collection");
  return dedupeAlbums(relevantAlbums(query, albums)).slice(0, limit);
}

/** The artist row plus their albums (deduped). */
export async function lookupItunesArtist(rawArtistId: string): Promise<{ artist: ItunesArtistRaw | null; albums: ItunesCollectionRaw[] }> {
  const json = await call<Results<ItunesArtistRaw & ItunesCollectionRaw>>(
    `/lookup?id=${encodeURIComponent(rawArtistId)}&entity=album&limit=60`,
  );
  const rows = json.results ?? [];
  const artist = rows.find((r) => r.wrapperType === "artist") ?? null;
  const albums = dedupeAlbums(rows.filter((r) => r.wrapperType === "collection" && r.collectionType !== "Compilation"));
  return { artist, albums };
}

export async function lookupItunesArtistSongs(rawArtistId: string, limit: number): Promise<Track[]> {
  const json = await call<Results<Parameters<typeof mapItunesTrack>[0]>>(
    `/lookup?id=${encodeURIComponent(rawArtistId)}&entity=song&limit=${Math.min(100, limit + 10)}`,
  );
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const row of json.results ?? []) {
    const t = mapItunesTrack(row);
    if (!t) continue;
    const key = normalizeName(baseAlbumTitle(t.title));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out.slice(0, limit);
}

/** Album row and its tracks in disc/track order. */
export async function lookupItunesAlbum(rawCollectionId: string): Promise<Playlist | null> {
  const json = await call<Results<ItunesCollectionRaw & Parameters<typeof mapItunesTrack>[0] & { trackNumber?: number; discNumber?: number }>>(
    `/lookup?id=${encodeURIComponent(rawCollectionId)}&entity=song`,
  );
  const rows = json.results ?? [];
  const album = rows.find((r) => r.wrapperType === "collection");
  if (!album) return null;
  const tracks = rows
    .filter((r) => r.wrapperType === "track")
    .sort((a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
    .map((r) => mapItunesTrack(r))
    .filter((t): t is Track => t !== null);
  return mapItunesAlbum(album, tracks);
}
