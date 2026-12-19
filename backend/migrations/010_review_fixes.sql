-- 010_review_fixes: query indexes for listing media and category filters.
-- Idempotent: safe to re-run on databases that already have these indexes.

CREATE INDEX IF NOT EXISTS listing_media_asset_idx
  ON listing_media(asset_id, position);

CREATE INDEX IF NOT EXISTS listings_category_code_idx
  ON listings(category_code, created_at DESC);

CREATE INDEX IF NOT EXISTS listings_subcategory_code_idx
  ON listings(subcategory_code, created_at DESC);