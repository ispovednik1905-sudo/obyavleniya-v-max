-- 005_indexes_retention: search and retention indexes.
-- pg_trgm must be installable by the database owner (see infra/postgres/init.sql).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS listings_title_trgm_idx ON listings USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS listings_description_trgm_idx ON listings USING gin (description gin_trgm_ops);
CREATE INDEX IF NOT EXISTS listings_status_idx ON listings(status);
CREATE INDEX IF NOT EXISTS listings_public_idx ON listings(status, moderation_status, created_at DESC);
CREATE INDEX IF NOT EXISTS listings_sold_idx ON listings(is_sold) WHERE is_sold;
CREATE INDEX IF NOT EXISTS listings_phone_norm_idx ON listings(phone_normalized);
CREATE INDEX IF NOT EXISTS media_assets_created_idx ON media_assets(created_at);
CREATE INDEX IF NOT EXISTS usage_daily_day_idx ON usage_daily(day);
CREATE INDEX IF NOT EXISTS processed_webhook_created_idx ON processed_webhook_events(created_at);
CREATE INDEX IF NOT EXISTS listings_moderation_queue_idx
  ON listings(moderation_status, created_at) WHERE moderation_status = 'pending';