import assert from "node:assert/strict";
import { test } from "node:test";
import { handleAlbum, handleArtist, handleStations, type BrowseDeps } from "./browse.ts";
import type { Track } from "../../lib/types.ts";

const station = (id: string, over: Partial<Track> = {}): Track => ({
  id: `radio:${id}`,
  title: `Station ${id}`,
  artist: "Live radio",
  artwork: null,
  artworkLg: null,
  duration: 0,
  streamUrl: `https://radio.example/${id}`,
  kind: "radio",
  ...over,
});

function deps(over: Partial<BrowseDeps> = {}): BrowseDeps {
  return { stations: async () => [], artist: async () => null, album: async () => null, ...over };
}

const req = (path: string) => new Request(`http://x${path}`);
const silently = async <T>(f: () => Promise<T>) => {
  const orig = console.error;
  console.error = () => {};
  try {
    return await f();
  } finally {
    console.error = orig;
  }
};

test("stations without q asks for the popular list with the default limit", async () => {
  let seen: [string | null, number] | null = null;
  const res = await handleStations(req("/api/v1/stations"), deps({ stations: async (q, l) => ((seen = [q, l]), [station("a")]) }));
  assert.equal(res.status, 200);
  assert.deepEqual(seen, [null, 30]);
  assert.equal((await res.json()).tracks.length, 1);
});

test("stations passes a trimmed query and drops non-radio or streamless items", async () => {
  let q: string | null = "unset";
  const res = await handleStations(
    req("/api/v1/stations?q=%20jazz%20&limit=5"),
    deps({ stations: async (query) => ((q = query), [station("a"), station("b", { streamUrl: "" }), station("c", { kind: "track" })]) }),
  );
  assert.equal(q, "jazz");
  assert.deepEqual((await res.json()).tracks.map((t: Track) => t.id), ["radio:a"]);
});

test("stations rejects a bad limit and degrades on provider failure", async () => {
  assert.equal((await handleStations(req("/api/v1/stations?limit=0"), deps())).status, 400);
  const res = await silently(() => handleStations(req("/api/v1/stations"), deps({ stations: async () => { throw new Error("down"); } })));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { tracks: [], degraded: true });
});

test("artist: 404 unknown, 502 provider down, 200 with the page", async () => {
  assert.equal((await handleArtist(req("/"), "nope", deps())).status, 404);
  assert.equal((await silently(() => handleArtist(req("/"), "x", deps({ artist: async () => { throw new Error("down"); } })))).status, 502);
  assert.equal((await handleArtist(req("/"), "", deps())).status, 400);
  const page = { artist: { id: "a1", name: "A", artwork: null, artworkLg: null }, tracks: [], albums: [] };
  const res = await handleArtist(req("/"), "a1", deps({ artist: async () => page }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), page);
});

test("album: 404 unknown, 200 wraps the playlist", async () => {
  assert.equal((await handleAlbum(req("/"), "nope", deps())).status, 404);
  assert.equal((await handleAlbum(req("/"), "x".repeat(201), deps())).status, 400);
  const playlist = { id: "p", name: "P", artwork: null, artworkLg: null, trackCount: 0, isAlbum: true, tracks: [] };
  const res = await handleAlbum(req("/"), "p", deps({ album: async () => playlist }));
  assert.deepEqual(await res.json(), { playlist });
});
