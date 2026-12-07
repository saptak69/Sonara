import type { Sql } from "../../lib/db.ts";
import { buildSlots, emptySlots, globalOf, type PlayEvent, type SlotProfile } from "../../lib/taste/model.ts";
import { ALL_SLOTS, isValidTimeZone, type Slot } from "../../lib/taste/slots.ts";

/**
 * SQL for the derived `user_taste_profile` row. Everything is scoped by userId.
 * The row is rebuilt lazily from `user_play_history` (+ favourites for likes)
 * when missing, stale (> 1 h) or marked stale by a history write.
 */

export type AiProfile = { profile: string; shelves: Partial<Record<Slot, string>>; seeds: string[] };

export type TasteSummary = {
  plays: number;
  topGenres: string[];
  topArtists: string[];
};

export type TasteRow = {
  userId: string;
  tz: string | null;
  slots: Record<Slot, SlotProfile>;
  summary: TasteSummary;
  ai: AiProfile | null;
  updatedAt: number;
  aiUpdatedAt: number | null;
  aiAttemptedAt: number | null;
  resetAt: number | null;
};

export const FRESH_MS = 60 * 60 * 1000;
const HISTORY_WINDOW_DAYS = 180;
const HISTORY_LIMIT = 5000;
const REPLAY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const TOP_N = 5;

type RawRow = {
  userId: string;
  tz: string | null;
  slots: Record<string, SlotProfile> | null;
  summary: TasteSummary | null;
  ai: AiProfile | null;
  updatedAt: string;
  aiUpdatedAt: string | null;
  aiAttemptedAt: string | null;
  resetAt: string | null;
};

const COLUMNS = `user_id as "userId", tz, slots, summary, ai, updated_at as "updatedAt",
  ai_updated_at as "aiUpdatedAt", ai_attempted_at as "aiAttemptedAt", reset_at as "resetAt"`;

const ms = (v: string | Date | null): number | null => (v == null ? null : new Date(v).getTime());

function toRow(r: RawRow): TasteRow {
  const slots = emptySlots();
  for (const s of ALL_SLOTS) {
    const v = r.slots?.[s];
    if (v) slots[s] = { plays: Number(v.plays) || 0, genres: v.genres ?? {}, artists: v.artists ?? {} };
  }
  return {
    userId: r.userId,
    tz: r.tz,
    slots,
    summary: r.summary && typeof r.summary.plays === "number" ? r.summary : { plays: 0, topGenres: [], topArtists: [] },
    ai: r.ai ?? null,
    updatedAt: ms(r.updatedAt) ?? 0,
    aiUpdatedAt: ms(r.aiUpdatedAt),
    aiAttemptedAt: ms(r.aiAttemptedAt),
    resetAt: ms(r.resetAt),
  };
}

function top(map: Record<string, number>): string[] {
  return Object.entries(map)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_N)
    .map(([k]) => k);
}

export function summarize(slots: Record<Slot, SlotProfile>): TasteSummary {
  const g = globalOf(slots);
  return { plays: g.plays, topGenres: top(g.genres), topArtists: top(g.artists) };
}

