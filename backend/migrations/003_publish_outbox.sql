-- 003_publish_outbox: outbox state for asynchronous MAX publication and idempotent creation.
ALTER TABLE listings ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS publish_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS publish_error TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS client_request_id TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS age_rating TEXT NOT NULL DEFAULT '0+';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS phone_consent_at TIMESTAMPTZ;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS phone_consent_version TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_status_check') THEN
    ALTER TABLE listings
      ADD CONSTRAINT listings_status_check CHECK (status IN ('pending', 'published', 'failed', 'blocked'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_moderation_status_check') THEN
    ALTER TABLE listings
      ADD CONSTRAINT listings_moderation_status_check
      CHECK (moderation_status IN ('approved', 'pending', 'rejected', 'hidden'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_age_rating_check') THEN
    ALTER TABLE listings
      ADD CONSTRAINT listings_age_rating_check CHECK (age_rating IN ('0+', '6+', '12+', '16+', '18+'));
  END IF;
END $$;

-- Categories are seeded by the migration runner right after 002, so legacy labels can be mapped here.
UPDATE listings l
SET category_code = c.code
FROM categories c
WHERE c.parent_code IS NULL AND lower(c.label) = lower(l.category) AND l.category_code IS NULL;

UPDATE listings l
SET subcategory_code = c.code
FROM categories c
WHERE c.parent_code = l.category_code
  AND lower(c.label) = lower(l.subcategory)
  AND l.subcategory_code IS NULL;

UPDATE listings
SET status = 'published', moderation_status = 'approved', published_at = COALESCE(published_at, created_at)
WHERE max_message_id IS NOT NULL AND status = 'pending';

UPDATE listings
SET status = 'failed'
WHERE max_message_id IS NULL AND status = 'pending' AND created_at < NOW() - INTERVAL '1 hour';

UPDATE listings l
SET age_rating = COALESCE(c.age_rating, '0+')
FROM categories c
WHERE c.code = l.category_code AND l.age_rating = '0+';

CREATE UNIQUE INDEX IF NOT EXISTS listings_client_request_idx
  ON listings(user_id, client_request_id) WHERE client_request_id IS NOT NULL;