import assert from "node:assert/strict";
import { test } from "node:test";
import {
  handleExplore,
  handleHome,
  handleLyrics,
  handleRadio,
  handleSearch,
  handleStream,
  handleSuggest,
  handleTrack,
  type CatalogDeps,
} from "./catalog.ts";
import { createRouteLimiter, guardedRoute } from "./rate-limit.ts";
import type { Track } from "../../lib/types.ts";

function mk(id: string, over: Partial<Track> = {}): Track {
  return {
    id,
    title: `Title ${id}`,
    artist: "Artist",
    artwork: null,
    artworkLg: null,
    duration: 200,
    streamUrl: `https://example.com/${id}.mp3`,
    kind: "track",
    ...over,
  };
}

function deps(over: Partial<CatalogDeps> = {}): CatalogDeps {
  return {
    search: async () => [],
    suggest: async () => ({ queries: [], topMatches: [] }),
    track: async () => null,
    trending: async () => [],
    legacyEnabled: () => false,
    legacyTrending: async () => [],
    resolveFull: async () => null,
    radio: async () => [],
    lyrics: async () => null,
    ...over,
  };
}

const req = (path: string, init?: RequestInit) => new Request(`http://x${path}`, init);
const silently = async <T>(f: () => Promise<T>) => {
  const orig = console.error;
  console.error = () => {};
  try {
    return await f();
  } finally {
    console.error = orig;
  }
};

test("search with empty q is 400", async () => {
  assert.equal((await handleSearch(req("/api/v1/search?q="), deps())).status, 400);
  assert.equal((await handleSearch(req("/api/v1/search"), deps())).status, 400);
  assert.equal((await handleSearch(req("/api/v1/search?q=a&limit=999"), deps())).status, 400);
});

