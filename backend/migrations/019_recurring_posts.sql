-- 019_recurring_posts: recurring scheduled posts for MAX channels (e.g. weekly course promo).
CREATE TABLE IF NOT EXISTS recurring_posts (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  media_path TEXT,
  media_mime TEXT,
  max_chat_id TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Krasnoyarsk',
  slots JSONB NOT NULL DEFAULT '[]'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_slot_key TEXT,
  last_message_id TEXT,
  last_posted_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS recurring_posts_enabled_idx ON recurring_posts(enabled) WHERE enabled = TRUE;
