import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_MS } from "./constants.ts";
import { buildSlots, decay, globalOf, scoreCandidate, type PlayEvent } from "./model.ts";
import { neighbours, slotFor } from "./slots.ts";

const utc = (iso: string) => Date.parse(iso);

test("slotFor: 04:59 vs 05:00 in Asia/Kolkata (a UTC-Sunday instant is a local Monday)", () => {
  // 2026-12-07 is a Monday. 04:59 IST = 23:29Z on Sunday the 6th.
  assert.equal(slotFor(utc("2026-12-06T23:29:00Z"), "Asia/Kolkata"), "weekday-night");
  assert.equal(slotFor(utc("2026-12-06T23:30:00Z"), "Asia/Kolkata"), "weekday-morning");
  // same instants read in UTC are Sunday
  assert.equal(slotFor(utc("2026-12-06T23:29:00Z"), "UTC"), "weekend-night");
});

test("slotFor: part-of-day boundaries and weekend", () => {
  assert.equal(slotFor(utc("2026-12-07T10:59:00Z")), "weekday-morning");
  assert.equal(slotFor(utc("2026-12-07T11:00:00Z")), "weekday-afternoon");
  assert.equal(slotFor(utc("2026-12-07T16:59:00Z")), "weekday-afternoon");
  assert.equal(slotFor(utc("2026-12-07T17:00:00Z")), "weekday-evening");
  assert.equal(slotFor(utc("2026-12-07T21:59:00Z")), "weekday-evening");
  assert.equal(slotFor(utc("2026-12-07T22:00:00Z")), "weekday-night");
  // Saturday 2026-12-12
  assert.equal(slotFor(utc("2026-12-12T22:00:00Z"), "UTC"), "weekend-night");
  assert.equal(slotFor(utc("2026-12-12T09:00:00Z"), "UTC"), "weekend-morning");
  // local midnight at the start of the weekend counts as weekend-night
  assert.equal(slotFor(utc("2026-12-12T00:30:00Z"), "UTC"), "weekend-night");
});

test("slotFor: invalid or missing tz falls back to UTC and never throws", () => {
  const at = utc("2026-12-07T08:00:00Z");
  assert.equal(slotFor(at, "Nope/Zone"), "weekday-morning");
  assert.equal(slotFor(at, undefined), "weekday-morning");
  assert.equal(slotFor(at, ""), "weekday-morning");
  assert.equal(slotFor(at, "x".repeat(500)), "weekday-morning");
  assert.equal(slotFor(NaN, "Nope/Zone"), slotFor(0, "UTC"));
});

test("slotFor: DST days follow the wall clock (America/New_York)", () => {
  // Fall back 2026-11-01 (a Sunday): 05:00 EST = 10:00Z, 04:59 EST = 09:59Z.
  assert.equal(slotFor(utc("2026-11-01T09:59:00Z"), "America/New_York"), "weekend-night");
  assert.equal(slotFor(utc("2026-11-01T10:00:00Z"), "America/New_York"), "weekend-morning");
  // 22:00 EST that evening = 03:00Z next day
  assert.equal(slotFor(utc("2026-11-02T03:00:00Z"), "America/New_York"), "weekend-night");
  // Spring forward 2026-03-08 (Sunday): 05:00 EDT = 09:00Z, 04:59 EDT = 08:59Z.
  assert.equal(slotFor(utc("2026-03-08T08:59:00Z"), "America/New_York"), "weekend-night");
  assert.equal(slotFor(utc("2026-03-08T09:00:00Z"), "America/New_York"), "weekend-morning");
});

test("neighbours: adjacent parts on the same day type plus the same part on the other", () => {
  assert.deepEqual(neighbours("weekday-morning"), ["weekday-night", "weekday-afternoon", "weekend-morning"]);
  assert.deepEqual(neighbours("weekend-night"), ["weekend-evening", "weekend-morning", "weekday-night"]);
});

const NOW = utc("2026-12-07T09:00:00Z");
const ev = (over: Partial<PlayEvent> = {}): PlayEvent => ({ at: NOW, genre: "Rock", artist: "A", completion: 1, ...over });

