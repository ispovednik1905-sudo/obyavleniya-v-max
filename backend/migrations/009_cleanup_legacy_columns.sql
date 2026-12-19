-- 009_cleanup_legacy_columns: destructive. Runs last, after users/categories backfill (002, 003).
-- The runner skips this file when MIGRATE_SKIP_CLEANUP=true so it can be postponed until stabilization.
-- Re-run the label backfill defensively before dropping legacy columns.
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

ALTER TABLE listings DROP COLUMN IF EXISTS username;
ALTER TABLE listings DROP COLUMN IF EXISTS first_name;
ALTER TABLE listings DROP COLUMN IF EXISTS photo_url;
ALTER TABLE listings DROP COLUMN IF EXISTS category;
ALTER TABLE listings DROP COLUMN IF EXISTS subcategory;
ALTER TABLE listings DROP COLUMN IF EXISTS image_tokens;

ALTER TABLE media_assets DROP COLUMN IF EXISTS max_token;

DROP INDEX IF EXISTS listings_category_idx;