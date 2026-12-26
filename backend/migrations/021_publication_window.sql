ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS scheduled_publish_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS listings_scheduled_publish_idx
  ON listings (scheduled_publish_at)
  WHERE scheduled_publish_at IS NOT NULL;
