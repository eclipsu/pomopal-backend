-- Streak freezes, repairs, and admin streak pauses (outages).
-- Additive only. Must be applied BEFORE deploying the code that reads it.
-- Apply: node scripts/apply-sql.js scripts/add-streak-protection.sql

ALTER TABLE streaks ADD COLUMN IF NOT EXISTS freezes int NOT NULL DEFAULT 0;
ALTER TABLE streaks ADD COLUMN IF NOT EXISTS freeze_progress int NOT NULL DEFAULT 0;
ALTER TABLE streaks ADD COLUMN IF NOT EXISTS frozen_dates jsonb NOT NULL DEFAULT '[]';
ALTER TABLE streaks ADD COLUMN IF NOT EXISTS lost_streak int NOT NULL DEFAULT 0;
ALTER TABLE streaks ADD COLUMN IF NOT EXISTS lost_on date;
ALTER TABLE streaks ADD COLUMN IF NOT EXISTS last_repair_on date;

CREATE TABLE IF NOT EXISTS streak_pauses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  reason      varchar(200) NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
