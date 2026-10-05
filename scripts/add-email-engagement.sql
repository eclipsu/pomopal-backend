-- Email engagement tracking (spam-proof sends + win-back ladder).
-- Additive only. Must be applied BEFORE deploying the code that reads it
-- (User now selects last_active_at).
-- Apply: node scripts/apply-sql.js scripts/add-email-engagement.sql

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at timestamptz;

-- Best available history: latest session start. Real values take over as
-- people open the app.
UPDATE users u
   SET last_active_at = s.last_start
  FROM (SELECT "userId", max(started_at) AS last_start
          FROM sessions GROUP BY "userId") s
 WHERE s."userId" = u.id
   AND u.last_active_at IS NULL;

CREATE TABLE IF NOT EXISTS email_engagement (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state            varchar(16) NOT NULL DEFAULT 'active',
  unanswered_count int NOT NULL DEFAULT 0,
  pending_email_at timestamptz,
  suppressed_at    timestamptz,
  winback_step     int NOT NULL DEFAULT 0,
  recent_email_at  jsonb NOT NULL DEFAULT '[]',
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_engagement_state_idx ON email_engagement (state);
