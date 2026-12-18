CREATE TABLE IF NOT EXISTS listings (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price NUMERIC(14, 2),
  category TEXT NOT NULL,
  subcategory TEXT,
  phone TEXT NOT NULL,
  image_tokens JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_sold BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE listings ADD COLUMN IF NOT EXISTS is_sold BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS listings_category_idx ON listings(category);
CREATE INDEX IF NOT EXISTS listings_created_idx ON listings(created_at DESC);
CREATE INDEX IF NOT EXISTS listings_user_idx ON listings(user_id);
