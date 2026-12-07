import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { LibrarySnapshotSchema } from "./contracts.ts";
import {
  handleAddPlaylistTrack,
  handleCreatePlaylist,
  handleDeletePlaylist,
  handleGetPlaylist,
  handleGetSettings,
  handleHistory,
  handleLibrary,
  handleLike,
  handleListPlaylists,
  handlePutSettings,
  handleRemovePlaylistTrack,
  handleResetTaste,
  handleUpdatePlaylist,
  handleVersion,
  handleWeeklyMix,
  type HistoryEvent,
  type LibraryDeps,
  type TrackInput,
} from "./library.ts";
import { createLibraryStore } from "./library-store.ts";
import { createRouteLimiter, guardedRoute } from "./rate-limit.ts";
import type { SessionLookup } from "./auth.ts";

const lookup: SessionLookup = async (t) =>
  t === "tok-a" ? { id: "user_a", email: null, name: null, image: null } : t === "tok-b" ? { id: "user_b", email: null, name: null, image: null } : null;
const asA = { authorization: "Bearer tok-a" };
const asB = { authorization: "Bearer tok-b" };
const req = (path: string, init: RequestInit = {}) => new Request(`http://x${path}`, init);
const body = (method: string, data: unknown, headers: Record<string, string> = asA) =>
  ({ method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data) }) as RequestInit;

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
const event = (id: string, playedAt: number): HistoryEvent => ({
  track: track(id),
  playedAt,
  durationPlayed: 100,
  completed: true,
  skipped: false,
  earlySkip: false,
});

function stubDeps(over: Partial<LibraryDeps> = {}): LibraryDeps & { calls: string[] } {
  const calls: string[] = [];
  const rec = <T>(name: string, v: T) => async (...a: unknown[]) => (calls.push(`${name}:${a[0]}`), v);
  return {
    calls,
    snapshot: rec("snapshot", { playlists: [], likedTracks: [], recentlyPlayed: [], settings: null }),
    setLiked: rec("setLiked", undefined),
    createPlaylist: rec("createPlaylist", "created" as const),
    listPlaylists: rec("listPlaylists", []),
    getPlaylist: rec("getPlaylist", null),
    updatePlaylist: rec("updatePlaylist", false),
    deletePlaylist: rec("deletePlaylist", false),
    addTrack: rec("addTrack", false),
    removeTrack: rec("removeTrack", false),
    recordHistory: rec("recordHistory", 0),
    resetTaste: rec("resetTaste", undefined),
    getSettings: rec("getSettings", null),
    saveSettings: async (_u, s) => s,
    recentSeeds: rec("recentSeeds", []),
    weeklyMix: async () => [],
    ...over,
  } as LibraryDeps & { calls: string[] };
}

// ── Auth: every route is 401 without a valid token ────────────────────────────

test("every authenticated route answers 401 without a token and never reaches deps", async () => {
  const d = stubDeps();
  const none = (m = "GET") => req("/x", { method: m });
  const badTok = { headers: { authorization: "Bearer nope" } };
  const responses = await Promise.all([
    handleLibrary(none(), d, lookup).catch((r) => r),
    handleLike(req("/x", body("PUT", { track: track("a"), liked: true }, {})), d, lookup).catch((r) => r),
    handleCreatePlaylist(req("/x", body("POST", { name: "n" }, {})), d, lookup).catch((r) => r),
    handleListPlaylists(none(), d, lookup).catch((r) => r),
    handleGetPlaylist(none(), "pl_abcdef", d, lookup).catch((r) => r),
    handleUpdatePlaylist(req("/x", body("PATCH", { name: "n" }, {})), "pl_abcdef", d, lookup).catch((r) => r),
    handleDeletePlaylist(none("DELETE"), "pl_abcdef", d, lookup).catch((r) => r),
    handleAddPlaylistTrack(req("/x", body("POST", { track: track("a") }, {})), "pl_abcdef", d, lookup).catch((r) => r),
    handleRemovePlaylistTrack(req("/x?trackId=a", { method: "DELETE" }), "pl_abcdef", d, lookup).catch((r) => r),
    handleHistory(req("/x", body("POST", { events: [event("a", 1)] }, {})), d, lookup).catch((r) => r),
    handleGetSettings(none(), d, lookup).catch((r) => r),
    handlePutSettings(req("/x", body("PUT", { autoplay: true }, {})), d, lookup).catch((r) => r),
    handleWeeklyMix(none(), d, lookup).catch((r) => r),
    handleResetTaste(none("DELETE"), d, lookup).catch((r) => r),
    handleLibrary(req("/x", badTok), d, lookup).catch((r) => r),
  ]);
  for (const r of responses) assert.equal((r as Response).status, 401);
  assert.deepEqual(d.calls, []);
});

