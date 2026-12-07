import {
  BLEND,
  DAY_MS,
  EVENT_WEIGHTS,
  HALF_LIFE_DAYS,
  MIN_SLOT_PLAYS,
  NEIGHBOUR_WEIGHT,
} from "./constants.ts";
import { ALL_SLOTS, neighbours, slotFor, type Slot } from "./slots.ts";

export type PlayEvent = {
  at: number;
  genre?: string;
  artist: string;
  completion: number;
  liked?: boolean;
  skipped?: boolean;
  replayed?: boolean;
};

export type SlotProfile = { plays: number; genres: Record<string, number>; artists: Record<string, number> };
export type TasteProfile = { global: SlotProfile; slots: Record<Slot, SlotProfile> };

const key = (s: string) => s.trim().toLowerCase();
const emptyProfile = (): SlotProfile => ({ plays: 0, genres: {}, artists: {} });

export function emptySlots(): Record<Slot, SlotProfile> {
  return Object.fromEntries(ALL_SLOTS.map((s) => [s, emptyProfile()])) as Record<Slot, SlotProfile>;
}

/** Weight of one play: 1 for a fresh one, 0.5 after the half-life; future clocks count as fresh. */
export function decay(at: number, now: number): number {
  const age = Math.max(0, now - at);
  return Math.pow(0.5, age / (HALF_LIFE_DAYS * DAY_MS));
}

/** Signed evidence of a single play before decay. */
export function eventValue(e: PlayEvent): number {
  const completion = Math.min(1, Math.max(0, Number.isFinite(e.completion) ? e.completion : 0));
  return (
    completion +
    (e.liked ? EVENT_WEIGHTS.like : 0) +
    (e.replayed ? EVENT_WEIGHTS.replay : 0) -
    (e.skipped ? EVENT_WEIGHTS.skip : 0)
  );
}

function add(p: SlotProfile, e: PlayEvent, w: number): void {
  p.plays += 1;
  if (e.genre) p.genres[key(e.genre)] = (p.genres[key(e.genre)] ?? 0) + w;
  if (e.artist) p.artists[key(e.artist)] = (p.artists[key(e.artist)] ?? 0) + w;
}

/** Decayed per-slot affinity maps (slots in the listener's own timezone). */
export function buildSlots(events: PlayEvent[], tz: string | undefined, now: number): Record<Slot, SlotProfile> {
  const slots = emptySlots();
  for (const e of events) {
    if (!Number.isFinite(e.at)) continue;
    add(slots[slotFor(e.at, tz)], e, decay(e.at, now) * eventValue(e));
  }
  return slots;
}

/** The all-slots profile, summed from the slot maps. */
export function globalOf(slots: Record<Slot, SlotProfile>): SlotProfile {
  const g = emptyProfile();
  for (const s of ALL_SLOTS) {
    const p = slots[s];
    if (!p) continue;
    g.plays += p.plays;
    for (const [k, v] of Object.entries(p.genres)) g.genres[k] = (g.genres[k] ?? 0) + v;
    for (const [k, v] of Object.entries(p.artists)) g.artists[k] = (g.artists[k] ?? 0) + v;
  }
  return g;
}

function merge(base: SlotProfile, extra: SlotProfile[], weight: number): SlotProfile {
  const out: SlotProfile = { plays: base.plays, genres: { ...base.genres }, artists: { ...base.artists } };
  for (const n of extra) {
    for (const [k, v] of Object.entries(n.genres)) out.genres[k] = (out.genres[k] ?? 0) + v * weight;
    for (const [k, v] of Object.entries(n.artists)) out.artists[k] = (out.artists[k] ?? 0) + v * weight;
  }
  return out;
}

/** Share of the profile's positive mass the candidate holds, in [-1, 1]. */
function share(map: Record<string, number>, k: string | undefined): number {
  if (!k) return 0;
  let total = 0;
  for (const v of Object.values(map)) if (v > 0) total += v;
  if (total <= 0) return 0;
  return Math.max(-1, Math.min(1, (map[key(k)] ?? 0) / total));
}

function affinity(p: SlotProfile, c: { genre?: string; artist: string }): number {
  return 0.5 * share(p.genres, c.genre) + 0.5 * share(p.artists, c.artist);
}

/** The slot profile to score against: a thin slot borrows its neighbours at 0.3. */
export function effectiveSlot(slot: Slot, slots: Record<Slot, SlotProfile>): SlotProfile {
  const own = slots[slot] ?? emptyProfile();
  if (own.plays >= MIN_SLOT_PLAYS) return own;
  return merge(own, neighbours(slot).map((n) => slots[n] ?? emptyProfile()), NEIGHBOUR_WEIGHT);
}

/**
 * Blend: 0.5 global + 0.4 current slot + 0.1 exploration (a deterministic
 * bonus for artists and genres the listener has never played).
 */
export function scoreCandidate(
  c: { genre?: string; artist: string },
  p: { global: SlotProfile; slots: Record<Slot, SlotProfile> },
  now: number,
  tz?: string,
): number {
  const slot = slotFor(now, tz);
  const unseen =
    !(p.global.artists[key(c.artist)] !== undefined) && !(c.genre && p.global.genres[key(c.genre)] !== undefined) ? 1 : 0;
  return (
    BLEND.global * affinity(p.global, c) +
    BLEND.slot * affinity(effectiveSlot(slot, p.slots), c) +
    BLEND.explore * unseen
  );
}
