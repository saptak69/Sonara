import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { SessionLookup } from "./auth.ts";
import { handleHistory, handleResetTaste, type HistoryEvent, type LibraryDeps, type TrackInput } from "./library.ts";
import { createLibraryStore } from "./library-store.ts";
import { createTasteStore, FRESH_MS } from "./taste-store.ts";

const lookup: SessionLookup = async (t) =>
  t === "tok-a" ? { id: "user_a", email: null, name: null, image: null } : t === "tok-b" ? { id: "user_b", email: null, name: null, image: null } : null;
const asA = { authorization: "Bearer tok-a" };

const NOW = Date.parse("2026-12-07T09:00:00Z"); // Monday morning UTC
const HOUR = 3600_000;
const DAY = 24 * HOUR;

const track = (id: string, over: Partial<TrackInput> = {}): TrackInput => ({
  id,
  title: `T ${id}`,
  artist: "Artist",
  artwork: null,
  artworkLg: null,
  duration: 200,
  streamUrl: `https://example.com/${id}.mp3`,
  kind: "track",
  ...over,
});
const play = (id: string, playedAt: number, over: Partial<HistoryEvent> = {}, t: Partial<TrackInput> = {}): HistoryEvent => ({
  track: track(id, t),
  playedAt,
  durationPlayed: 200,
  completed: true,
  skipped: false,
  earlySkip: false,
  ...over,
});

async function fresh() {
  const db = new PGlite();
  await db.waitReady;
  for (const f of ["0001_auth", "0003_library_persistence", "0004_recommendation_signals", "0005_library_sync", "0006_history_idempotency", "0007_taste_profile"]) {
    await db.exec(readFileSync(new URL(`../../../migrations/${f}.sql`, import.meta.url), "utf8"));
  }
  for (const id of ["user_a", "user_b"]) {
    await db.query(`insert into "user" ("id","name","email","emailVerified","createdAt","updatedAt") values ($1,$1,$1||'@x.test',true,now(),now())`, [id]);
  }
  const sql = Object.assign(() => Promise.reject(new Error("tagged template unused")), {
    query: async (text: string, params?: unknown[]) => (await db.query(text, params)).rows,
  });
  return { db, sql: sql as never, taste: createTasteStore(sql as never), library: createLibraryStore(sql as never) };
}

test("rebuild produces slots from seeded plays, in the listener's timezone", async () => {
  const { taste, library } = await fresh();
  // 03:30Z Monday = 09:00 IST Monday morning; 14:00Z Monday = 19:30 IST evening
  await library.recordHistory(
    "user_a",
    [
      play("r1", Date.parse("2026-12-07T03:30:00Z"), {}, { genre: "Rock", artist: "Band" }),
      play("r2", Date.parse("2026-12-07T03:35:00Z"), {}, { genre: "Rock", artist: "Band" }),
      play("c1", Date.parse("2026-12-07T14:00:00Z"), {}, { genre: "Chill", artist: "Calm" }),
    ],
    "Asia/Kolkata",
  );
  const row = await taste.ensureFresh("user_a", undefined, NOW);
  assert.equal(row.tz, "Asia/Kolkata");
  assert.equal(row.slots["weekday-morning"].plays, 2);
  assert.ok(row.slots["weekday-morning"].genres.rock > 0);
  assert.equal(row.slots["weekday-evening"].plays, 1);
  assert.deepEqual(row.summary.topGenres[0], "rock");
  assert.equal(row.summary.plays, 3);
  assert.equal(row.ai, null);
  assert.equal(await taste.getTaste("user_b"), null);
});

test("completion, likes, skips and replays shape the weights", async () => {
  const { taste, library } = await fresh();
  const at = Date.parse("2026-12-07T08:00:00Z");
  await library.recordHistory("user_a", [
    play("keep", at, {}, { genre: "Rock", artist: "Keeper" }),
    play("skip", at + 1000, { completed: false, skipped: true, earlySkip: true, durationPlayed: 3 }, { genre: "Pop", artist: "Skipper" }),
  ]);
  await library.setLiked("user_a", track("keep"), true);
  const row = await taste.rebuildTaste("user_a", NOW);
  const m = row.slots["weekday-morning"];
  assert.ok(m.genres.rock > 1, "completed + liked adds up");
  assert.ok(m.genres.pop < 0, "an early skip subtracts");
});

