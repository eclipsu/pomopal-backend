-- Pomopal Wrapped: one precomputed payload per user per year.
-- Written by the Python pipeline (analytics/wrapped), read by GET /wrapped/:year.
-- Additive only. Apply: node scripts/apply-sql.js scripts/add-user-wrapped.sql

CREATE TABLE IF NOT EXISTS user_wrapped (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year              smallint NOT NULL,
  pipeline_version  smallint NOT NULL DEFAULT 1,
  payload           jsonb NOT NULL,
  generated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_wrapped_user_year UNIQUE (user_id, year)
);

CREATE INDEX IF NOT EXISTS idx_user_wrapped_year ON user_wrapped (year);
