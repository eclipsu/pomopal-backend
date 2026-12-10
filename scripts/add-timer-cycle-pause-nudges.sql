-- Long-break interval setting, paused-session tracking, pause nudges pref.
-- Additive only. Must be applied BEFORE deploying the code that reads it.
-- Apply: node scripts/apply-sql.js scripts/add-timer-cycle-pause-nudges.sql

ALTER TABLE users ADD COLUMN IF NOT EXISTS long_break_interval int NOT NULL DEFAULT 3;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS paused_at timestamptz;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS pause_nudges boolean NOT NULL DEFAULT true;