test("ensureFresh does not rebuild twice within an hour; a history write or tz change does", async () => {
  const { taste, library, db } = await fresh();
  await library.recordHistory("user_a", [play("a", NOW - DAY, {}, { genre: "Rock" })], "UTC");
  const first = await taste.ensureFresh("user_a", undefined, NOW);
  // plant a marker only a rebuild would erase
  await db.query(`update "user_taste_profile" set summary = '{"plays":42,"topGenres":[],"topArtists":[]}' where user_id = 'user_a'`);
  const second = await taste.ensureFresh("user_a", undefined, NOW + 10 * 60_000);
  assert.equal(second.summary.plays, 42, "cached within the hour");
  assert.equal(second.updatedAt, first.updatedAt);
  const later = await taste.ensureFresh("user_a", undefined, NOW + FRESH_MS + 1);
  assert.equal(later.summary.plays, 1, "rebuilt once stale");

  await db.query(`update "user_taste_profile" set summary = '{"plays":42,"topGenres":[],"topArtists":[]}' where user_id = 'user_a'`);
  assert.equal((await taste.ensureFresh("user_a", "UTC", NOW + FRESH_MS + 5)).summary.plays, 42, "same tz: cached");
  assert.equal((await taste.ensureFresh("user_a", "Asia/Kolkata", NOW + FRESH_MS + 6)).summary.plays, 1, "tz change rebuilds");
  assert.equal((await taste.ensureFresh("user_a", "Nope/Zone", NOW + FRESH_MS + 7)).tz, "Asia/Kolkata", "invalid tz ignored");

  await db.query(`update "user_taste_profile" set summary = '{"plays":42,"topGenres":[],"topArtists":[]}' where user_id = 'user_a'`);
  await library.recordHistory("user_a", [play("b", NOW - HOUR)]);
  assert.equal((await taste.ensureFresh("user_a", undefined, NOW + FRESH_MS + 8)).summary.plays, 2, "history write marks stale");
});

test("a user with no history gets an empty (not failing) profile", async () => {
  const { taste } = await fresh();
  const row = await taste.ensureFresh("user_b", "Nope/Zone", NOW);
  assert.equal(row.summary.plays, 0);
  assert.equal(row.tz, null);
});

test("resetTaste clears the profile and the model then behaves like a new user", async () => {
  const { taste, library, db } = await fresh();
  await library.recordHistory("user_a", [play("a", NOW - DAY, {}, { genre: "Rock", artist: "Band" })]);
  await library.recordHistory("user_b", [play("b", NOW - DAY, {}, { genre: "Rock", artist: "Band" })]);
  assert.equal((await taste.ensureFresh("user_a", undefined, NOW)).summary.plays, 1);
  await db.query(`update "user_taste_profile" set ai = '{"profile":"x","shelves":{},"seeds":[]}'::jsonb where user_id = 'user_a'`);
  assert.equal((await library.recentSeeds("user_a")).length, 1);

  await taste.resetTaste("user_a", NOW);
  const after = await taste.getTaste("user_a");
  assert.equal(after?.ai, null);
  assert.equal(after?.summary.plays, 0);
  assert.equal(after?.resetAt, NOW);
  // old plays are ignored even when rebuilt
  assert.equal((await taste.rebuildTaste("user_a", NOW + 1)).summary.plays, 0);
  assert.deepEqual(await library.recentSeeds("user_a"), [], "weekly-mix seeds match a new user");
  // plays after the reset count again
  await library.recordHistory("user_a", [play("c", NOW + HOUR, {}, { genre: "Jazz" })]);
  const row = await taste.ensureFresh("user_a", undefined, NOW + 2 * HOUR);
  assert.equal(row.summary.plays, 1);
  assert.deepEqual(row.summary.topGenres, ["jazz"]);
  // other users are untouched
  assert.equal((await taste.ensureFresh("user_b", undefined, NOW)).summary.plays, 1);
  assert.equal((await library.recentSeeds("user_b")).length, 1);
});

test("history endpoint accepts tz (max 64) and passes it to the store", async () => {
  let seen: unknown[] = [];
  const deps = { recordHistory: async (...a: unknown[]) => ((seen = a), 1) } as unknown as LibraryDeps;
  const post = (data: unknown) =>
    new Request("http://x/api/v1/history", { method: "POST", headers: { ...asA, "content-type": "application/json" }, body: JSON.stringify(data) });
  const ev = play("a", 1_760_000_000_000);
  assert.equal((await handleHistory(post({ events: [ev], tz: "Asia/Kolkata" }), deps, lookup)).status, 200);
  assert.equal(seen[2], "Asia/Kolkata");
  assert.equal((await handleHistory(post({ events: [ev] }), deps, lookup)).status, 200);
  assert.equal(seen[2], undefined);
  assert.equal((await handleHistory(post({ events: [ev], tz: "x".repeat(65) }), deps, lookup)).status, 400);
});

test("reset endpoint is auth-gated (401) and scoped to the caller", async () => {
  const calls: string[] = [];
  const deps = { resetTaste: async (u: string) => void calls.push(u) } as unknown as LibraryDeps;
  const del = (headers: Record<string, string> = {}) => new Request("http://x/api/v1/me/taste?userId=user_b", { method: "DELETE", headers });
  const noAuth = await handleResetTaste(del(), deps, lookup).catch((r) => r as Response);
  assert.equal(noAuth.status, 401);
  const badAuth = await handleResetTaste(del({ authorization: "Bearer nope" }), deps, lookup).catch((r) => r as Response);
  assert.equal(badAuth.status, 401);
  assert.deepEqual(calls, []);
  const ok = await handleResetTaste(del(asA), deps, lookup);
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, ["user_a"], "uses the token's user, not anything from the request");
});

test("a failing taste table never fails a history upload", async () => {
  const { library, db } = await fresh();
  await db.exec(`drop table "user_taste_profile"`);
  const orig = console.error;
  console.error = () => {};
  try {
    assert.equal(await library.recordHistory("user_a", [play("a", NOW)]), 1);
  } finally {
    console.error = orig;
  }
});
