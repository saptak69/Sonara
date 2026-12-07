import { z } from "zod";
import { ALL_SLOTS, type Slot } from "../../lib/taste/slots.ts";
import type { GeminiClient } from "./gemini.ts";
import type { AiProfile, TasteRow } from "./taste-store.ts";

export type { GeminiClient } from "./gemini.ts";

/**
 * Background Gemini job: turns an anonymised per-slot summary into advisory text (a one-line taste
 * profile, shelf titles, cold-start search ideas). The model never names tracks and its output is
 * validated strictly; anything unexpected is dropped and the stored profile is left as it was.
 */

export const MIN_NEW_PLAYS = 20;
export const AI_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const GLOBAL_DAILY_CAP = 200;
export const GEMINI_TIMEOUT_MS = 8000;

const slotShelves = Object.fromEntries(ALL_SLOTS.map((s) => [s, z.string().trim().min(1).max(60).optional()])) as Record<
  Slot,
  z.ZodOptional<z.ZodString>
>;

/** Strict: unknown keys (a `trackIds` list, say) are rejected, so ids cannot ride along. */
export const AiProfileSchema = z
  .object({
    profile: z.string().trim().min(1).max(200),
    shelves: z.object(slotShelves).strict(),
    seeds: z.array(z.string().trim().min(1).max(40)).max(8),
  })
  .strict();

export type AiSummary = Partial<Record<Slot, { genres: string[]; artists: string[] }>>;

const clean = (s: string) => s.replace(/[^\p{L}\p{N} &'.,+/-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);

/** Top genres/artists for each slot with data. No ids, no identity, no timezone. */
export function summaryFor(taste: TasteRow): AiSummary {
  const out: AiSummary = {};
  const top = (m: Record<string, number>) =>
    Object.entries(m)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([k]) => clean(k))
      .filter(Boolean);
  for (const s of ALL_SLOTS) {
    const p = taste.slots[s];
    if (!p || p.plays <= 0) continue;
    const genres = top(p.genres);
    const artists = top(p.artists);
    if (genres.length || artists.length) out[s] = { genres, artists };
  }
  return out;
}

export function buildPrompt(summary: AiSummary): string {
  return [
    "You write short, friendly copy for a music app. Below is an anonymous summary of one listener's taste by time of day.",
    "Slots are weekday/weekend x morning/afternoon/evening/night. Do not name songs, albums or track ids.",
    'Reply with ONLY a JSON object: {"profile": string (<=200 chars, one line describing their taste),',
    '"shelves": object mapping slot names (only slots listed below) to a short shelf title (<=60 chars),',
    '"seeds": array of up to 8 genre or artist search ideas (each <=40 chars) for discovering music they might like}.',
    "No markdown, no extra keys, no commentary.",
    "",
    JSON.stringify(summary),
  ].join("\n");
}

/** The pieces of the taste store the job needs (taste-store.ts implements them; tests fake them). */
export type AiStore = {
  getTaste(userId: string): Promise<TasteRow | null>;
  ensureFresh(userId: string, tz?: string, now?: number): Promise<TasteRow>;
  countPlaysSince(userId: string, sinceMs: number): Promise<number>;
  claimAttempt(userId: string, now: number): Promise<boolean>;
  takeGlobalBudget(now: number, cap: number): Promise<boolean>;
  saveAi(userId: string, ai: AiProfile, now: number): Promise<void>;
};

function parseModelOutput(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  return JSON.parse(raw); // throws on malformed JSON or prose around it
}

/**
 * At most once per listener per 24 h (the attempt counts even when it fails: no retry storm), only
 * after >= 20 new plays, and at most 200 model calls per day across everyone.
 * Never throws; "skipped" = nothing was sent.
 */
export async function maybeRefreshAi(
  userId: string,
  now: number,
  client: GeminiClient | null,
  store: AiStore,
  timeoutMs: number = GEMINI_TIMEOUT_MS,
): Promise<"skipped" | "updated" | "failed"> {
  if (!client) return "skipped";
  try {
    const row = await store.getTaste(userId);
    if (!row) return "skipped";
    if (row.aiAttemptedAt !== null && now - row.aiAttemptedAt < AI_INTERVAL_MS) return "skipped";
    const since = Math.max(row.aiUpdatedAt ?? 0, row.resetAt ?? 0);
    if ((await store.countPlaysSince(userId, since)) < MIN_NEW_PLAYS) return "skipped";
    if (!(await store.claimAttempt(userId, now))) return "skipped";
    if (!(await store.takeGlobalBudget(now, GLOBAL_DAILY_CAP))) return "skipped";

    const fresh = await store.ensureFresh(userId, undefined, now);
    const summary = summaryFor(fresh);
    if (!Object.keys(summary).length) return "skipped";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raw: unknown;
    try {
      raw = await client.generateJson(buildPrompt(summary), controller.signal);
    } finally {
      clearTimeout(timer);
    }
    const parsed = AiProfileSchema.safeParse(parseModelOutput(raw));
    if (!parsed.success) return "failed";
    const shelves: AiProfile["shelves"] = {};
    for (const s of ALL_SLOTS) if (parsed.data.shelves[s]) shelves[s] = parsed.data.shelves[s];
    await store.saveAi(userId, { profile: parsed.data.profile, shelves, seeds: parsed.data.seeds }, now);
    return "updated";
  } catch {
    // 429/5xx/timeout/malformed JSON/DB trouble: nothing stored, no retry until the next window
    return "failed";
  }
}