test("search returns tracks and passes q/limit", async () => {
  let seen: unknown[] = [];
  const res = await handleSearch(
    req("/api/v1/search?q=daft%20punk&limit=5"),
    deps({
      search: async (q, l) => {
        seen = [q, l];
        return [mk("a")];
      },
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ["daft punk", 5]);
  assert.deepEqual(await res.json(), { tracks: [mk("a")] });
});

test("search degrades to empty list + degraded flag when providers throw", async () => {
  const res = await silently(() =>
    handleSearch(
      req("/api/v1/search?q=x"),
      deps({
        search: async () => {
          throw new Error("down");
        },
      }),
    ),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { tracks: [], degraded: true });
});

test("stream returns full streams before previews", async () => {
  const t = mk("itunes_1", { streamUrl: "https://audio-ssl.itunes.apple.com/p.m4a", preview: true });
  const res = await handleStream(
    req("/api/v1/stream/itunes_1"),
    "itunes_1",
    deps({
      legacyEnabled: () => true,
      track: async () => t,
      resolveFull: async () => ({ streamUrl: "https://aac.saavncdn.com/full_320.mp4", duration: 200 }),
    }),
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { candidates: { url: string; preview: boolean }[] };
  assert.equal(body.candidates.length, 2);
  assert.deepEqual(body.candidates[0], { url: "https://aac.saavncdn.com/full_320.mp4", preview: false });
  assert.equal(body.candidates[1].preview, true);
  assert.equal(
    body.candidates[1].url,
    `/api/stream?url=${encodeURIComponent("https://audio-ssl.itunes.apple.com/p.m4a")}`,
  );
});

test("stream orders a preview last even when it is the track's own url", async () => {
  const t = mk("x", { streamUrl: "https://prev.example.com/p.mp3", preview: true });
  const res = await handleStream(
    req("/"),
    "x",
    deps({ legacyEnabled: () => true, track: async () => t, resolveFull: async () => ({ streamUrl: "https://full.example.com/f.mp3", duration: 1 }) }),
  );
  const { candidates } = (await res.json()) as { candidates: { url: string; preview: boolean }[] };
  assert.deepEqual(candidates.map((c) => c.preview), [false, true]);
});

test("stream does not look up the legacy resolver when legacy sources are off", async () => {
  let called = false;
  const res = await handleStream(
    req("/"),
    "audius_1",
    deps({
      track: async () => mk("audius_1", { streamUrl: "https://api.audius.co/v1/tracks/1/stream" }),
      resolveFull: async () => {
        called = true;
        return null;
      },
    }),
  );
  assert.equal(called, false);
  const { candidates } = (await res.json()) as { candidates: { url: string; preview: boolean }[] };
  assert.deepEqual(candidates, [{ url: "https://api.audius.co/v1/tracks/1/stream", preview: false }]);
});

test("stream: unknown id is 404, provider failure is 502", async () => {
  assert.equal((await handleStream(req("/"), "nope", deps())).status, 404);
  const res = await silently(() =>
    handleStream(
      req("/"),
      "x",
      deps({
        track: async () => {
          throw new Error("down");
        },
      }),
    ),
  );
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: "unavailable" });
});

test("stream survives a failing legacy resolver and still returns the track's own url", async () => {
  const res = await silently(() =>
    handleStream(
      req("/"),
      "x",
      deps({
        legacyEnabled: () => true,
        track: async () => mk("x"),
        resolveFull: async () => {
          throw new Error("saavn down");
        },
      }),
    ),
  );
  const { candidates } = (await res.json()) as { candidates: { url: string }[] };
  assert.equal(candidates.length, 1);
});

test("home returns shelves with unique ids and includes genres + weekly mix pointer", async () => {
  const res = await handleHome(
    req("/api/v1/home"),
    deps({
      legacyEnabled: () => true,
      trending: async () => [mk("a1"), mk("a2")],
      legacyTrending: async () => [mk("s1")],
    }),
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { shelves: { id: string; kind: string; items: unknown[] }[]; degraded?: boolean };
  const ids = body.shelves.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes("trending-independent"));
  assert.ok(ids.includes("trending-saavn"));
  assert.ok(ids.includes("weekly-mix"));
  assert.ok(ids.includes("genres"));
  assert.equal(body.degraded, undefined);
  for (const s of body.shelves) assert.ok(["tracks", "playlists", "artists", "stations"].includes(s.kind));
});

test("home with failing providers returns no invented tracks and degraded: true", async () => {
  const res = await silently(() =>
    handleHome(
      req("/api/v1/home"),
      deps({
        legacyEnabled: () => true,
        trending: async () => {
          throw new Error("down");
        },
        legacyTrending: async () => [],
      }),
    ),
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { shelves: { id: string; kind: string; items: unknown[] }[]; degraded?: boolean };
  assert.equal(body.degraded, true);
  assert.ok(!body.shelves.some((s) => s.kind === "tracks"));
});

test("home skips the legacy shelf when legacy sources are disabled", async () => {
  let called = false;
  const res = await handleHome(
    req("/"),
    deps({
      trending: async () => [mk("a")],
      legacyTrending: async () => {
        called = true;
        return [mk("s")];
      },
    }),
  );
  const body = (await res.json()) as { shelves: { id: string }[] };
  assert.equal(called, false);
  assert.ok(!body.shelves.some((s) => s.id === "trending-saavn"));
});

test("radio validates the body (400) and returns tracks", async () => {
  const bad = await handleRadio(req("/api/v1/radio", { method: "POST", body: "not json" }), deps());
  assert.equal(bad.status, 400);
  const bad2 = await handleRadio(req("/api/v1/radio", { method: "POST", body: JSON.stringify({ seed: {} }) }), deps());
  assert.equal(bad2.status, 400);

  let input: any;
  const res = await handleRadio(
    req("/api/v1/radio", {
      method: "POST",
      body: JSON.stringify({ seed: { id: "a", title: "T", artist: "A" }, exclude: [{ id: "b", title: "U", artist: "B" }] }),
    }),
    deps({
      radio: async (i) => {
        input = i;
        return [mk("r1")];
      },
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { tracks: [mk("r1")] });
  assert.equal(input.seed.id, "a");
  assert.equal(input.exclude.length, 1);
  assert.equal(input.limit, 20);
});

test("suggest and lyrics and track and explore", async () => {
  const s = await handleSuggest(req("/api/v1/suggest?q=da"), deps({ suggest: async () => ({ queries: ["daft"], topMatches: [] }) }));
  assert.deepEqual(await s.json(), { queries: ["daft"], topMatches: [] });
  assert.equal((await handleSuggest(req("/api/v1/suggest"), deps())).status, 400);
  assert.equal((await handleSuggest(req("/api/v1/suggest?q=%20%20"), deps())).status, 400);

  assert.equal((await handleLyrics(req("/api/v1/lyrics?title=a"), deps())).status, 400);
  const l = await handleLyrics(
    req("/api/v1/lyrics?title=a&artist=b&duration=100"),
    deps({ lyrics: async () => ({ plain: "la", synced: null, instrumental: false }) }),
  );
  assert.deepEqual(await l.json(), { lyrics: { plain: "la", synced: null, instrumental: false } });
  const none = await handleLyrics(req("/api/v1/lyrics?title=a&artist=b"), deps());
  assert.deepEqual(await none.json(), { lyrics: null });

  assert.equal((await handleTrack(req("/"), "zz", deps())).status, 404);
  const t = await handleTrack(req("/"), "a", deps({ track: async () => mk("a") }));
  assert.deepEqual(await t.json(), { track: mk("a") });

  const g = await handleExplore(req("/api/v1/explore"), deps());
  const gb = (await g.json()) as { genres: { slug: string }[] };
  assert.ok(gb.genres.length > 3);
  assert.equal((await handleExplore(req("/api/v1/explore?genre=nope"), deps())).status, 400);
  assert.equal((await handleExplore(req("/api/v1/explore?genre=house&limit=abc"), deps())).status, 400);
  assert.equal((await handleExplore(req("/api/v1/explore?genre=house&limit=500"), deps())).status, 400);
  let gen: unknown;
  const e = await handleExplore(
    req("/api/v1/explore?genre=house"),
    deps({
      trending: async (_l, genre) => {
        gen = genre;
        return [mk("h")];
      },
    }),
  );
  assert.equal(gen, "House");
  assert.deepEqual(await e.json(), { genre: "house", tracks: [mk("h")] });
});

test("route limiter returns 429 with Retry-After after the limit", () => {
  const check = createRouteLimiter({ limit: 2, windowMs: 60_000 });
  const r = () => new Request("http://x/", { headers: { "x-forwarded-for": "1.2.3.4" } });
  assert.equal(check(r()), null);
  assert.equal(check(r()), null);
  const blocked = check(r());
  assert.equal(blocked?.status, 429);
  assert.equal(blocked?.headers.get("retry-after"), "60");
  assert.equal(check(new Request("http://x/", { headers: { "x-forwarded-for": "9.9.9.9" } })), null);
});

test("radio: body over 16 KB is 413, absurd seed.duration is 400", async () => {
  const big = JSON.stringify({ seed: { id: "a", title: "x".repeat(20_000), artist: "A" } });
  assert.equal((await handleRadio(req("/", { method: "POST", body: big }), deps())).status, 413);
  const dur = JSON.stringify({ seed: { id: "a", title: "T", artist: "A", duration: 1e9 } });
  assert.equal((await handleRadio(req("/", { method: "POST", body: dur }), deps())).status, 400);
});

test("track: provider failure is 502; ids over 200 chars are 400 on track and stream", async () => {
  const res = await silently(() =>
    handleTrack(req("/"), "x", deps({ track: async () => { throw new Error("down"); } })),
  );
  assert.equal(res.status, 502);
  const long = "a".repeat(201);
  assert.equal((await handleTrack(req("/"), long, deps())).status, 400);
  assert.equal((await handleStream(req("/"), long, deps())).status, 400);
});

test("catalog routes accept both guests and bearer callers", async () => {
  const d = deps({ search: async () => [mk("a")] });
  const guest = await handleSearch(req("/api/v1/search?q=a"), d);
  const bearer = await handleSearch(req("/api/v1/search?q=a", { headers: { authorization: "Bearer t" } }), d);
  assert.equal(guest.status, 200);
  assert.equal(bearer.status, 200);
});

test("two different routes share one limiter budget; thrown Responses pass through", async () => {
  const check = createRouteLimiter({ limit: 2, windowMs: 60_000 });
  const r = () => new Request("http://x/", { headers: { "x-forwarded-for": "5.5.5.5" } });
  const ok = () => Promise.resolve(new Response("ok"));
  assert.equal((await guardedRoute(r(), check, ok)).status, 200); // "home"
  assert.equal((await guardedRoute(r(), check, ok)).status, 200); // "search"
  assert.equal((await guardedRoute(r(), check, ok)).status, 429); // "me" shares the budget
  const fresh = createRouteLimiter();
  const thrown = await guardedRoute(r(), fresh, async () => { throw new Response("no", { status: 401 }); });
  assert.equal(thrown.status, 401);
});
