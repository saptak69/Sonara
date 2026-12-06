import { z } from "zod";
import { resolvePlayableUrl } from "../../components/player/engine/playable-url.ts";
import { GENRES } from "../../lib/genres.ts";
import type { Track } from "../../lib/types.ts";
import { json } from "./respond.ts";

/**
 * Pure handlers for the /api/v1 catalog routes. Services are injected so the
 * handlers can be tested without providers; see catalog-deps.ts for the real ones.
 *
 * Failure policy: list endpoints (search, home, radio, explore) answer 200 with
 * an empty list and `degraded: true` when providers throw, and never invent
 * songs. Single-resource endpoints answer 404 (unknown id) or 502 (provider down).
 */

export type Lyrics = { plain: string; synced: unknown; instrumental: boolean };
export type Suggestions = { queries: string[]; topMatches: unknown[] };
export type RadioInput = {
  seed: { id: string; title: string; artist: string; genre?: string; duration?: number; source?: string };
  exclude: { id: string; title: string; artist: string }[];
  limit: number;
};

export type CatalogDeps = {
  search(q: string, limit: number): Promise<Track[]>;
  suggest(q: string): Promise<Suggestions>;
  track(id: string): Promise<Track | null>;
  trending(limit: number, genre?: string): Promise<Track[]>;
  legacyEnabled(): boolean;
  legacyTrending(limit: number): Promise<Track[]>;
  resolveFull(title: string, artist: string): Promise<{ streamUrl: string; duration: number } | null>;
  radio(input: RadioInput): Promise<Track[]>;
  lyrics(title: string, artist: string, duration?: number): Promise<Lyrics | null>;
};

export type Shelf = {
  id: string;
  title: string;
  kind: "tracks" | "playlists" | "artists" | "stations";
  items: unknown[];
};

const bad = (error: string) => json({ error }, { status: 400 });

function fail(what: string, e: unknown): void {
  console.error(`[api-v1] ${what} failed`, e);
}

const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(24),
});

export async function handleSearch(request: Request, deps: CatalogDeps): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const parsed = SearchQuery.safeParse({ q: sp.get("q") ?? "", limit: sp.get("limit") ?? undefined });
  if (!parsed.success) return bad("invalid_query");
  try {
    return json({ tracks: await deps.search(parsed.data.q, parsed.data.limit) });
  } catch (e) {
    fail("search", e);
    return json({ tracks: [], degraded: true });
  }
}

export async function handleSuggest(request: Request, deps: CatalogDeps): Promise<Response> {
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  if (!q) return bad("invalid_query");
  try {
    return json(await deps.suggest(q.slice(0, 80)));
  } catch (e) {
    fail("suggest", e);
    return json({ queries: [], topMatches: [], degraded: true });
  }
}

export async function handleTrack(_request: Request, id: string, deps: CatalogDeps): Promise<Response> {
  if (!id || id.length > 200) return bad("invalid_id");
  let track: Track | null;
  try {
    track = await deps.track(id);
  } catch (e) {
    fail("track", e);
    return json({ error: "unavailable" }, { status: 502 });
  }
  return track ? json({ track }) : json({ error: "not_found" }, { status: 404 });
}

export async function handleStream(_request: Request, id: string, deps: CatalogDeps): Promise<Response> {
  if (!id || id.length > 200) return bad("invalid_id");
  let track: Track | null;
  try {
    track = await deps.track(id);
  } catch (e) {
    fail("stream track lookup", e);
    return json({ error: "unavailable" }, { status: 502 });
  }
  if (!track) return json({ error: "not_found" }, { status: 404 });

  const full: { url: string; preview: boolean }[] = [];
  const previews: { url: string; preview: boolean }[] = [];

  // A full-length stream found by title/artist is preferred over the track's own url.
  if (deps.legacyEnabled() && track.kind !== "radio" && track.source !== "saavn" && !track.id.startsWith("saavn_")) {
    try {
      const found = await deps.resolveFull(track.title, track.artist);
      if (found?.streamUrl) full.push({ url: resolvePlayableUrl({ streamUrl: found.streamUrl, kind: "track" }), preview: false });
    } catch (e) {
      fail("full stream resolve", e);
    }
  }
  if (track.streamUrl) {
    const own = { url: resolvePlayableUrl(track), preview: track.preview === true };
    (own.preview ? previews : full).push(own);
  }

  const seen = new Set<string>();
  const candidates = [...full, ...previews].filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true)));
  if (!candidates.length) return json({ error: "no_stream" }, { status: 404 });
  return json({ candidates });
}

