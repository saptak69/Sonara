import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createGeminiClient, DEFAULT_GEMINI_MODEL, GeminiError, type GeminiClient } from "./gemini.ts";
import type { HistoryEvent } from "./library.ts";
import { createLibraryStore } from "./library-store.ts";
import { AiProfileSchema, buildPrompt, GLOBAL_DAILY_CAP, maybeRefreshAi, summaryFor } from "./taste-ai.ts";
import { createTasteStore } from "./taste-store.ts";

const NOW = Date.parse("2026-12-07T09:00:00Z");
const HOUR = 3600_000;
const DAY = 24 * HOUR;

const GOOD = {
  profile: "Guitar-driven mornings and mellow late nights.",
  shelves: { "weekday-morning": "Monday-morning commute", "weekend-night": "Saturday wind-down" },
  seeds: ["indie rock", "lo-fi beats"],
};

// One PGLite per file (booting it costs seconds): each test truncates the per-user tables.
let shared: Promise<PGlite> | undefined;
function database(): Promise<PGlite> {
  shared ??= (async () => {
    const db = new PGlite();
    await db.waitReady;
    for (const f of ["0001_auth", "0003_library_persistence", "0004_recommendation_signals", "0005_library_sync", "0006_history_idempotency", "0007_taste_profile"]) {
      await db.exec(readFileSync(new URL(`../../../migrations/${f}.sql`, import.meta.url), "utf8"));
    }
    for (const id of ["user_secret_123", "user_b"]) {
      await db.query(`insert into "user" ("id","name","email","emailVerified","createdAt","updatedAt") values ($1,$1,$1||'@private.test',true,now(),now())`, [id]);
    }
    return db;
  })();
  return shared;
}

async function fresh() {
  const db = await database();
  await db.exec(`truncate "user_play_history", "user_favorite", "user_taste_profile", "taste_ai_usage"`);
  const sql = Object.assign(() => Promise.reject(new Error("unused")), {
    query: async (text: string, params?: unknown[]) => (await db.query(text, params)).rows,
  }) as never;
  return { db, taste: createTasteStore(sql), library: createLibraryStore(sql) };
}

const play = (i: number, at: number, genre = "Rock"): HistoryEvent => ({
  track: {
    id: `t${i}-${at}`,
    title: `Secret Title ${i}`,
    artist: `Band ${i % 3}`,
    artwork: null,
    artworkLg: null,
    duration: 200,
    streamUrl: `https://example.com/${i}.mp3`,
    kind: "track",
    genre,
  },
  playedAt: at,
  durationPlayed: 200,
  completed: true,
  skipped: false,
  earlySkip: false,
});
const seedPlays = (library: Awaited<ReturnType<typeof fresh>>["library"], n: number, start = NOW - 10 * DAY, user = "user_secret_123") =>
  library.recordHistory(user, Array.from({ length: n }, (_, i) => play(i, start + i * HOUR)));

function fake(result: () => Promise<unknown>) {
  const calls: string[] = [];
  const client: GeminiClient = { generateJson: async (prompt) => (calls.push(prompt), result()) };
  return { client, calls };
}

test("valid output is stored, with only the documented fields", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  const { client, calls } = fake(async () => JSON.stringify(GOOD));
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "updated");
  assert.equal(calls.length, 1);
  const row = await taste.getTaste("user_secret_123");
  assert.deepEqual(row?.ai, { profile: GOOD.profile, shelves: GOOD.shelves, seeds: GOOD.seeds });
  assert.equal(row?.aiUpdatedAt, NOW);
  // an object result (already parsed) is accepted too
  const other = await fresh();
  await seedPlays(other.library, 25);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, fake(async () => GOOD).client, other.taste), "updated");
});

test("rebuilding the profile keeps the stored AI text", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  await maybeRefreshAi("user_secret_123", NOW, fake(async () => GOOD).client, taste);
  const rebuilt = await taste.rebuildTaste("user_secret_123", NOW + 2 * HOUR);
  assert.equal(rebuilt.ai?.profile, GOOD.profile);
});

const BAD_OUTPUTS: [string, unknown][] = [
  ["malformed JSON", '{"profile": "x", "shelves": {'],
  ["JSON wrapped in prose", `Sure! Here you go: ${JSON.stringify(GOOD)} Enjoy.`],
  ["markdown fence", "```json\n" + JSON.stringify(GOOD) + "\n```"],
  ["extra top-level key (trackIds)", JSON.stringify({ ...GOOD, trackIds: ["audius_abc", "saavn_1"] })],
  ["extra key camel/snake", JSON.stringify({ ...GOOD, track_ids: ["a"] })],
  ["unknown slot in shelves", JSON.stringify({ ...GOOD, shelves: { "weekday-brunch": "x" } })],
  ["over-long profile", JSON.stringify({ ...GOOD, profile: "x".repeat(201) })],
  ["over-long shelf title", JSON.stringify({ ...GOOD, shelves: { "weekday-morning": "y".repeat(61) } })],
  ["over-long seed", JSON.stringify({ ...GOOD, seeds: ["z".repeat(41)] })],
  ["too many seeds", JSON.stringify({ ...GOOD, seeds: Array.from({ length: 9 }, (_, i) => `s${i}`) })],
  ["seeds not strings", JSON.stringify({ ...GOOD, seeds: [{ id: "audius_1" }] })],
  ["empty profile", JSON.stringify({ ...GOOD, profile: "  " })],
  ["not an object", "[1,2,3]"],
  ["null", null],
];

