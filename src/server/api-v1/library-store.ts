import { randomUUID } from "node:crypto";
import type { Sql } from "../../lib/db.ts";
import type { Track } from "../../lib/types.ts";
import { createTasteStore } from "./taste-store.ts";
import type { HistoryEvent, LibrarySettings, LibrarySnapshot, StoredPlaylist, TrackInput } from "./library.ts";

/**
 * SQL for the /api/v1 library routes. Written fresh (rather than extracted from
 * src/lib/library-service.ts, whose createServerFn middlewares need a browser
 * same-site request) and takes `sql` as a parameter so tests can run it on PGLite.
 * Every query is scoped by userId; playlist access additionally checks ownership.
 */

type TrackRow = {
  trackId: string;
  title: string;
  artist: string;
  artwork: string | null;
  artworkLg: string | null;
  duration: number;
  streamUrl: string;
  genre?: string | null;
};

function toTrack(row: TrackRow): Track {
  return {
    id: row.trackId,
    title: row.title,
    artist: row.artist,
    artwork: row.artwork,
    artworkLg: row.artworkLg ?? row.artwork,
    duration: Number(row.duration) || 0,
    streamUrl: row.streamUrl,
    genre: row.genre ?? undefined,
    kind: "track",
  };
}

const TRACK_COLUMNS = `
  track_id as "trackId", title, artist, artwork, artwork_lg as "artworkLg",
  duration, stream_url as "streamUrl"`;

const trackJson = (t: TrackInput) => ({
  id: t.id,
  title: t.title,
  artist: t.artist,
  artwork: t.artwork ?? null,
  artworkLg: t.artworkLg ?? null,
  duration: Math.round(t.duration),
  streamUrl: t.streamUrl,
  genre: t.genre ?? null,
});

