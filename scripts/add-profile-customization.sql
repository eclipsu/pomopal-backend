-- Profile customization: bio, background, persistent status (+ privacy toggle).
-- Idempotent. Run BEFORE deploying the entity changes:
--   node scripts/apply-sql.js scripts/add-profile-customization.sql

ALTER TABLE users ADD COLUMN IF NOT EXISTS bio varchar(190);
ALTER TABLE users ADD COLUMN IF NOT EXISTS background_url varchar;
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_text varchar(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_emoji varchar(32);
-- NULL with status_text set = "keep forever".
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_expires_at timestamptz;

ALTER TABLE user_privacy
  ADD COLUMN IF NOT EXISTS show_status boolean NOT NULL DEFAULT true;