test("guardedRoute turns the thrown 401 into the response", async () => {
  const res = await guardedRoute(req("/x"), createRouteLimiter(), () => handleLibrary(req("/x"), stubDeps(), lookup));
  assert.equal(res.status, 401);
});

test("version is public and static", async () => {
  const res = handleVersion(req("/api/v1/version"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { minSupported: 1, latest: 1, updateUrl: "https://sonara-murex.vercel.app" });
});

// ── Handler validation / wiring ───────────────────────────────────────────────

test("handlers pass the authenticated user id, not anything from the request", async () => {
  const d = stubDeps();
  await handleLibrary(req("/x?userId=user_b", { headers: asA }), d, lookup);
  assert.deepEqual(d.calls, ["snapshot:user_a"]);
});

test("history validates batch size, shape and bounds", async () => {
  const d = stubDeps();
  const post = (data: unknown) => handleHistory(req("/x", body("POST", data)), d, lookup);
  assert.equal((await post({ events: [] })).status, 400);
  assert.equal((await post({ events: Array.from({ length: 101 }, (_, i) => event("a", i + 1)) })).status, 400);
  assert.equal((await post({ events: [{ ...event("a", 1), durationPlayed: -1 }] })).status, 400);
  assert.equal((await post({ events: [{ ...event("a", 1), track: { id: "a" } }] })).status, 400);
  assert.equal((await post({ events: [{ ...event("a", 1), track: track("x".repeat(201)) }] })).status, 400);
  assert.equal((await post({ nope: 1 })).status, 400);
  const ok = await handleHistory(
    req("/x", body("POST", { events: Array.from({ length: 100 }, (_, i) => event("a", i + 1)) })),
    stubDeps({ recordHistory: async () => 60 }),
    lookup,
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { received: 100, stored: 60 });
  const notJson = await handleHistory(req("/x", { method: "POST", headers: asA, body: "{" }), d, lookup);
  assert.equal(notJson.status, 400);
});

test("playlist mutations validate names and ids", async () => {
  const d = stubDeps();
  const create = (data: unknown) => handleCreatePlaylist(req("/x", body("POST", data)), d, lookup);
  assert.equal((await create({ name: "" })).status, 400);
  assert.equal((await create({ name: "x".repeat(121) })).status, 400);
  assert.equal((await create({ name: "ok", id: "has space" })).status, 400);
  assert.equal((await create({ name: "ok", id: "i".repeat(81) })).status, 400);
  const made = await create({ name: "ok" });
  assert.equal(made.status, 201);
  assert.match(((await made.json()) as { id: string }).id, /^pl_/);
  assert.equal((await handleCreatePlaylist(req("/x", body("POST", { name: "ok" })), stubDeps({ createPlaylist: async () => "conflict" }), lookup)).status, 409);
  assert.equal((await handleUpdatePlaylist(req("/x", body("PATCH", {})), "pl_abcdef", d, lookup)).status, 400);
  assert.equal((await handleAddPlaylistTrack(req("/x", body("POST", { track: { id: "a" } })), "pl_abcdef", d, lookup)).status, 400);
  assert.equal((await handleGetPlaylist(req("/x", { headers: asA }), "bad id!", d, lookup)).status, 404);
  assert.equal((await handleRemovePlaylistTrack(req("/x", { method: "DELETE", headers: asA }), "pl_abcdef", d, lookup)).status, 400);
});

test("missing or foreign playlist (deps say false/null) is 404, never 403", async () => {
  const d = stubDeps();
  assert.equal((await handleGetPlaylist(req("/x", { headers: asA }), "pl_abcdef", d, lookup)).status, 404);
  assert.equal((await handleUpdatePlaylist(req("/x", body("PATCH", { name: "n" })), "pl_abcdef", d, lookup)).status, 404);
  assert.equal((await handleDeletePlaylist(req("/x", { method: "DELETE", headers: asA }), "pl_abcdef", d, lookup)).status, 404);
  assert.equal((await handleAddPlaylistTrack(req("/x", body("POST", { track: track("a") })), "pl_abcdef", d, lookup)).status, 404);
  assert.equal((await handleRemovePlaylistTrack(req("/x?trackId=a", { method: "DELETE", headers: asA }), "pl_abcdef", d, lookup)).status, 404);
});

test("settings reject out-of-range values", async () => {
  const d = stubDeps();
  const put = (data: unknown) => handlePutSettings(req("/x", body("PUT", data)), d, lookup);
  assert.equal((await put({ playbackRate: 9 })).status, 400);
  assert.equal((await put({ equalizerBands: [1, 2] })).status, 400);
  assert.equal((await put({ autoplay: false, bassBoost: 3 })).status, 200);
});

test("weekly mix: empty history gives an empty mix; provider failure degrades", async () => {
  const empty = await handleWeeklyMix(req("/x", { headers: asA }), stubDeps(), lookup);
  assert.deepEqual(await empty.json(), { tracks: [] });
  const orig = console.error;
  console.error = () => {};
  try {
    const failing = stubDeps({ recentSeeds: async () => [{ id: "a", title: "t", artist: "x" }], weeklyMix: async () => { throw new Error("down"); } });
    const res = await handleWeeklyMix(req("/x", { headers: asA }), failing, lookup);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { tracks: [], degraded: true });
  } finally {
    console.error = orig;
  }
});