for (const [name, output] of BAD_OUTPUTS) {
  test(`rejected output (${name}): job fails and the stored profile is unchanged`, async () => {
    const { taste, library } = await fresh();
    await seedPlays(library, 25);
    // an earlier good profile exists from a day+ ago
    assert.equal(await maybeRefreshAi("user_secret_123", NOW - 3 * DAY, fake(async () => GOOD).client, taste), "updated");
    await seedPlays(library, 25, NOW - 2 * DAY);
    const before = await taste.getTaste("user_secret_123");
    assert.equal(await maybeRefreshAi("user_secret_123", NOW, fake(async () => output).client, taste), "failed");
    const after = await taste.getTaste("user_secret_123");
    assert.deepEqual(after?.ai, before?.ai);
    assert.equal(after?.aiUpdatedAt, before?.aiUpdatedAt);
  });
}

test("AiProfileSchema accepts a minimal valid object and rejects unknown keys", () => {
  assert.equal(AiProfileSchema.safeParse({ profile: "p", shelves: {}, seeds: [] }).success, true);
  assert.equal(AiProfileSchema.safeParse({ profile: "p", shelves: {}, seeds: [], ids: [] }).success, false);
});

test("no key: the client is null and the job is skipped without touching the database", async () => {
  assert.equal(createGeminiClient({}), null);
  assert.equal(createGeminiClient({ GEMINI_API_KEY: "   " }), null);
  const touched: string[] = [];
  const store = new Proxy({}, { get: (_t, k) => () => (touched.push(String(k)), Promise.resolve(null)) }) as never;
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, null, store), "skipped");
  assert.deepEqual(touched, []);
});

test("429, 5xx or a throw: failed, nothing stored, and no retry within 24 h", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  const { client, calls } = fake(async () => {
    throw new GeminiError("gemini http 429", 429);
  });
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "failed");
  assert.equal((await taste.getTaste("user_secret_123"))?.ai, null);
  for (const dt of [1, HOUR, 12 * HOUR, 23 * HOUR]) {
    assert.equal(await maybeRefreshAi("user_secret_123", NOW + dt, client, taste), "skipped");
  }
  assert.equal(calls.length, 1, "exactly one call: no retry storm");
  // a day later it may try again (and a 503 is handled the same way)
  const again = fake(async () => {
    throw new GeminiError("gemini http 503", 503);
  });
  assert.equal(await maybeRefreshAi("user_secret_123", NOW + DAY + 1, again.client, taste), "failed");
  assert.equal(again.calls.length, 1);
});

test("a hanging model call is aborted by the timeout and counts as failed", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  const client: GeminiClient = { generateJson: (_p, signal) => new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))) };
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste, 25), "failed");
});

test("second call within 24 h is skipped; 24 h later it needs 20 *new* plays", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  const { client, calls } = fake(async () => GOOD);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "updated");
  assert.equal(await maybeRefreshAi("user_secret_123", NOW + HOUR, client, taste), "skipped");
  // a day later but nothing new was played
  assert.equal(await maybeRefreshAi("user_secret_123", NOW + DAY + HOUR, client, taste), "skipped");
  // 19 new plays: still not enough; the 20th unlocks it
  await seedPlays(library, 19, NOW + 2 * HOUR);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW + DAY + HOUR, client, taste), "skipped");
  await seedPlays(library, 1, NOW + 30 * HOUR);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW + 2 * DAY, client, taste), "updated");
  assert.equal(calls.length, 2);
});

test("fewer than 20 plays: skipped, and the attempt is not used up", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 19);
  const { client, calls } = fake(async () => GOOD);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "skipped");
  assert.equal(calls.length, 0);
  await seedPlays(library, 1, NOW - HOUR);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "updated");
});

test("global cap of 200 calls a day across all listeners", async () => {
  const { taste, library, db } = await fresh();
  assert.equal(GLOBAL_DAILY_CAP, 200);
  await seedPlays(library, 25);
  await db.query(`insert into "taste_ai_usage" (day, calls) values ('2026-12-07', 200)`);
  const { client, calls } = fake(async () => GOOD);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "skipped");
  assert.equal(calls.length, 0);
  // the budget is per UTC day
  assert.equal(await maybeRefreshAi("user_secret_123", NOW + DAY + 1, client, taste), "updated");
  // takeGlobalBudget is atomic and stops exactly at the cap
  assert.deepEqual([await taste.takeGlobalBudget(NOW, 2), await taste.takeGlobalBudget(NOW, 2), await taste.takeGlobalBudget(NOW, 2)], [false, false, false]);
  assert.deepEqual([await taste.takeGlobalBudget(NOW + 5 * DAY, 2), await taste.takeGlobalBudget(NOW + 5 * DAY, 2), await taste.takeGlobalBudget(NOW + 5 * DAY, 2)], [true, true, false]);
});