export function createLibraryStore(sql: Sql) {
  const q = <T>(text: string, params: unknown[] = []) => sql.query<T>(text, params);
  const taste = createTasteStore(sql);

  async function owns(userId: string, playlistId: string): Promise<boolean> {
    const rows = await q(`select 1 from "user_playlist" where id = $1 and user_id = $2`, [playlistId, userId]);
    return rows.length > 0;
  }

  async function playlistTracks(playlistId: string): Promise<Track[]> {
    const rows = await q<TrackRow>(
      `select ${TRACK_COLUMNS}, genre from "playlist_track" where playlist_id = $1 order by position asc, added_at asc`,
      [playlistId],
    );
    return rows.map(toTrack);
  }

  return {
    async snapshot(userId: string): Promise<LibrarySnapshot> {
      const [playlistRows, likedRows, recentRows, settingsRows] = await Promise.all([
        q<{ id: string; name: string; description: string | null; createdAt: string }>(
          `select id, name, description, created_at as "createdAt" from "user_playlist" where user_id = $1 order by created_at desc`,
          [userId],
        ),
        q<TrackRow>(`select ${TRACK_COLUMNS} from "user_favorite" where user_id = $1 order by created_at desc limit 2000`, [userId]),
        q<TrackRow>(
          `select ${TRACK_COLUMNS}, genre from (
             select distinct on (track_id) * from "user_play_history"
             where user_id = $1 and stream_url not like 'blob:%'
             order by track_id, played_at desc
           ) latest order by played_at desc limit 40`,
          [userId],
        ),
        q<{ settings: LibrarySettings }>(`select settings from "user_settings" where user_id = $1`, [userId]),
      ]);
      const ids = playlistRows.map((p) => p.id);
      const trackRows = ids.length
        ? await q<TrackRow & { playlistId: string }>(
            `select playlist_id as "playlistId", ${TRACK_COLUMNS}, genre from "playlist_track"
             where playlist_id = any($1) order by position asc, added_at asc`,
            [ids],
          )
        : [];
      const byPlaylist = new Map<string, Track[]>();
      for (const row of trackRows) {
        const list = byPlaylist.get(row.playlistId) ?? [];
        list.push(toTrack(row));
        byPlaylist.set(row.playlistId, list);
      }
      return {
        playlists: playlistRows.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          createdAt: new Date(p.createdAt).getTime(),
          tracks: byPlaylist.get(p.id) ?? [],
        })),
        likedTracks: likedRows.map(toTrack),
        recentlyPlayed: recentRows.map(toTrack),
        settings: settingsRows[0]?.settings ?? null,
      };
    },

    async setLiked(userId: string, track: TrackInput, liked: boolean): Promise<void> {
      if (!liked) {
        await q(`delete from "user_favorite" where user_id = $1 and track_id = $2`, [userId, track.id]);
        return;
      }
      await q(
        `insert into "user_favorite" (id, user_id, track_id, title, artist, artwork, artwork_lg, duration, stream_url, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
         on conflict (user_id, track_id) do nothing`,
        [`fav_${randomUUID()}`, userId, track.id, track.title, track.artist, track.artwork ?? null, track.artworkLg ?? null, Math.round(track.duration), track.streamUrl],
      );
    },

    /** "created" | "exists" (already ours, idempotent retry) | "conflict" (id belongs to someone else). */
    async createPlaylist(
      userId: string,
      input: { id: string; name: string; description?: string; tracks: TrackInput[] },
    ): Promise<"created" | "exists" | "conflict"> {
      const inserted = await q<{ id: string }>(
        `insert into "user_playlist" (id, user_id, name, description) values ($1, $2, $3, $4)
         on conflict (id) do nothing returning id`,
        [input.id, userId, input.name, input.description ?? null],
      );
      if (!inserted.length && !(await owns(userId, input.id))) return "conflict";
      await this.insertTracks(input.id, input.tracks);
      return inserted.length ? "created" : "exists";
    },

    async insertTracks(playlistId: string, tracks: TrackInput[]): Promise<void> {
      if (!tracks.length) return;
      await q(
        `insert into "playlist_track"
           (id, playlist_id, track_id, title, artist, artwork, artwork_lg, duration, stream_url, genre, position)
         select 'plt_' || gen_random_uuid()::text, $1::text, t.id, t.title, t.artist, t.artwork, t."artworkLg",
                coalesce(t.duration, 0), t."streamUrl", t.genre,
                (select coalesce(max(position), -1) from "playlist_track" where playlist_id = $1::text) + t.n::int
         from (select e.n,
                      e.v->>'id' as id, e.v->>'title' as title, e.v->>'artist' as artist,
                      e.v->>'artwork' as artwork, e.v->>'artworkLg' as "artworkLg",
                      (e.v->>'duration')::int as duration, e.v->>'streamUrl' as "streamUrl", e.v->>'genre' as genre
               from jsonb_array_elements($2::jsonb) with ordinality as e(v, n)) t
         on conflict (playlist_id, track_id) do nothing`,
        [playlistId, JSON.stringify(tracks.map(trackJson))],
      );
    },

    /** Owner-only; null when missing or not the caller's. */
    async getPlaylist(userId: string, id: string): Promise<StoredPlaylist | null> {
      const rows = await q<{ id: string; name: string; description: string | null; createdAt: string }>(
        `select id, name, description, created_at as "createdAt" from "user_playlist" where id = $1 and user_id = $2`,
        [id, userId],
      );
      const p = rows[0];
      if (!p) return null;
      return { id: p.id, name: p.name, description: p.description, createdAt: new Date(p.createdAt).getTime(), tracks: await playlistTracks(p.id) };
    },

    async listPlaylists(userId: string): Promise<Omit<StoredPlaylist, "tracks">[]> {
      const rows = await q<{ id: string; name: string; description: string | null; createdAt: string; trackCount: number }>(
        `select p.id, p.name, p.description, p.created_at as "createdAt",
                (select count(*)::int from "playlist_track" t where t.playlist_id = p.id) as "trackCount"
         from "user_playlist" p where p.user_id = $1 order by p.created_at desc`,
        [userId],
      );
      return rows.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        createdAt: new Date(p.createdAt).getTime(),
        trackCount: Number(p.trackCount),
      }));
    },

    async updatePlaylist(userId: string, id: string, patch: { name?: string; description?: string | null }): Promise<boolean> {
      const rows = await q<{ id: string }>(
        `update "user_playlist"
           set name = coalesce($3, name),
               description = case when $4::boolean then $5 else description end,
               updated_at = now()
         where id = $1 and user_id = $2 returning id`,
        [id, userId, patch.name ?? null, patch.description !== undefined, patch.description ?? null],
      );
      return rows.length > 0;
    },

    async deletePlaylist(userId: string, id: string): Promise<boolean> {
      const rows = await q<{ id: string }>(`delete from "user_playlist" where id = $1 and user_id = $2 returning id`, [id, userId]);
      return rows.length > 0;
    },

    async addTrack(userId: string, playlistId: string, track: TrackInput): Promise<boolean> {
      if (!(await owns(userId, playlistId))) return false;
      await this.insertTracks(playlistId, [track]);
      await q(`update "user_playlist" set updated_at = now() where id = $1 and user_id = $2`, [playlistId, userId]);
      return true;
    },

    async removeTrack(userId: string, playlistId: string, trackId: string): Promise<boolean> {
      if (!(await owns(userId, playlistId))) return false;
      await q(`delete from "playlist_track" where playlist_id = $1 and track_id = $2`, [playlistId, trackId]);
      await q(`update "user_playlist" set updated_at = now() where id = $1 and user_id = $2`, [playlistId, userId]);
      return true;
    },

    /** Idempotent per (user, track, playedAt). Returns how many rows were new. */
    async recordHistory(userId: string, events: HistoryEvent[], tz?: string): Promise<number> {
      if (!events.length) return 0;
      const payload = events.map((e) => ({
        ...trackJson(e.track),
        playedAt: e.playedAt,
        durationPlayed: Math.round(e.durationPlayed),
        completed: e.completed,
        skipped: e.skipped || e.earlySkip,
        earlySkip: e.earlySkip,
      }));
      const rows = await q<{ id: string }>(
        `insert into "user_play_history"
           (id, user_id, session_id, track_id, title, artist, artwork, artwork_lg, duration, stream_url,
            played_at, duration_played, completed, skipped, early_skip, genre)
         select 'hist_' || gen_random_uuid()::text, $1::text, 'android', e.v->>'id', e.v->>'title', e.v->>'artist',
                e.v->>'artwork', e.v->>'artworkLg', (e.v->>'duration')::int, e.v->>'streamUrl',
                to_timestamp((e.v->>'playedAt')::float8 / 1000.0), (e.v->>'durationPlayed')::int,
                (e.v->>'completed')::boolean, (e.v->>'skipped')::boolean, (e.v->>'earlySkip')::boolean, e.v->>'genre'
         from jsonb_array_elements($2::jsonb) as e(v)
         on conflict (user_id, track_id, played_at) do nothing
         returning id`,
        [userId, JSON.stringify(payload)],
      );
      if (rows.length) {
        // The taste profile is derived data: never let it fail the history upload.
        try {
          await taste.touchTaste(userId, tz);
        } catch (e) {
          console.error("[api-v1] taste touch failed", e);
        }
      }
      return rows.length;
    },

    async getSettings(userId: string): Promise<LibrarySettings | null> {
      const rows = await q<{ settings: LibrarySettings }>(`select settings from "user_settings" where user_id = $1`, [userId]);
      return rows[0]?.settings ?? null;
    },

    async saveSettings(userId: string, settings: LibrarySettings): Promise<LibrarySettings> {
      const rows = await q<{ settings: LibrarySettings }>(
        `insert into "user_settings" (user_id, settings, updated_at) values ($1, $2::jsonb, now())
         on conflict (user_id) do update set settings = "user_settings".settings || excluded.settings, updated_at = now()
         returning settings`,
        [userId, JSON.stringify(settings)],
      );
      return rows[0]?.settings ?? settings;
    },

    /** Most recently played distinct tracks, as seeds for the weekly mix. */
    async recentSeeds(userId: string, limit = 40) {
      // Plays before a "Reset my taste" no longer seed anything.
      const rows = await q<{ trackId: string; title: string; artist: string; genre: string | null }>(
        `select track_id as "trackId", title, artist, genre from (
           select distinct on (track_id) * from "user_play_history" where user_id = $1
             and played_at > coalesce((select reset_at from "user_taste_profile" where user_id = $1), to_timestamp(0))
           order by track_id, played_at desc
         ) latest order by played_at desc limit $2`,
        [userId, limit],
      );
      return rows.map((r) => ({ id: r.trackId, title: r.title, artist: r.artist, genre: r.genre ?? undefined }));
    },
  };
}

export type LibraryStore = ReturnType<typeof createLibraryStore>;