// ── Real SQL on PGLite: migrations, scoping, ownership, idempotency ───────────

async function freshStore() {
  const db = new PGlite();
  await db.waitReady;
  for (const f of ["0001_auth", "0003_library_persistence", "0004_recommendation_signals", "0005_library_sync", "0006_history_idempotency", "0007_taste_profile"]) {
    await db.exec(readFileSync(new URL(`../../../migrations/${f}.sql`, import.meta.url), "utf8"));
  }
  for (const id of ["user_a", "user_b"]) {
    await db.query(
      `insert into "user" ("id","name","email","emailVerified","createdAt","updatedAt") values ($1,$1,$1||'@x.test',true,now(),now())`,
      [id],
    );
  }
  const sql = Object.assign(() => Promise.reject(new Error("tagged template unused")), {
    query: async (text: string, params?: unknown[]) => (await db.query(text, params)).rows,
  });
  return { db, store: createLibraryStore(sql as never) };
}

test("migration 0006 removes existing duplicate history rows before adding the unique index", async () => {
  const db = new PGlite();
  await db.waitReady;
  for (const f of ["0001_auth", "0003_library_persistence", "0004_recommendation_signals", "0005_library_sync"]) {
    await db.exec(readFileSync(new URL(`../../../migrations/${f}.sql`, import.meta.url), "utf8"));
  }
  await db.query(`insert into "user" ("id","name","email","emailVerified","createdAt","updatedAt") values ('u','u','u@x.test',true,now(),now())`);
  for (const id of ["h1", "h2", "h3"]) {
    await db.query(
      `insert into "user_play_history" (id,user_id,session_id,track_id,title,artist,stream_url,played_at)
       values ($1,'u','s','t','T','A','http://x','2024-01-01T00:00:00Z')`,
      [id],
    );
  }
  await db.exec(readFileSync(new URL("../../../migrations/0006_history_idempotency.sql", import.meta.url), "utf8"));
  const rows = (await db.query(`select id from "user_play_history"`)).rows;
  assert.equal(rows.length, 1);
  // re-running is a no-op
  await db.exec(readFileSync(new URL("../../../migrations/0006_history_idempotency.sql", import.meta.url), "utf8"));
});

test("history: the same event twice (and within one batch) is stored once; different playedAt is new", async () => {
  const { store } = await freshStore();
  const t0 = 1_760_000_000_123;
  assert.equal(await store.recordHistory("user_a", [event("a", t0), event("a", t0)]), 1);
  assert.equal(await store.recordHistory("user_a", [event("a", t0)]), 0);
  assert.equal(await store.recordHistory("user_a", [event("a", t0 + 1000), event("b", t0)]), 2);
  // another user's identical event is independent
  assert.equal(await store.recordHistory("user_b", [event("a", t0)]), 1);
  const snap = await store.snapshot("user_a");
  assert.deepEqual(snap.recentlyPlayed.map((t) => t.id).sort(), ["a", "b"]);
});

test("history stores telemetry flags (earlySkip implies skipped)", async () => {
  const { store, db } = await freshStore();
  await store.recordHistory("user_a", [{ ...event("a", 1_760_000_000_000), completed: false, earlySkip: true, durationPlayed: 3 }]);
  const row = (await db.query<{ skipped: boolean; early_skip: boolean; completed: boolean; duration_played: number; session_id: string }>(
    `select skipped, early_skip, completed, duration_played, session_id from "user_play_history"`,
  )).rows[0];
  assert.deepEqual(row, { skipped: true, early_skip: true, completed: false, duration_played: 3, session_id: "android" });
});