test("only the claimed attempt wins when two writes race", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  const { client, calls } = fake(async () => GOOD);
  const results = await Promise.all(Array.from({ length: 4 }, () => maybeRefreshAi("user_secret_123", NOW, client, taste)));
  assert.equal(results.filter((r) => r === "updated").length, 1);
  assert.equal(calls.length, 1);
});

test("the prompt carries no user id, email, titles, tz or track ids", async () => {
  const { taste, library } = await fresh();
  await library.recordHistory("user_secret_123", Array.from({ length: 25 }, (_, i) => play(i, NOW - 10 * DAY + i * HOUR)), "Asia/Kolkata");
  const { client, calls } = fake(async () => GOOD);
  await maybeRefreshAi("user_secret_123", NOW, client, taste);
  const prompt = calls[0];
  for (const secret of ["user_secret_123", "user_secret_123@private.test", "private.test", "Secret Title", "Asia/Kolkata", "example.com", "t0-"]) {
    assert.ok(!prompt.includes(secret), `prompt leaked ${secret}`);
  }
  assert.match(prompt, /rock/i);
  assert.match(prompt, /band/i);
  // only slots with data appear
  const row = await taste.getTaste("user_secret_123");
  assert.deepEqual(Object.keys(JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1))).sort(), Object.keys(summaryFor(row!)).sort());
  assert.ok(buildPrompt({}).includes("{}"));
});

test("reset forgets the AI text and needs 20 fresh plays again", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  await maybeRefreshAi("user_secret_123", NOW - 3 * DAY, fake(async () => GOOD).client, taste);
  await taste.resetTaste("user_secret_123", NOW - 2 * DAY);
  assert.equal((await taste.getTaste("user_secret_123"))?.ai, null);
  const { client, calls } = fake(async () => GOOD);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "skipped");
  assert.equal(calls.length, 0);
});

test("another listener is never affected by this one's attempt", async () => {
  const { taste, library } = await fresh();
  await seedPlays(library, 25);
  await seedPlays(library, 25, NOW - 9 * DAY, "user_b");
  const { client } = fake(async () => GOOD);
  assert.equal(await maybeRefreshAi("user_secret_123", NOW, client, taste), "updated");
  assert.equal(await maybeRefreshAi("user_b", NOW, client, taste), "updated");
  assert.equal(await maybeRefreshAi("nobody", NOW, client, taste), "skipped");
});

// ── gemini.ts (fake fetch; no network, no real key) ───────────────────────────

const FAKE_KEY = "test-key-not-real-0000";

test("gemini client: key only in the x-goog-api-key header, JSON mime type, configurable model", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const client = createGeminiClient({ GEMINI_API_KEY: FAKE_KEY, GEMINI_MODEL: "gemini-test-1" }, fetchImpl)!;
  assert.equal(await client.generateJson("hello", new AbortController().signal), '{"ok":true}');
  assert.equal(seen[0].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-test-1:generateContent");
  assert.ok(!seen[0].url.includes(FAKE_KEY));
  assert.equal((seen[0].init.headers as Record<string, string>)["x-goog-api-key"], FAKE_KEY);
  const body = JSON.parse(String(seen[0].init.body));
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.equal(body.contents[0].parts[0].text, "hello");
  assert.ok(!String(seen[0].init.body).includes(FAKE_KEY));
});

test("gemini client: default model, and a malformed model name falls back to it (no path injection)", async () => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string) => (urls.push(url), new Response("{}", { status: 200 }))) as unknown as typeof fetch;
  for (const env of [{ GEMINI_API_KEY: FAKE_KEY }, { GEMINI_API_KEY: FAKE_KEY, GEMINI_MODEL: "../../evil?x=" }]) {
    await createGeminiClient(env, fetchImpl)!.generateJson("p", new AbortController().signal).catch(() => {});
  }
  for (const u of urls) assert.ok(u.endsWith(`/models/${DEFAULT_GEMINI_MODEL}:generateContent`), u);
});

test("gemini client: HTTP errors carry the status but never the key or body", async () => {
  const fetchImpl = (async () => new Response(`quota exceeded for key ${FAKE_KEY}`, { status: 429 })) as unknown as typeof fetch;
  const client = createGeminiClient({ GEMINI_API_KEY: FAKE_KEY }, fetchImpl)!;
  await assert.rejects(client.generateJson("p", new AbortController().signal), (e: unknown) => {
    assert.ok(e instanceof GeminiError);
    assert.equal(e.status, 429);
    assert.ok(!e.message.includes(FAKE_KEY) && !String(e.stack).includes(FAKE_KEY));
    return true;
  });
  const down = createGeminiClient({ GEMINI_API_KEY: FAKE_KEY }, (async () => {
    throw new TypeError(`fetch failed for header ${FAKE_KEY}`);
  }) as unknown as typeof fetch)!;
  await assert.rejects(down.generateJson("p", new AbortController().signal), (e: unknown) => !(e as Error).message.includes(FAKE_KEY));
});
