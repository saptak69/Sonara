-- Idempotent play-history ingestion for the native app: the same play
-- (user, track, played_at) can be re-sent after a flaky upload and must store once.

-- Remove existing duplicates first, keeping one copy (smallest id).
delete from "user_play_history" a
  using "user_play_history" b
  where a.user_id = b.user_id
    and a.track_id = b.track_id
    and a.played_at = b.played_at
    and a.id > b.id;

create unique index if not exists "user_play_history_user_track_played_unique"
  on "user_play_history" ("user_id", "track_id", "played_at");
