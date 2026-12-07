import { z } from "zod";
import type { Track } from "../../lib/types.ts";
import { requireUser, type SessionLookup } from "./auth.ts";
import { LibrarySettingsSchema, TrackSchema } from "./contracts.ts";
import { momentFor, rankForMoment, type MomentDeps } from "./moment.ts";
import { json } from "./respond.ts";

/**
 * Pure handlers for the authenticated per-user /api/v1 routes (library, playlists,
 * history, settings, weekly mix, version). Services are injected (see
 * library-deps.ts); every handler authenticates first with requireUser and passes
 * the caller's id to the deps, which scope every query by it.
 */

const PlaylistId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

// TrackSchema plus the length caps the database columns / abuse limits need.
export const StoredTrackSchema = TrackSchema.extend({
  id: z.string().min(1).max(200),
  title: z.string().max(300),
  artist: z.string().max(300),
  artwork: z.string().max(2000).nullable(),
  artworkLg: z.string().max(2000).nullable(),
  duration: z.number().min(0).max(36000),
  streamUrl: z.string().min(1).max(4000),
  genre: z.string().max(100).optional(),
});
export type TrackInput = z.infer<typeof StoredTrackSchema>;

export const SettingsInputSchema = z
  .object({
    autoplay: z.boolean(),
    volumeNormalization: z.boolean(),
    equalizerEnabled: z.boolean(),
    equalizerBands: z.array(z.number().min(-12).max(12)).length(5),
    bassBoost: z.number().min(0).max(10),
    equalizerPreset: z.string().max(40),
    playbackRate: z.number().min(0.5).max(3),
  })
  .partial();
export type LibrarySettings = z.infer<typeof LibrarySettingsSchema>;

const HistoryEventSchema = z.object({
  track: StoredTrackSchema,
  playedAt: z.number().int().positive().max(Date.now() + 24 * 3600 * 1000 * 365),
  durationPlayed: z.number().min(0).max(6 * 3600),
  completed: z.boolean(),
  skipped: z.boolean(),
  earlySkip: z.boolean(),
});
export type HistoryEvent = z.infer<typeof HistoryEventSchema>;

const HistoryBody = z.object({
  events: z.array(HistoryEventSchema).min(1).max(100),
  /** IANA timezone of the listener (slots are read off their own clock). Unknown names are ignored downstream. */
  tz: z.string().max(64).optional(),
});

export type LibrarySnapshot = {
  playlists: Array<{ id: string; name: string; description: string | null; createdAt: number; tracks: Track[] }>;
  likedTracks: Track[];
  recentlyPlayed: Track[];
  settings: LibrarySettings | null;
};
export type StoredPlaylist = { id: string; name: string; description: string | null; createdAt: number; tracks: Track[]; trackCount?: number };
export type MixSeed = { id: string; title: string; artist: string; genre?: string };

export type LibraryDeps = {
  snapshot(userId: string): Promise<LibrarySnapshot>;
  setLiked(userId: string, track: TrackInput, liked: boolean): Promise<void>;
  createPlaylist(
    userId: string,
    input: { id: string; name: string; description?: string; tracks: TrackInput[] },
  ): Promise<"created" | "exists" | "conflict">;
  listPlaylists(userId: string): Promise<Omit<StoredPlaylist, "tracks">[]>;
  getPlaylist(userId: string, id: string): Promise<StoredPlaylist | null>;
  updatePlaylist(userId: string, id: string, patch: { name?: string; description?: string | null }): Promise<boolean>;
  deletePlaylist(userId: string, id: string): Promise<boolean>;
  addTrack(userId: string, playlistId: string, track: TrackInput): Promise<boolean>;
  removeTrack(userId: string, playlistId: string, trackId: string): Promise<boolean>;
  recordHistory(userId: string, events: HistoryEvent[], tz?: string): Promise<number>;
  resetTaste(userId: string): Promise<void>;
  getSettings(userId: string): Promise<LibrarySettings | null>;
  saveSettings(userId: string, settings: LibrarySettings): Promise<LibrarySettings>;
  recentSeeds(userId: string): Promise<MixSeed[]>;
  weeklyMix(seeds: MixSeed[]): Promise<Track[]>;
};

const MAX_BODY = 1024 * 1024;
const bad = (error = "invalid_body") => json({ error }, { status: 400 });
const notFound = () => json({ error: "not_found" }, { status: 404 });

async function readBody(request: Request): Promise<unknown | Response> {
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: "too_large" }, { status: 413 });
    return JSON.parse(text);
  } catch {
    return bad();
  }
}

/** Auth, then body parse + validate. Returns the data, or a Response to send. */
async function authedBody<S extends z.ZodTypeAny>(
  request: Request,
  schema: S,
  lookup?: SessionLookup,
): Promise<{ userId: string; data: z.infer<S> } | Response> {
  const userId = await requireUser(request, lookup);
  const raw = await readBody(request);
  if (raw instanceof Response) return raw;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return bad();
  return { userId, data: parsed.data };
}

export async function handleLibrary(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  return json(await deps.snapshot(userId));
}