test("buildSlots: a 60-day-old play weighs ~25% of a fresh one", () => {
  const fresh = buildSlots([ev()], "UTC", NOW)["weekday-morning"].genres.rock;
  // 60 days before Monday 09:00Z is a Friday 09:00Z: same slot.
  const old = buildSlots([ev({ at: NOW - 60 * DAY_MS })], "UTC", NOW)["weekday-morning"];
  assert.ok(Math.abs(old.genres.rock / fresh - 0.25) < 0.01);
  assert.ok(Math.abs(decay(NOW - 30 * DAY_MS, NOW) - 0.5) < 1e-9);
});

test("buildSlots: skip subtracts, like and replay add", () => {
  const w = (e: Partial<PlayEvent>) => buildSlots([ev(e)], "UTC", NOW)["weekday-morning"].genres.rock;
  const base = w({});
  assert.ok(w({ liked: true }) > base);
  assert.ok(w({ replayed: true }) > base);
  assert.ok(w({ skipped: true, completion: 0.1 }) < 0);
  assert.equal(buildSlots([ev()], "UTC", NOW)["weekday-morning"].plays, 1);
});

test("buildSlots: slots follow the listener's timezone and bad events are ignored", () => {
  const s = buildSlots([ev({ at: utc("2026-12-06T23:30:00Z") }), ev({ at: NaN })], "Asia/Kolkata", NOW);
  assert.equal(s["weekday-morning"].plays, 1);
  assert.equal(globalOf(s).plays, 1);
});

function profileOf(events: PlayEvent[], tz?: string) {
  const slots = buildSlots(events, tz, NOW);
  return { global: globalOf(slots), slots };
}

test("scoreCandidate: genre loved in the current slot outranks one loved only in another slot", () => {
  // current slot = weekday-morning (Monday 09:00Z). Other slot: weekend-night (a far, non-neighbour slot).
  const morning = Array.from({ length: 12 }, (_, i) => ev({ genre: "Rock", artist: `r${i % 3}`, at: NOW - i * 3600_000 * 24 * 7 }));
  const night = Array.from({ length: 12 }, (_, i) =>
    ev({ genre: "Chill", artist: `c${i % 3}`, at: utc("2026-12-05T23:00:00Z") - i * 3600_000 * 24 * 7 }),
  );
  const p = profileOf([...morning, ...night]);
  assert.ok(p.slots["weekday-morning"].plays >= 10);
  const rock = scoreCandidate({ genre: "Rock", artist: "new" }, p, NOW);
  const chill = scoreCandidate({ genre: "Chill", artist: "new" }, p, NOW);
  assert.ok(rock > chill, `${rock} > ${chill}`);
  // and the reverse at the other moment
  const atNight = utc("2026-12-05T23:30:00Z");
  assert.ok(scoreCandidate({ genre: "Chill", artist: "new" }, p, atNight) > scoreCandidate({ genre: "Rock", artist: "new" }, p, atNight));
});

test("scoreCandidate: a thin current slot falls back to its neighbours, a far slot does not help", () => {
  const thin = [ev({ genre: "Pop", artist: "p" })]; // 1 play in weekday-morning
  // weekday-afternoon is a neighbour of weekday-morning; weekend-night is not.
  const neighbour = Array.from({ length: 20 }, () => ev({ genre: "Jazz", artist: "j", at: utc("2026-12-07T13:00:00Z") }));
  const far = Array.from({ length: 20 }, () => ev({ genre: "Jazz", artist: "j", at: utc("2026-12-05T23:00:00Z") }));
  const withNeighbour = profileOf([...thin, ...neighbour]);
  const withFar = profileOf([...thin, ...far]);
  assert.ok(withNeighbour.slots["weekday-morning"].plays < 10);
  const cand = { genre: "Jazz", artist: "other" };
  const gain = (p: ReturnType<typeof profileOf>) => scoreCandidate(cand, p, NOW) - scoreCandidate({ genre: "Jazz", artist: "other" }, { global: p.global, slots: { ...p.slots, "weekday-morning": { plays: 99, genres: {}, artists: {} } } }, NOW);
  assert.ok(gain(withNeighbour) > gain(withFar), "neighbour data lifts the score more than far-slot data");
  assert.ok(gain(withNeighbour) > 0);
});

test("scoreCandidate: empty profile is finite and gives exploration to everything", () => {
  const p = profileOf([]);
  const s = scoreCandidate({ genre: "Rock", artist: "x" }, p, NOW, "Nope/Zone");
  assert.ok(Number.isFinite(s) && s > 0);
});
