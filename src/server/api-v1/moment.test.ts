import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSlots, type PlayEvent } from "../../lib/taste/model.ts";
import type { Track } from "../../lib/types.ts";
import type { SessionLookup } from "./auth.ts";
import { DEFAULT_MOMENTS, diversify, momentFor, momentShelf, rankForMoment, topMomentGenre, tzFromRequest, type MomentDeps } from "./moment.ts";
import { summarize, type AiProfile, type TasteRow } from "./taste-store.ts";

const NOW = Date.parse("2026-12-07T09:00:00Z"); // Monday morning, UTC
const NIGHT = Date.parse("2026-12-05T23:30:00Z"); // Saturday night, UTC
const WEEK = 7 * 24 * 3600_000;

const mk = (id: string, genre: string | undefined, artist = `artist-${id}`): Track => ({
  id,
  title: `Title ${id}`,
  artist,
  artwork: null,
  artworkLg: null,
  duration: 200,
  streamUrl: `https://example.com/${id}.mp3`,
  genre,
  kind: "track",
});

export function tasteOf(events: PlayEvent[], over: Partial<TasteRow> = {}): TasteRow {
  const slots = buildSlots(events, "UTC", NOW);
  return { userId: "u", tz: "UTC", slots, summary: summarize(slots), ai: null, updatedAt: NOW, aiUpdatedAt: null, aiAttemptedAt: null, resetAt: null, ...over };
}
const plays = (n: number, genre: string, base: number): PlayEvent[] =>
  Array.from({ length: n }, (_, i) => ({ at: base - i * WEEK, genre, artist: `${genre}-a${i % 3}`, completion: 1 }));

const rockMorningNightChill = () => tasteOf([...plays(12, "Rock", NOW), ...plays(12, "Chill", NIGHT)]);

test("rankForMoment: no taste keeps the provider order", () => {
  const tracks = [mk("a", "Rock"), mk("b", "Chill"), mk("c", "Pop")];
  assert.deepEqual(rankForMoment(tracks, null, NOW).map((t) => t.id), ["a", "b", "c"]);
  assert.deepEqual(rankForMoment(tracks, tasteOf([]), NOW, "Nope/Zone").map((t) => t.id), ["a", "b", "c"]);
  assert.deepEqual(rankForMoment([], null, NOW), []);
});

test("rankForMoment: loved-genre tracks outrank others only at the matching slot", () => {
  const taste = rockMorningNightChill();
  const tracks = [mk("chill", "Chill", "x1"), mk("rock", "Rock", "x2"), mk("pop", "Pop", "x3")];
  assert.equal(rankForMoment(tracks, taste, NOW, "UTC")[0].id, "rock");
  assert.equal(rankForMoment(tracks, taste, NIGHT + 1000, "UTC")[0].id, "chill");
});

test("rankForMoment: at most 2 per artist in the top 10, nothing dropped", () => {
  const taste = rockMorningNightChill();
  const tracks = [
    ...Array.from({ length: 6 }, (_, i) => mk(`same${i}`, "Rock", "Same Artist")),
    ...Array.from({ length: 8 }, (_, i) => mk(`o${i}`, "Pop", `Other ${i}`)),
  ];
  const out = rankForMoment(tracks, taste, NOW, "UTC");
  assert.equal(out.length, tracks.length);
  const top = out.slice(0, 10);
  assert.ok(top.filter((t) => t.artist === "Same Artist").length <= 2);
  assert.equal(new Set(out.map((t) => t.id)).size, tracks.length);
  assert.equal(diversify([]).length, 0);
});

test("rankForMoment: a bad tz string falls back to the stored one, never throws", () => {
  const taste = rockMorningNightChill();
  const out = rankForMoment([mk("a", "Rock"), mk("b", "Chill")], taste, NOW, "Nope/Zone");
  assert.equal(out[0].id, "a");
});

test("momentShelf: AI title and profile when present, deterministic copy otherwise", () => {
  const ai: AiProfile = {
    profile: "Guitar-forward mornings, mellow nights.",
    shelves: { "weekday-morning": "Monday-morning commute" } as AiProfile["shelves"],
    seeds: [],
  };
  const withAi = momentShelf("weekday-morning", [mk("a", "Rock")], ai);
  assert.equal(withAi.title, "Monday-morning commute");
  assert.equal(withAi.reason, ai.profile);
  assert.equal(withAi.id, "for-this-moment");
  assert.equal(withAi.slot, "weekday-morning");
  const plain = momentShelf("weekend-night", [mk("a", "Rock")], null);
  assert.match(plain.title, /weekend nights/);
  assert.match(plain.reason, /weekend nights/);
  const cold = momentShelf("weekday-night", [mk("a", "Rock")], null, false);
  assert.equal(cold.title, DEFAULT_MOMENTS.night.title);
  assert.equal(cold.items.length, 1);
});

test("topMomentGenre maps to a catalogue genre name, borrowing neighbours when thin", () => {
  const taste = tasteOf([...plays(12, "Rock", NOW)]);
  assert.equal(topMomentGenre(taste, "weekday-morning"), "Rock");
  assert.equal(topMomentGenre(tasteOf([...plays(3, "Totally Unknown", NOW)]), "weekday-morning"), undefined);
});

const lookup: SessionLookup = async (t) => (t === "good" ? { id: "u", email: null, name: null, image: null } : null);
const reqWith = (headers: Record<string, string> = {}, path = "/x") => new Request(`http://x${path}`, { headers });

test("momentFor: null without a valid token and the deps are never called", async () => {
  let called = 0;
  const deps: MomentDeps = { ensureTaste: async () => (called++, tasteOf([])), now: () => NOW };
  assert.equal(await momentFor(reqWith(), lookup, deps), null);
  assert.equal(await momentFor(reqWith({ authorization: "Bearer nope" }), lookup, deps), null);
  assert.equal(await momentFor(reqWith({ authorization: "Basic abc" }), lookup, deps), null);
  assert.equal(await momentFor(reqWith({ authorization: "Bearer good" }), lookup, undefined), null);
  assert.equal(called, 0);
});

test("momentFor: valid token gives the slot in the request tz; invalid tz is ignored", async () => {
  const seen: unknown[] = [];
  const deps: MomentDeps = { ensureTaste: async (_u, tz) => (seen.push(tz), tasteOf([], { tz: null })), now: () => NOW };
  const kolkata = await momentFor(reqWith({ authorization: "Bearer good" }, "/x?tz=Asia/Kolkata"), lookup, deps);
  assert.equal(kolkata?.slot, "weekday-afternoon"); // Monday 09:00Z is 14:30 IST
  const bad = await momentFor(reqWith({ authorization: "Bearer good" }, "/x?tz=Nope/Zone"), lookup, deps);
  assert.equal(bad?.slot, "weekday-morning");
  assert.deepEqual(seen, ["Asia/Kolkata", undefined]);
  assert.equal(tzFromRequest(reqWith({}, "/x?tz=%E0%A4%A")), undefined);
});

test("momentFor: a failing or hanging taste lookup yields null, not an error", async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    const failing: MomentDeps = { ensureTaste: async () => Promise.reject(new Error("db down")), now: () => NOW };
    assert.equal(await momentFor(reqWith({ authorization: "Bearer good" }), lookup, failing), null);
    const hanging: MomentDeps = { ensureTaste: () => new Promise(() => {}), now: () => NOW };
    const started = Date.now();
    assert.equal(await momentFor(reqWith({ authorization: "Bearer good" }), lookup, hanging), null);
    assert.ok(Date.now() - started < 4000);
  } finally {
    console.error = orig;
  }
});
