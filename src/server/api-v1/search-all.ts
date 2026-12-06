import { z } from "zod";
import type { Artist, Playlist, Track } from "../../lib/types.ts";
import { json } from "./respond.ts";

/**
 * GET /api/v1/search/all: one call that answers like YouTube Music search. A top result
 * (artist, album or track), then tracks, albums and artists. Sub-searches run in parallel
 * and one failing never fails the call; the response is flagged `degraded` instead.
 */

export type TopResult =
  | { type: "artist"; item: Artist }
  | { type: "album"; item: Playlist }
  | { type: "track"; item: Track };

export type SearchAllDeps = {
  tracks(q: string, limit: number): Promise<Track[]>;
  albums(q: string, limit: number): Promise<Playlist[]>;
  artists(q: string, limit: number): Promise<Artist[]>;
  /** Best-known songs of an artist (used when an artist is the top result). */
  artistTracks(artistId: string, limit: number): Promise<Track[]>;
};

export type SearchAllResult = {
  top: TopResult | null;
  tracks: Track[];
  albums: Playlist[];
  artists: Artist[];
  degraded?: true;
};

const Query = z.object({ q: z.string().trim().min(1).max(200) });

export function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const words = (s: string) => norm(s).split(" ").filter(Boolean);

/** Query overlap with a name, 0..1 (share of query words present). */
function overlap(q: string, text: string): number {
  const qw = words(q);
  if (!qw.length) return 0;
  const have = new Set(words(text));
  return qw.filter((w) => have.has(w)).length / qw.length;
}

/** The title is the query, or the query is "<title> <by>" / "<by> <title>". */
function titleHit(nq: string, title: string, by: string | undefined): boolean {
  const nt = norm(title);
  if (nt.length < 3) return false;
  if (nq === nt) return true;
  if (!` ${nq} `.includes(` ${nt} `)) return false;
  const rest = ` ${nq} `.replace(` ${nt} `, " ").trim();
  const nb = norm(by ?? "");
  return rest.length > 0 && nb.length > 0 && (nb.includes(rest) || rest.includes(nb));
}

const sameName = (a: string, b: string) => norm(a) === norm(b);

export function pickTop(q: string, tracks: Track[], albums: Playlist[], artists: Artist[]): TopResult | null {
  const nq = norm(q);
  if (!nq) return null;
  const exactArtist = artists.find((a) => norm(a.name) === nq);
  if (exactArtist) return { type: "artist", item: exactArtist };
  const album = albums.find((a) => titleHit(nq, a.name, a.owner));
  if (album) return { type: "album", item: album };
  const track = tracks.find((t) => titleHit(nq, t.title, t.artist));
  if (track) return { type: "track", item: track };
  const prefixArtist = artists.find((a) => {
    const na = norm(a.name);
    return na.length >= 2 && (na.startsWith(nq) || nq.startsWith(`${na} `));
  });
  if (prefixArtist) return { type: "artist", item: prefixArtist };
  if (tracks[0]) return { type: "track", item: tracks[0] };
  return null;
}

/** Tracks by the artist (title/artist match, not reuploads by random accounts) first; order otherwise kept. */
export function rankTracks(tracks: Track[], artistName: string | null): Track[] {
  const seen = new Set<string>();
  const unique = tracks.filter((t) => {
    const key = t.id || `${norm(t.title)}|${norm(t.artist)}`;
    const alt = `${norm(t.title)}|${norm(t.artist)}`;
    if (seen.has(key) || seen.has(alt)) return false;
    seen.add(key);
    seen.add(alt);
    return true;
  });
  if (!artistName) return unique;
  const wanted = norm(artistName);
  const byArtist = (t: Track) => {
    const a = norm(t.artist);
    return a === wanted || ` ${a} `.includes(` ${wanted} `);
  };
  return [...unique.filter(byArtist), ...unique.filter((t) => !byArtist(t))];
}

export async function handleSearchAll(request: Request, deps: SearchAllDeps): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const parsed = Query.safeParse({ q: sp.get("q") ?? "" });
  if (!parsed.success) return json({ error: "invalid_query" }, { status: 400 });
  const q = parsed.data.q;

  const [t, al, ar] = await Promise.allSettled([deps.tracks(q, 24), deps.albums(q, 12), deps.artists(q, 8)]);
  let degraded = false;
  const take = <T>(r: PromiseSettledResult<T[]>, what: string): T[] => {
    if (r.status === "fulfilled") return r.value ?? [];
    console.error(`[api-v1] search/all ${what} failed`, r.reason);
    degraded = true;
    return [];
  };
  let tracks = take(t, "tracks");
  const albumsRaw = take(al, "albums");
  const artistsRaw = take(ar, "artists");

  // Artist names must closely match the query: "Performed by X of Dream Theater" is not Dream Theater.
  const nq = norm(q);
  const inQuery = (name: string) => ` ${nq} `.includes(` ${norm(name)} `);
  const artists = artistsRaw
    .filter((a) => {
      if (!norm(a.name)) return false;
      if (inQuery(a.name)) return true; // artist named in the query
      return ` ${norm(a.name)} `.includes(` ${nq} `) && words(q).length / words(a.name).length >= 0.6;
    })
    .sort((a, b) => Number(norm(b.name) === nq) - Number(norm(a.name) === nq))
    .slice(0, 6);
  let albums = albumsRaw.filter((a) => overlap(q, `${a.name} ${a.owner ?? ""}`) >= 0.6 || (!!a.owner && inQuery(a.owner)));

  let top = pickTop(q, tracks, albums, artists);
  const topArtistName = top?.type === "artist" ? top.item.name : top?.type === "album" ? (top.item.owner ?? null) : top?.type === "track" ? top.item.artist : null;
  const topArtistId = top?.type === "artist" ? top.item.id : top?.type === "album" ? (top.item.ownerId ?? null) : null;

  // YT-Music style: with an artist on top, their best songs lead the list.
  if (topArtistId && top?.type === "artist") {
    try {
      const songs = await deps.artistTracks(topArtistId, 10);
      tracks = [...songs, ...tracks];
    } catch (e) {
      console.error("[api-v1] search/all artist tracks failed", e);
      degraded = true;
    }
  }
  tracks = rankTracks(tracks, topArtistName);
  if (top?.type === "track") {
    const first = tracks.find((x) => x.id === top!.item.id);
    if (first) top = { type: "track", item: first };
  }
  if (topArtistName) {
    const mine = (a: Playlist) => !!a.owner && sameName(a.owner, topArtistName);
    albums = [...albums.filter(mine), ...albums.filter((a) => !mine(a))];
  }

  const result: SearchAllResult = { top, tracks: tracks.slice(0, 24), albums, artists };
  if (degraded) result.degraded = true;
  return json(result);
}