export async function handleLike(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const r = await authedBody(request, z.object({ track: StoredTrackSchema, liked: z.boolean() }), lookup);
  if (r instanceof Response) return r;
  await deps.setLiked(r.userId, r.data.track, r.data.liked);
  return json({ liked: r.data.liked });
}

const PlaylistName = z.string().trim().min(1).max(120);
const PlaylistDescription = z.string().trim().max(500);

export async function handleCreatePlaylist(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const r = await authedBody(
    request,
    z.object({
      id: PlaylistId.optional(),
      name: PlaylistName,
      description: PlaylistDescription.optional(),
      tracks: z.array(StoredTrackSchema).max(500).default([]),
    }),
    lookup,
  );
  if (r instanceof Response) return r;
  const id = r.data.id ?? `pl_${crypto.randomUUID()}`;
  const outcome = await deps.createPlaylist(r.userId, { ...r.data, id });
  if (outcome === "conflict") return json({ error: "id_taken" }, { status: 409 });
  return json({ id }, { status: outcome === "created" ? 201 : 200 });
}

export async function handleListPlaylists(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  return json({ playlists: await deps.listPlaylists(userId) });
}

export async function handleGetPlaylist(request: Request, id: string, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  if (!PlaylistId.safeParse(id).success) return notFound();
  const playlist = await deps.getPlaylist(userId, id);
  return playlist ? json({ playlist }) : notFound();
}

export async function handleUpdatePlaylist(request: Request, id: string, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const r = await authedBody(
    request,
    z.object({ name: PlaylistName.optional(), description: PlaylistDescription.nullable().optional() }).refine(
      (v) => v.name !== undefined || v.description !== undefined,
    ),
    lookup,
  );
  if (r instanceof Response) return r;
  if (!PlaylistId.safeParse(id).success) return notFound();
  return (await deps.updatePlaylist(r.userId, id, r.data)) ? json({ ok: true }) : notFound();
}

export async function handleDeletePlaylist(request: Request, id: string, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  if (!PlaylistId.safeParse(id).success) return notFound();
  return (await deps.deletePlaylist(userId, id)) ? json({ ok: true }) : notFound();
}

export async function handleAddPlaylistTrack(request: Request, id: string, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const r = await authedBody(request, z.object({ track: StoredTrackSchema }), lookup);
  if (r instanceof Response) return r;
  if (!PlaylistId.safeParse(id).success) return notFound();
  return (await deps.addTrack(r.userId, id, r.data.track)) ? json({ ok: true }) : notFound();
}

/** The track id comes from `?trackId=` (DELETE bodies are poorly supported by some clients). */
export async function handleRemovePlaylistTrack(request: Request, id: string, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  const trackId = z.string().min(1).max(200).safeParse(new URL(request.url).searchParams.get("trackId"));
  if (!trackId.success) return bad("invalid_query");
  if (!PlaylistId.safeParse(id).success) return notFound();
  return (await deps.removeTrack(userId, id, trackId.data)) ? json({ ok: true }) : notFound();
}

export async function handleHistory(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const r = await authedBody(request, HistoryBody, lookup);
  if (r instanceof Response) return r;
  const stored = await deps.recordHistory(r.userId, r.data.events, r.data.tz);
  return json({ received: r.data.events.length, stored });
}

/** DELETE /api/v1/me/taste: forget what Sonara learned about this listener's moments. */
export async function handleResetTaste(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  await deps.resetTaste(userId);
  return json({ ok: true });
}

export async function handleGetSettings(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const userId = await requireUser(request, lookup);
  return json({ settings: await deps.getSettings(userId) });
}

export async function handlePutSettings(request: Request, deps: LibraryDeps, lookup?: SessionLookup): Promise<Response> {
  const r = await authedBody(request, SettingsInputSchema, lookup);
  if (r instanceof Response) return r;
  return json({ settings: await deps.saveSettings(r.userId, r.data) });
}

export async function handleWeeklyMix(
  request: Request,
  deps: LibraryDeps,
  lookup?: SessionLookup,
  moment?: MomentDeps,
): Promise<Response> {
  const userId = await requireUser(request, lookup);
  try {
    const seeds = await deps.recentSeeds(userId);
    if (!seeds.length) return json({ tracks: [] });
    const mix = await deps.weeklyMix(seeds);
    // Same moment ranking as Home (optional `?tz=`); any trouble leaves the mix as built.
    const ctx = await momentFor(request, lookup, moment);
    return json({ tracks: ctx ? rankForMoment(mix, ctx.taste, ctx.now, ctx.tz, 0.05) : mix });
  } catch (e) {
    console.error("[api-v1] weekly mix failed", e);
    return json({ tracks: [], degraded: true });
  }
}

// TODO: static placeholder until a real release channel exists; bump when the
// Android app ships a build that must (minSupported) or should (latest) be installed.
export const APP_VERSION_INFO = { minSupported: 1, latest: 1, updateUrl: "https://sonara-murex.vercel.app" };

export function handleVersion(_request: Request): Response {
  return json(APP_VERSION_INFO);
}
