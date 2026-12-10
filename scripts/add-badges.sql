-- Profile badges. Additive only. Apply BEFORE deploying the code that reads it:
--   node scripts/apply-sql.js scripts/add-badges.sql
--
-- Only granted/earned-once badges live here (bug_hunter, max). Day One,
-- Geeked and Maintainer are computed from users / daily_stats on read.

CREATE TABLE IF NOT EXISTS user_badges (
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge             varchar(32) NOT NULL,
  -- How many times it was earned (weeks at #1 for max).
  count             int NOT NULL DEFAULT 1,
  -- For max: Monday of the last week won. Makes the weekly job idempotent.
  last_awarded_for  date,
  note              varchar(200),
  awarded_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, badge)
);

-- Backfill Max: #1 by focus minutes for every finished Monday–Sunday week,
-- among people who show on the leaderboard.
WITH weekly AS (
  SELECT d."userId" AS user_id,
         date_trunc('week', d.date)::date AS week,
         SUM(d.total_focus_minutes) AS minutes
  FROM daily_stats d
  LEFT JOIN user_privacy p ON p.user_id = d."userId"
  WHERE COALESCE(p.show_on_leaderboard, true)
    AND d.date < date_trunc('week', now() AT TIME ZONE 'UTC')::date
  GROUP BY 1, 2
  HAVING SUM(d.total_focus_minutes) > 0
),
winners AS (
  SELECT DISTINCT ON (week) week, user_id
  FROM weekly
  ORDER BY week, minutes DESC, user_id
)
INSERT INTO user_badges (user_id, badge, count, last_awarded_for)
SELECT user_id, 'max', COUNT(*), MAX(week)
FROM winners
GROUP BY user_id
ON CONFLICT (user_id, badge) DO NOTHING;
