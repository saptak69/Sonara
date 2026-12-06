import assert from "node:assert/strict";
import { test } from "node:test";
import { requireUser } from "./auth.ts";
import { TrackSchema, LibrarySnapshotSchema } from "./contracts.ts";
import { json } from "./respond.ts";
import type { Track } from "../../lib/types.ts";

const track: Track = {
  id: "t1",
  title: "Song",
  artist: "Artist",
  artwork: null,
  artworkLg: null,
  duration: 200,
  streamUrl: "https://example.com/a.mp4",
  kind: "track",
};

async function rejection(p: Promise<unknown>): Promise<Response> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof Response, "expected a thrown Response");
    return e;
  }
  throw new Error("expected rejection");
}

test("requireUser rejects a request without a bearer token (401)", async () => {
  const res = await rejection(requireUser(new Request("http://x/api/v1/me")));
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "unauthorized" });
});

test("requireUser rejects a non-bearer scheme", async () => {
  const req = new Request("http://x/api/v1/me", { headers: { authorization: "Basic abc" } });
  assert.equal((await rejection(requireUser(req))).status, 401);
});

test("requireUser returns the user id when the session lookup succeeds", async () => {
  const req = new Request("http://x/api/v1/me", { headers: { authorization: "Bearer tok" } });
  let seen: string | undefined;
  const id = await requireUser(req, async (t) => {
    seen = t;
    return { id: "u1", email: null, name: null, image: null };
  });
  assert.equal(id, "u1");
  assert.equal(seen, "tok");
});

test("requireUser rejects when the lookup finds no user", async () => {
  const req = new Request("http://x/", { headers: { authorization: "Bearer bad" } });
  assert.equal((await rejection(requireUser(req, async () => null))).status, 401);
});

test("TrackSchema accepts a Track and rejects one missing id", () => {
  assert.equal(TrackSchema.parse(track).id, "t1");
  const { id: _id, ...noId } = track;
  assert.throws(() => TrackSchema.parse(noId));
});

test("LibrarySnapshotSchema accepts a snapshot", () => {
  const snap = {
    playlists: [{ id: "p1", name: "P", description: null, createdAt: 1, tracks: [track] }],
    likedTracks: [track],
    recentlyPlayed: [],
    settings: null,
  };
  assert.equal(LibrarySnapshotSchema.parse(snap).likedTracks.length, 1);
});

test("json sets content-type and status", async () => {
  const res = json({ a: 1 }, { status: 201 });
  assert.equal(res.status, 201);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await res.json(), { a: 1 });
});

test("handleMe returns id, name, email, image", async () => {
  const { handleMe } = await import("./me.ts");
  const req = new Request("http://x/", { headers: { authorization: "Bearer t" } });
  const res = await handleMe(req, async () => ({ id: "u1", email: "a@b.c", name: "A", image: null }));
  assert.deepEqual(await res.json(), { id: "u1", name: "A", email: "a@b.c", image: null });
});

test("requireUser returns 503 (not 401) when the lookup throws unexpectedly", async () => {
  const req = new Request("http://x/", { headers: { authorization: "Bearer t" } });
  const orig = console.error;
  console.error = () => {};
  try {
    const res = await rejection(
      requireUser(req, async () => {
        throw new Error("db down");
      }),
    );
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "5");
    assert.deepEqual(await res.json(), { error: "unavailable" });
  } finally {
    console.error = orig;
  }
});

test("requireUser maps an explicit auth rejection to 401", async () => {
  const req = new Request("http://x/", { headers: { authorization: "Bearer t" } });
  const res = await rejection(
    requireUser(req, async () => {
      throw Object.assign(new Error("Unauthorized"), { status: 401 });
    }),
  );
  assert.equal(res.status, 401);
});

test("bare Bearer header with no token is 401", async () => {
  const req = new Request("http://x/", { headers: { authorization: "Bearer" } });
  assert.equal((await rejection(requireUser(req))).status, 401);
});

test("handleMe without a token throws 401", async () => {
  const { handleMe } = await import("./me.ts");
  const res = await rejection(handleMe(new Request("http://x/")));
  assert.equal(res.status, 401);
});
