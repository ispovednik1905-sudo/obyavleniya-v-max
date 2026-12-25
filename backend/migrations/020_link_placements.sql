-- 020_link_placements: link URL, auto-fetched preview metadata and image lock for recurring placements.
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS source_url TEXT NOT NULL DEFAULT '';
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS link_title TEXT NOT NULL DEFAULT '';
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS link_description TEXT NOT NULL DEFAULT '';
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS link_image_url TEXT NOT NULL DEFAULT '';
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS link_fetched_at TIMESTAMPTZ;
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS link_error TEXT;
ALTER TABLE recurring_posts ADD COLUMN IF NOT EXISTS media_locked BOOLEAN NOT NULL DEFAULT FALSE;
