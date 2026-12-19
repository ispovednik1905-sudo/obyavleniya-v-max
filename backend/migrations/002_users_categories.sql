-- 002_users_categories: users as the single source of seller data, DB-driven categories,
-- normalized phone for duplicate detection and daily quotas.
CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO users (user_id, username, first_name, photo_url)
SELECT user_id,
       NULLIF(MAX(username), ''),
       COALESCE(MAX(NULLIF(first_name, '')), ''),
       MAX(photo_url)
FROM (
  SELECT user_id, username, first_name, photo_url FROM listings
  UNION ALL
  SELECT user_id, NULL, '', NULL FROM media_assets
) AS source
GROUP BY user_id
ON CONFLICT (user_id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_user_fk') THEN
    ALTER TABLE listings
      ADD CONSTRAINT listings_user_fk FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_assets_user_fk') THEN
    ALTER TABLE media_assets
      ADD CONSTRAINT media_assets_user_fk FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS categories (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  parent_code TEXT REFERENCES categories(code) ON DELETE RESTRICT,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  moderation_mode TEXT NOT NULL DEFAULT 'normal' CHECK (moderation_mode IN ('normal', 'strict')),
  age_rating TEXT NOT NULL DEFAULT '0+' CHECK (age_rating IN ('0+', '6+', '12+', '16+', '18+')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE listings ADD COLUMN IF NOT EXISTS category_code TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS subcategory_code TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS phone_normalized TEXT;

UPDATE listings
SET phone_normalized = NULLIF(regexp_replace(phone, '\D', '', 'g'), '')
WHERE phone_normalized IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_category_fk') THEN
    ALTER TABLE listings
      ADD CONSTRAINT listings_category_fk FOREIGN KEY (category_code) REFERENCES categories(code) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_subcategory_fk') THEN
    ALTER TABLE listings
      ADD CONSTRAINT listings_subcategory_fk FOREIGN KEY (subcategory_code) REFERENCES categories(code) ON DELETE RESTRICT;
  END IF;
END $$;

ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS width INTEGER;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS height INTEGER;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS bytes BIGINT;

CREATE TABLE IF NOT EXISTS usage_daily (
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  day DATE NOT NULL,
  uploads INTEGER NOT NULL DEFAULT 0 CHECK (uploads >= 0),
  listings INTEGER NOT NULL DEFAULT 0 CHECK (listings >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, day)
);