import assert from "node:assert/strict";
import { test } from "node:test";
import { baseAlbumTitle, dedupeAlbums, mapItunesAlbum, mapItunesArtist, relevantAlbums, relevantArtists, upscaleArtwork } from "./itunes-catalog.ts";

const col = (id: number, name: string, date = "1992-07-07T07:00:00Z", extra = {}) => ({
  wrapperType: "collection", collectionType: "Album", collectionId: id, collectionName: name, artistId: 730091, artistName: "Dream Theater",
  artworkUrl100: `https://is1.mzstatic.com/image/${id}/100x100bb.jpg`, trackCount: 8, releaseDate: date, ...extra,
});

test("baseAlbumTitle strips edition noise but keeps real titles", () => {
  assert.equal(baseAlbumTitle("Awake (Deluxe Edition)"), "Awake");
  assert.equal(baseAlbumTitle("Images and Words (2013 Remaster)"), "Images and Words");
  assert.equal(baseAlbumTitle("Metropolis Pt. 2: Scenes from a Memory"), "Metropolis Pt. 2: Scenes from a Memory");
  assert.equal(baseAlbumTitle("Octavarium - Remastered"), "Octavarium");
});

test("dedupeAlbums prefers the original over remaster and deluxe, drops singles", () => {
  const out = dedupeAlbums([
    col(2, "Awake (Deluxe Edition)", "2009-01-01T00:00:00Z"),
    col(1, "Awake", "1994-10-04T07:00:00Z"),
    col(3, "Pull Me Under - Single", "1992-01-01T00:00:00Z"),
    col(4, "Octavarium"),
  ]);
  assert.deepEqual(out.map((c) => c.collectionName), ["Awake", "Octavarium"]);
});

test("dedupeAlbums keeps a lone variant", () => {
  assert.equal(dedupeAlbums([col(2, "Train of Thought (Remastered)")]).length, 1);
});

test("mapItunesAlbum uses the existing Playlist shape with year, owner and big art", () => {
  const a = mapItunesAlbum(col(282703578, "Images and Words"))!;
  assert.equal(a.id, "itunes_album_282703578");
  assert.equal(a.isAlbum, true);
  assert.equal(a.owner, "Dream Theater");
  assert.equal(a.ownerId, "itunes_artist_730091");
  assert.equal(a.year, 1992);
  assert.match(a.artworkLg!, /1000x1000bb\.jpg$/);
});

test("mapItunesArtist derives its photo from album art", () => {
  const a = mapItunesArtist({ artistId: 730091, artistName: "Dream Theater" }, "https://x/100x100bb.jpg")!;
  assert.equal(a.id, "itunes_artist_730091");
  assert.equal(a.artwork, "https://x/300x300bb.jpg");
  assert.equal(mapItunesArtist({ artistId: 1, artistName: "N" })!.artwork, null);
  assert.equal(upscaleArtwork(undefined, 100), null);
});

test("relevantArtists drops fuzzy noise", () => {
  const out = relevantArtists("dream theater", [
    { artistId: 1, artistName: "Dream Theater" },
    { artistId: 2, artistName: "Theater of Tragedy" },
    { artistId: 3, artistName: "Dream Theatre Cover Band" },
    { artistId: 4, artistName: "Zedd" },
  ]);
  assert.deepEqual(out.map((a) => a.artistId), [1]);
});

test("relevantAlbums needs most query words in title or artist", () => {
  const out = relevantAlbums("dream theater images and words", [col(1, "Images and Words"), { ...col(2, "Words"), artistName: "Other" }]);
  assert.deepEqual(out.map((c) => c.collectionId), [1]);
});
