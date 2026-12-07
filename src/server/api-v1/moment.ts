import { GENRES } from "../../lib/genres.ts";
import { DIVERSITY_WINDOW, MAX_PER_ARTIST, MIN_SLOT_PLAYS } from "../../lib/taste/constants.ts";
import { effectiveSlot, globalOf, scoreCandidate } from "../../lib/taste/model.ts";
import { isValidTimeZone, slotFor, type Part, type Slot } from "../../lib/taste/slots.ts";
import type { Track } from "../../lib/types.ts";
import { requireSessionUser, type SessionLookup } from "./auth.ts";
import type { AiProfile, TasteRow } from "./taste-store.ts";

/**
 * Moment-aware ranking and the "for this moment" Home shelf. Pure except for
 * the injected MomentDeps. Nothing here may fail or slow a request: callers get
 * null / an unranked list on any trouble, and no AI call is ever made here
 * (AI text is only read from the stored profile).
 */

export type MomentDeps = {
  /** The listener's taste profile (rebuilt when stale); `tz` is a validated IANA name or undefined. */
  ensureTaste(userId: string, tz?: string): Promise<TasteRow>;
  now?: () => number;
};

export type MomentShelf = {
  id: "for-this-moment";
  title: string;
  kind: "tracks";
  items: Track[];
  reason: string;
  slot: Slot;
};

export type MomentContext = { userId: string; taste: TasteRow; now: number; tz?: string; slot: Slot };

const TASTE_TIMEOUT_MS = 2000;
export const SHELF_SIZE = 20;

/** Parts of day, shown to people: "weekday mornings". */
export function slotLabel(slot: Slot): string {
  const [day, part] = slot.split("-");
  return `${day} ${part === "night" ? "nights" : `${part}s`}`;
}

/** What to play for someone we know nothing about yet, per part of day. `genre` is a GENRES[].api name. */
export const DEFAULT_MOMENTS: Record<Part, { title: string; genre: string; reason: string }> = {
  morning: { title: "Upbeat to start your day", genre: "Pop", reason: "Upbeat picks to get the morning going" },
  afternoon: { title: "Keep the afternoon moving", genre: "Electronic", reason: "Steady energy for the afternoon" },
  evening: { title: "Evening wind-down", genre: "R&B/Soul", reason: "Smooth picks for the evening" },
  night: { title: "Late-night calm", genre: "Lo-Fi", reason: "Slow and chill for late hours" },
};

const defaultFor = (slot: Slot) => DEFAULT_MOMENTS[slot.split("-")[1] as Part];

/**
 * Orders tracks for the listener's current moment (blend of global taste, current slot and exploration),
 * then enforces diversity: at most 2 per artist in the top 10. Stable for equal scores; never throws.
 * `orderWeight` mixes in the incoming order (the first item is worth this much more than the last) for lists whose order already means something.
 */
export function rankForMoment(
  tracks: Track[],
  taste: TasteRow | null,
  now: number,
  tz?: string,
  orderWeight = 0.001,
): Track[] {
  if (!tracks.length) return [];
  const zone = isValidTimeZone(tz) ? tz : (taste?.tz ?? undefined);
  let scored: { t: Track; score: number; i: number }[];
  if (!taste || taste.summary.plays <= 0) {
    scored = tracks.map((t, i) => ({ t, score: orderWeight * (1 - i / tracks.length), i }));
  } else {
    const profile = { global: globalOf(taste.slots), slots: taste.slots };
    scored = tracks.map((t, i) => {
      let s = 0;
      try {
        s = scoreCandidate({ genre: t.genre, artist: t.artist ?? "" }, profile, now, zone);
      } catch {
        s = 0;
      }
      return { t, score: s + orderWeight * (1 - i / tracks.length), i };
    });
  }
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return diversify(scored.map((s) => s.t));
}

/** Max 2 per artist within the first 10 slots; the rest keep their relative order after them. */
export function diversify(ranked: Track[]): Track[] {
  const top: Track[] = [];
  const rest: Track[] = [];
  const counts = new Map<string, number>();
  for (const t of ranked) {
    const a = (t.artist ?? "").trim().toLowerCase();
    const n = counts.get(a) ?? 0;
    if (top.length < DIVERSITY_WINDOW && n < MAX_PER_ARTIST) {
      top.push(t);
      counts.set(a, n + 1);
    } else rest.push(t);
  }
  return [...top, ...rest];
}

export function dedupeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter((t) => (t?.id && !seen.has(t.id) ? (seen.add(t.id), true) : false));
}

/** The Home shelf for the current slot. Title from the AI profile when present, otherwise a deterministic one. */
export function momentShelf(slot: Slot, tracks: Track[], ai?: AiProfile | null, hasHistory = true): MomentShelf {
  const def = defaultFor(slot);
  const aiTitle = ai?.shelves?.[slot]?.trim();
  const aiProfile = ai?.profile?.trim();
  const title = aiTitle || (hasHistory ? `For your ${slotLabel(slot)}` : def.title);
  const reason = hasHistory
    ? aiProfile
      ? aiProfile
      : `Based on what you play on ${slotLabel(slot)}`
    : def.reason;
  return { id: "for-this-moment", title, kind: "tracks", items: tracks.slice(0, SHELF_SIZE), reason, slot };
}

/** A GENRES[].api name for a stored (lower-cased) genre key, if the catalogue has one. */
export function catalogGenre(key: string): string | undefined {
  const k = key.trim().toLowerCase();
  return GENRES.find((g) => g.api.toLowerCase() === k || g.label.toLowerCase() === k || g.slug === k)?.api;
}

/** The listener's strongest catalogue genre for the current moment (borrowing neighbouring slots when thin). */
export function topMomentGenre(taste: TasteRow, slot: Slot): string | undefined {
  const profile = effectiveSlot(slot, taste.slots);
  const ranked = Object.entries(profile.genres).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  for (const [k] of ranked) {
    const g = catalogGenre(k);
    if (g) return g;
  }
  return undefined;
}

export const isThinSlot = (taste: TasteRow, slot: Slot) => (taste.slots[slot]?.plays ?? 0) < MIN_SLOT_PLAYS;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** `?tz=` when it is a real IANA zone, otherwise undefined (never an error). */
export function tzFromRequest(request: Request): string | undefined {
  try {
    const tz = new URL(request.url).searchParams.get("tz");
    return isValidTimeZone(tz) ? tz : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Optional authentication for public routes: a request without a (valid) bearer token gets null and
 * is served exactly as before. Any failure (bad token, DB down, slow taste lookup) also yields null.
 */
export async function momentFor(
  request: Request,
  lookup: SessionLookup | undefined,
  deps: MomentDeps | undefined,
): Promise<MomentContext | null> {
  if (!deps || !/^Bearer\s+\S+$/i.test(request.headers.get("authorization") ?? "")) return null;
  try {
    const user = await requireSessionUser(request, lookup);
    const tz = tzFromRequest(request);
    const now = (deps.now ?? Date.now)();
    const taste = await withTimeout(deps.ensureTaste(user.id, tz), TASTE_TIMEOUT_MS);
    const zone = tz ?? taste.tz ?? undefined;
    return { userId: user.id, taste, now, tz: zone, slot: slotFor(now, zone) };
  } catch (e) {
    if (!(e instanceof Response)) console.error("[api-v1] moment lookup failed", e);
    return null;
  }
}