test("library snapshot is scoped to the caller and matches LibrarySnapshotSchema", async () => {
  const { store } = await freshStore();
  await store.setLiked("user_a", track("liked-a"), true);
  await store.setLiked("user_a", track("liked-a"), true); // idempotent
  await store.setLiked("user_b", track("liked-b"), true);
  await store.createPlaylist("user_a", { id: "pl_a_one", name: "A one", tracks: [track("p1"), track("p2")] });
  await store.createPlaylist("user_b", { id: "pl_b_one", name: "B one", tracks: [track("p9")] });
  await store.recordHistory("user_a", [event("h-a", 1_760_000_000_000)]);
  await store.recordHistory("user_b", [event("h-b", 1_760_000_000_000)]);
  await store.saveSettings("user_a", { autoplay: true });

  const snap = await store.snapshot("user_a");
  assert.equal(LibrarySnapshotSchema.safeParse(snap).success, true, JSON.stringify(LibrarySnapshotSchema.safeParse(snap)));
  assert.deepEqual(snap.likedTracks.map((t) => t.id), ["liked-a"]);
  assert.deepEqual(snap.playlists.map((p) => [p.id, p.tracks.map((t) => t.id)]), [["pl_a_one", ["p1", "p2"]]]);
  assert.deepEqual(snap.recentlyPlayed.map((t) => t.id), ["h-a"]);
  assert.deepEqual(snap.settings, { autoplay: true });
  const other = await store.snapshot("user_b");
  assert.deepEqual(other.likedTracks.map((t) => t.id), ["liked-b"]);
  assert.equal(other.settings, null);

  await store.setLiked("user_a", track("liked-a"), false);
  assert.deepEqual((await store.snapshot("user_a")).likedTracks, []);
  assert.equal((await store.snapshot("user_b")).likedTracks.length, 1);
});

test("playlists: only the owner can read, modify or delete; foreign and missing look identical", async () => {
  const { store } = await freshStore();
  assert.equal(await store.createPlaylist("user_a", { id: "pl_mine_1", name: "Mine", tracks: [] }), "created");
  assert.equal(await store.createPlaylist("user_a", { id: "pl_mine_1", name: "Mine", tracks: [] }), "exists");
  assert.equal(await store.createPlaylist("user_b", { id: "pl_mine_1", name: "Steal", tracks: [track("x")] }), "conflict");
  assert.equal((await store.getPlaylist("user_a", "pl_mine_1"))?.tracks.length, 0);

  assert.equal(await store.getPlaylist("user_b", "pl_mine_1"), null);
  assert.equal(await store.updatePlaylist("user_b", "pl_mine_1", { name: "hax" }), false);
  assert.equal(await store.addTrack("user_b", "pl_mine_1", track("x")), false);
  assert.equal(await store.removeTrack("user_b", "pl_mine_1", "x"), false);
  assert.equal(await store.deletePlaylist("user_b", "pl_mine_1"), false);
  assert.equal(await store.getPlaylist("user_a", "pl_missing"), null);
  assert.equal(await store.addTrack("user_a", "pl_missing", track("x")), false);

  assert.equal(await store.addTrack("user_a", "pl_mine_1", track("t1")), true);
  assert.equal(await store.addTrack("user_a", "pl_mine_1", track("t1")), true); // duplicate ignored
  assert.equal(await store.addTrack("user_a", "pl_mine_1", track("t2")), true);
  assert.deepEqual((await store.getPlaylist("user_a", "pl_mine_1"))?.tracks.map((t) => t.id), ["t1", "t2"]);
  assert.equal(await store.removeTrack("user_a", "pl_mine_1", "t1"), true);
  assert.equal(await store.updatePlaylist("user_a", "pl_mine_1", { name: "Renamed", description: "d" }), true);
  const p = await store.getPlaylist("user_a", "pl_mine_1");
  assert.deepEqual([p?.name, p?.description, p?.tracks.map((t) => t.id)], ["Renamed", "d", ["t2"]]);
  assert.equal((await store.listPlaylists("user_a"))[0]?.trackCount, 1);
  assert.deepEqual(await store.listPlaylists("user_b"), []);
  assert.equal(await store.deletePlaylist("user_a", "pl_mine_1"), true);
  assert.equal(await store.getPlaylist("user_a", "pl_mine_1"), null);
});

test("settings merge per key", async () => {
  const { store } = await freshStore();
  await store.saveSettings("user_a", { autoplay: true, bassBoost: 2 });
  assert.deepEqual(await store.saveSettings("user_a", { bassBoost: 5 }), { autoplay: true, bassBoost: 5 });
  assert.equal(await store.getSettings("user_b"), null);
});

test("recent seeds are the caller's latest distinct tracks", async () => {
  const { store } = await freshStore();
  await store.recordHistory("user_a", [event("a", 1_760_000_000_000), event("a", 1_760_000_005_000), event("b", 1_760_000_002_000)]);
  await store.recordHistory("user_b", [event("c", 1_760_000_000_000)]);
  assert.deepEqual((await store.recentSeeds("user_a")).map((s) => s.id), ["a", "b"]);
});