const MAX_RADIO_BODY = 16 * 1024;

const RadioBody = z.object({
  seed: z.object({
    id: z.string().min(1).max(200),
    title: z.string().max(300),
    artist: z.string().max(300),
    genre: z.string().max(80).optional(),
    duration: z.number().min(0).max(36000).optional(),
    source: z.string().max(40).optional(),
  }),
  exclude: z
    .array(z.object({ id: z.string().max(200), title: z.string().max(300), artist: z.string().max(300) }))
    .max(300)
    .default([]),
  limit: z.number().int().min(1).max(50).default(20),
});

export async function handleRadio(request: Request, deps: CatalogDeps): Promise<Response> {
  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_RADIO_BODY) return json({ error: "too_large" }, { status: 413 });
    raw = JSON.parse(text);
  } catch {
    return bad("invalid_body");
  }
  const parsed = RadioBody.safeParse(raw);
  if (!parsed.success) return bad("invalid_body");
  try {
    return json({ tracks: await deps.radio(parsed.data) });
  } catch (e) {
    fail("radio", e);
    return json({ tracks: [], degraded: true });
  }
}

export async function handleLyrics(request: Request, deps: CatalogDeps): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const parsed = z
    .object({
      title: z.string().trim().min(1).max(300),
      artist: z.string().trim().min(1).max(300),
      duration: z.coerce.number().min(0).max(36000).optional(),
    })
    .safeParse({ title: sp.get("title") ?? "", artist: sp.get("artist") ?? "", duration: sp.get("duration") ?? undefined });
  if (!parsed.success) return bad("invalid_query");
  try {
    return json({ lyrics: await deps.lyrics(parsed.data.title, parsed.data.artist, parsed.data.duration) });
  } catch (e) {
    fail("lyrics", e);
    return json({ lyrics: null, degraded: true });
  }
}

export async function handleExplore(request: Request, deps: CatalogDeps): Promise<Response> {
  const sp = new URL(request.url).searchParams;
  const slug = sp.get("genre");
  if (!slug) {
    return json({ genres: GENRES.map((g) => ({ slug: g.slug, label: g.label, hint: g.hint, artwork: g.image ?? null })) });
  }
  const genre = GENRES.find((g) => g.slug === slug);
  if (!genre) return bad("unknown_genre");
  const parsedLimit = z.coerce.number().int().min(1).max(50).default(20).safeParse(sp.get("limit") ?? undefined);
  if (!parsedLimit.success) return bad("invalid_query");
  const limit = parsedLimit.data;
  try {
    return json({ genre: genre.slug, tracks: await deps.trending(limit, genre.api) });
  } catch (e) {
    fail("explore", e);
    return json({ genre: genre.slug, tracks: [], degraded: true });
  }
}

export async function handleHome(_request: Request, deps: CatalogDeps): Promise<Response> {
  let degraded = false;
  const attempt = async (name: string, run: () => Promise<Track[]>): Promise<Track[]> => {
    try {
      const tracks = await run();
      if (!tracks.length) degraded = true;
      return tracks;
    } catch (e) {
      fail(`home ${name}`, e);
      degraded = true;
      return [];
    }
  };

  const legacy = deps.legacyEnabled();
  const [independent, saavn] = await Promise.all([
    attempt("trending", () => deps.trending(20)),
    legacy ? attempt("legacy trending", () => deps.legacyTrending(20)) : Promise.resolve([] as Track[]),
  ]);

  const shelves: Shelf[] = [];
  if (independent.length) shelves.push({ id: "trending-independent", title: "Trending from independent artists", kind: "tracks", items: independent });
  if (saavn.length) shelves.push({ id: "trending-saavn", title: "Popular right now", kind: "tracks", items: saavn });
  // Pointer only: the mix is built from the listener's recents, so the app asks for it separately.
  shelves.push({
    id: "weekly-mix",
    title: "Made for you",
    kind: "stations",
    items: [{ id: "weekly-mix", title: "Your Weekly Mix", subtitle: "Built from what you've been playing" }],
  });
  shelves.push({
    id: "genres",
    title: "Browse by genre",
    kind: "stations",
    items: GENRES.map((g) => ({ id: g.slug, title: g.label, subtitle: g.hint, artwork: g.image ?? null, genre: g.api })),
  });
  return json(degraded ? { shelves, degraded: true } : { shelves });
}
