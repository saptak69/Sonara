import { z } from "zod";
import type { Artist, Playlist, Track } from "../../lib/types.ts";
import { json } from "./respond.ts";

/**
 * Pure handlers for the browse routes the native app needs beyond the catalog:
 * live radio stations, an artist page and a catalog album/playlist page.
 * Same failure policy as catalog.ts: lists degrade to an empty 200, single
 * resources answer 404 (unknown id) or 502 (provider down). Never invents data.
 */

export type ArtistPage = { artist: Artist; tracks: Track[]; albums: Playlist[] };

export type BrowseDeps = {
  /** Live stations as playable tracks (kind "radio"); a null query means the popular list. */
  stations(query: string | null, limit: number): Promise<Track[]>;
  artist(id: string): Promise<ArtistPage | null>;
  album(id: string): Promise<Playlist | null>;
};

const bad = (error: string) => json({ error }, { status: 400 });

function fail(what: string, e: unknown): void {
  console.error(`[api-v1] ${what} failed`, e);
}

const StationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});

export async function handleStations(request: Request, deps: BrowseDeps): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const parsed = StationsQuery.safeParse({ q: sp.get("q") ?? undefined, limit: sp.get("limit") ?? undefined });
  if (!parsed.success) return bad("invalid_query");
  const q = parsed.data.q ? parsed.data.q : null;
  try {
    const tracks = (await deps.stations(q, parsed.data.limit)).filter((t) => t.kind === "radio" && t.streamUrl);
    return json({ tracks });
  } catch (e) {
    fail("stations", e);
    return json({ tracks: [], degraded: true });
  }
}

const validId = (id: string) => id.length > 0 && id.length <= 200;

export async function handleArtist(_request: Request, id: string, deps: BrowseDeps): Promise<Response> {
  if (!validId(id)) return bad("invalid_id");
  let page: ArtistPage | null;
  try {
    page = await deps.artist(id);
  } catch (e) {
    fail("artist", e);
    return json({ error: "unavailable" }, { status: 502 });
  }
  return page ? json(page) : json({ error: "not_found" }, { status: 404 });
}

export async function handleAlbum(_request: Request, id: string, deps: BrowseDeps): Promise<Response> {
  if (!validId(id)) return bad("invalid_id");
  let playlist: Playlist | null;
  try {
    playlist = await deps.album(id);
  } catch (e) {
    fail("album", e);
    return json({ error: "unavailable" }, { status: 502 });
  }
  return playlist ? json({ playlist }) : json({ error: "not_found" }, { status: 404 });
}
