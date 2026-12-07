-- Time-aware taste: one derived row per listener (rebuilt from user_play_history),
-- plus a per-day counter that caps the background Gemini job globally.

create table if not exists "user_taste_profile" (
  "user_id" text not null primary key references "user" ("id") on delete cascade,
  "tz" text,
  "slots" jsonb not null default '{}'::jsonb,
  "summary" jsonb not null default '{}'::jsonb,
  "ai" jsonb,
  "updated_at" timestamptz not null default CURRENT_TIMESTAMP,
  "ai_updated_at" timestamptz,
  -- last time the AI job was attempted (success or not): one attempt per 24 h
  "ai_attempted_at" timestamptz,
  -- "Reset my taste": plays at or before this instant are ignored by the model
  "reset_at" timestamptz
);

create table if not exists "taste_ai_usage" (
  "day" date not null primary key,
  "calls" integer not null default 0
);
