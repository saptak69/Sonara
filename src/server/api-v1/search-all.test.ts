import assert from "node:assert/strict";
import { test } from "node:test";
import { handleSearchAll, pickTop, rankTracks, type SearchAllDeps } from "./search-all.ts";
import type { Artist, Playlist, Track } from "../../lib/types.ts";

const track = (id: string, title: string, artist: string): Track => ({
  id, title, artist, artwork: null, artworkLg: null, duration: 200, streamUrl: `https://x/${id}`, kind: "track",
});
const artist = (name: string): Artist => ({ id: `itunes_artist_${name.length}`, name, artwork: null, artworkLg: null });
const album = (name: string, owner: string): Playlist => ({
  id: `itunes_album_${name.length}`, name, owner, ownerId: "itunes_artist_13", artwork: null, artworkLg: null, trackCount: 8, isAlbum: true,
});

const DT = artist("Dream Theater");
const IAW = album("Images and Words", "Dream Theater");

function deps(over: Partial<SearchAllDeps> = {}): SearchAllDeps {
  return { tracks: async () => [], albums: async () => [], artists: async () => [], artistTracks: async () => [], ...over };
}
const call = (q: string, d: SearchAllDeps) => handleSearchAll(new Request(`http://x/api/v1/search/all?q=${encodeURIComponent(q)}`), d);

test("exact artist name wins the top result, even over a self-titled album", () => {
  const top = pickTop("dream theater", [], [album("Dream Theater", "Dream Theater")], [DT]);
  assert.equal(top?.type, "artist");
});

test("an album named in the query (with the artist) wins over the artist", () => {
  const top = pickTop("dream theater images and words", [], [IAW], [DT]);
  assert.equal(top?.type, "album");
  assert.equal(top?.item.name, "Images and Words");
});

test("a song title in the query is the top result; otherwise first track", () => {
  const pull = track("1", "Pull Me Under", "Dream Theater");
  assert.equal(pickTop("pull me under", [pull], [], [])?.type, "track");
  assert.equal(pickTop("something vague", [track("2", "Zed", "Q")], [], [])?.item.id, "2");
  assert.equal(pickTop("nothing", [], [], []), null);
});

test("artist prefix match is the top when nothing else matches exactly", () => {
  assert.equal(pickTop("dream the", [], [], [DT])?.type, "artist");
});

test("rankTracks puts the artist's own tracks first and drops duplicates", () => {
  const out = rankTracks(
    [track("a", "Junk reupload", "randomuploader99"), track("b", "Metropolis", "Dream Theater"), track("b", "Metropolis", "Dream Theater")],
    "Dream Theater",
  );
  assert.deepEqual(out.map((t) => t.id), ["b", "a"]);
});

test("search/all returns top, artist songs first, relevant albums and artists", async () => {
  const res = await call("dream theater", deps({
    tracks: async () => [track("s1", "dt full album", "uploader"), track("s2", "Octavarium", "Dream Theater")],
    albums: async () => [album("Tribute", "Others"), IAW],
    artists: async () => [DT, artist("Totally Unrelated")],
    artistTracks: async () => [track("itunes_1", "Pull Me Under", "Dream Theater")],
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.top.type, "artist");
  assert.deepEqual(body.tracks.map((t: Track) => t.id), ["itunes_1", "s2", "s1"]);
  assert.deepEqual(body.artists.map((a: Artist) => a.name), ["Dream Theater"]);
  assert.equal(body.albums[0].name, "Images and Words");
  assert.equal(body.degraded, undefined);
});

test("one failing sub-search degrades but does not fail the call", async () => {
  const res = await call("dream theater", deps({
    tracks: async () => { throw new Error("boom"); },
    artists: async () => [DT],
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.degraded, true);
  assert.equal(body.top.type, "artist");
  assert.deepEqual(body.albums, []);
});

test("artist track failure is tolerated and flagged", async () => {
  const res = await call("dream theater", deps({
    artists: async () => [DT],
    artistTracks: async () => { throw new Error("x"); },
  }));
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.degraded, true);
});

test("empty query is a 400", async () => {
  const res = await call("  ", deps());
  assert.equal(res.status, 400);
});

test("an artist named inside a longer query is kept; look-alike credits are dropped", async () => {
  const res = await call("pull me under dream theater", deps({
    albums: async () => [IAW, album("Unrelated", "Someone")],
    artists: async () => [DT, artist("Performed by James LaBrie of Dream Theater"), artist("Dream Home Theater")],
  }));
  const body = await res.json();
  assert.deepEqual(body.artists.map((a: Artist) => a.name), ["Dream Theater"]);
  assert.deepEqual(body.albums.map((a: Playlist) => a.name), ["Images and Words"]);
});