export function createTasteStore(sql: Sql) {
  const q = <T>(text: string, params: unknown[] = []) => sql.query<T>(text, params);

  async function getTaste(userId: string): Promise<TasteRow | null> {
    const rows = await q<RawRow>(`select ${COLUMNS} from "user_taste_profile" where user_id = $1`, [userId]);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async function loadEvents(userId: string, resetAt: number | null, now: number): Promise<PlayEvent[]> {
    const since = Math.max(resetAt ?? 0, now - HISTORY_WINDOW_DAYS * 24 * 3600 * 1000);
    const rows = await q<{
      trackId: string;
      artist: string;
      genre: string | null;
      playedAt: string;
      duration: number;
      durationPlayed: number;
      completed: boolean;
      skipped: boolean;
      earlySkip: boolean;
      liked: boolean;
    }>(
      `select h.track_id as "trackId", h.artist, h.genre, h.played_at as "playedAt", h.duration,
              coalesce(h.duration_played, 0) as "durationPlayed", coalesce(h.completed, false) as completed,
              coalesce(h.skipped, false) as skipped, coalesce(h.early_skip, false) as "earlySkip",
              (f.track_id is not null) as liked
       from "user_play_history" h
       left join "user_favorite" f on f.user_id = h.user_id and f.track_id = h.track_id
       where h.user_id = $1 and h.played_at > to_timestamp($2::float8 / 1000.0)
       order by h.played_at desc limit ${HISTORY_LIMIT}`,
      [userId, since],
    );
    const lastPlay = new Map<string, number>();
    const events: PlayEvent[] = [];
    // oldest first so "replayed" can look at the previous play of the same track
    for (const r of [...rows].reverse()) {
      const at = new Date(r.playedAt).getTime();
      const duration = Number(r.duration) || 0;
      const completion = r.completed ? 1 : duration > 0 ? Math.min(1, (Number(r.durationPlayed) || 0) / duration) : 0.5;
      const prev = lastPlay.get(r.trackId);
      lastPlay.set(r.trackId, at);
      events.push({
        at,
        genre: r.genre ?? undefined,
        artist: r.artist,
        completion,
        liked: r.liked,
        skipped: r.skipped || r.earlySkip,
        replayed: prev !== undefined && at - prev <= REPLAY_WINDOW_MS,
      });
    }
    return events;
  }

  async function save(userId: string, tz: string | null, slots: Record<Slot, SlotProfile>, now: number): Promise<TasteRow> {
    const rows = await q<RawRow>(
      `insert into "user_taste_profile" (user_id, tz, slots, summary, updated_at)
       values ($1, $2, $3::jsonb, $4::jsonb, to_timestamp($5::float8 / 1000.0))
       on conflict (user_id) do update
         set tz = excluded.tz, slots = excluded.slots, summary = excluded.summary, updated_at = excluded.updated_at
       returning ${COLUMNS}`,
      [userId, tz, JSON.stringify(slots), JSON.stringify(summarize(slots)), now],
    );
    return toRow(rows[0]);
  }

  /** Recompute the profile from history. Plays at or before a reset are ignored. */
  async function rebuildTaste(userId: string, now: number = Date.now(), tz?: string): Promise<TasteRow> {
    const existing = await getTaste(userId);
    const zone = isValidTimeZone(tz) ? tz : (existing?.tz ?? null);
    const events = await loadEvents(userId, existing?.resetAt ?? null, now);
    return save(userId, zone, buildSlots(events, zone ?? undefined, now), now);
  }

  return {
    getTaste,
    rebuildTaste,

    /** The profile, rebuilt when missing, older than 1 h, marked stale, or the timezone changed. */
    async ensureFresh(userId: string, tz?: string, now: number = Date.now()): Promise<TasteRow> {
      const row = await getTaste(userId);
      const zoneChanged = isValidTimeZone(tz) && row?.tz !== tz;
      if (row && !zoneChanged && now - row.updatedAt < FRESH_MS) return row;
      return rebuildTaste(userId, now, tz);
    },

    /** A history write happened: remember the timezone and mark the profile stale (rebuilt on next read). */
    async touchTaste(userId: string, tz?: string): Promise<void> {
      await q(
        `insert into "user_taste_profile" (user_id, tz, updated_at) values ($1, $2, to_timestamp(0))
         on conflict (user_id) do update
           set tz = coalesce($2, "user_taste_profile".tz), updated_at = to_timestamp(0)`,
        [userId, isValidTimeZone(tz) ? tz : null],
      );
    },

    /**
     * "Reset my taste": drop the learned profile and the AI text, and remember the
     * instant so the model ignores everything played before it. Listening history
     * itself is kept, so the next profile matches a brand-new listener. The row
     * stays only as that marker.
     */
    async resetTaste(userId: string, now: number = Date.now()): Promise<void> {
      await q(
        `insert into "user_taste_profile" (user_id, slots, summary, ai, updated_at, reset_at)
         values ($1, '{}'::jsonb, '{}'::jsonb, null, to_timestamp($2::float8 / 1000.0), to_timestamp($2::float8 / 1000.0))
         on conflict (user_id) do update
           set slots = '{}'::jsonb, summary = '{}'::jsonb, ai = null, ai_updated_at = null,
               updated_at = excluded.updated_at, reset_at = excluded.reset_at`,
        [userId, now],
      );
    },

    // -- background AI job bookkeeping (see taste-ai.ts) --

    /** Plays by this listener after `sinceMs`. */
    async countPlaysSince(userId: string, sinceMs: number): Promise<number> {
      const rows = await q<{ n: number }>(
        `select count(*)::int as n from "user_play_history" where user_id = $1 and played_at > to_timestamp($2::float8 / 1000.0)`,
        [userId, sinceMs],
      );
      return Number(rows[0]?.n ?? 0);
    },

    /** Atomically reserve this listener's one AI attempt per 24 h (true = you may call the model). */
    async claimAttempt(userId: string, now: number): Promise<boolean> {
      const rows = await q<{ userId: string }>(
        `update "user_taste_profile" set ai_attempted_at = to_timestamp($2::float8 / 1000.0)
         where user_id = $1
           and (ai_attempted_at is null or ai_attempted_at <= to_timestamp(($2::float8 - 86400000) / 1000.0))
         returning user_id as "userId"`,
        [userId, now],
      );
      return rows.length > 0;
    },

    /** Atomically count one model call against today's (UTC) global cap; false once the cap is reached. */
    async takeGlobalBudget(now: number, cap: number): Promise<boolean> {
      const day = new Date(now).toISOString().slice(0, 10);
      const rows = await q<{ calls: number }>(
        `insert into "taste_ai_usage" (day, calls) values ($1::date, 1)
         on conflict (day) do update set calls = "taste_ai_usage".calls + 1 where "taste_ai_usage".calls < $2
         returning calls`,
        [day, cap],
      );
      return rows.length > 0;
    },

    /** Store validated AI text. Touches nothing else, so a failed run leaves the row as it was. */
    async saveAi(userId: string, ai: AiProfile, now: number): Promise<void> {
      await q(
        `update "user_taste_profile" set ai = $2::jsonb, ai_updated_at = to_timestamp($3::float8 / 1000.0) where user_id = $1`,
        [userId, JSON.stringify(ai), now],
      );
    },

    /** When the listener last reset their taste (null if never). */
    async resetAt(userId: string): Promise<number | null> {
      return (await getTaste(userId))?.resetAt ?? null;
    },
  };
}

export type TasteStore = ReturnType<typeof createTasteStore>;
