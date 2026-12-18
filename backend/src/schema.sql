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

ALTER TABLE listings ADD COLUMN IF NOT EXISTS max_message_id TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS vk_post_id TEXT;

CREATE TABLE IF NOT EXISTS media_assets (
  id UUID PRIMARY KEY,
  user_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  original_name TEXT NOT NULL,
  max_token TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS listing_media (
  listing_id BIGINT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES media_assets(id),
  position SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (listing_id, asset_id),
  UNIQUE (listing_id, position)
);

CREATE TABLE IF NOT EXISTS sync_rules (
  id BIGSERIAL PRIMARY KEY,
  max_chat_id TEXT NOT NULL,
  vk_group_id BIGINT NOT NULL CHECK (vk_group_id > 0),
  direction TEXT NOT NULL DEFAULT 'both' CHECK (direction IN ('max_to_vk', 'vk_to_max', 'both')),
  vk_hashtag TEXT NOT NULL DEFAULT '#объявление',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (max_chat_id, vk_group_id)
);

CREATE TABLE IF NOT EXISTS synced_messages (
  id BIGSERIAL PRIMARY KEY,
  source_platform TEXT NOT NULL CHECK (source_platform IN ('max', 'vk')),
  source_message_id TEXT NOT NULL,
  source_chat_id TEXT,
  target_platform TEXT NOT NULL CHECK (target_platform IN ('max', 'vk')),
  target_message_id TEXT NOT NULL,
  target_chat_id TEXT,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE synced_messages
  DROP CONSTRAINT IF EXISTS synced_messages_source_platform_source_message_id_target_platform_target_chat_id_key;
ALTER TABLE synced_messages
  DROP CONSTRAINT IF EXISTS synced_messages_source_platform_source_message_id_target_pl_key;
ALTER TABLE synced_messages
  DROP CONSTRAINT IF EXISTS synced_messages_source_platform_source_message_id_source_chat_id_target_pl_key;
CREATE UNIQUE INDEX IF NOT EXISTS synced_messages_idempotency_idx
  ON synced_messages(source_platform, source_message_id, source_chat_id, target_platform, target_chat_id);

CREATE TABLE IF NOT EXISTS processed_webhook_events (
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'queued', 'processed', 'failed')),
  expected_jobs INTEGER NOT NULL DEFAULT 0,
  completed_jobs INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, provider_event_id)
);

ALTER TABLE processed_webhook_events ADD COLUMN IF NOT EXISTS expected_jobs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE processed_webhook_events ADD COLUMN IF NOT EXISTS completed_jobs INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS sync_logs (
  id BIGSERIAL PRIMARY KEY,
  rule_id BIGINT REFERENCES sync_rules(id) ON DELETE SET NULL,
  source_platform TEXT NOT NULL,
  source_id TEXT,
  target_platform TEXT NOT NULL,
  target_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('success', 'error', 'skipped')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sync_logs_created_idx ON sync_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS sync_rules_max_chat_idx ON sync_rules(max_chat_id) WHERE enabled;
CREATE INDEX IF NOT EXISTS sync_rules_vk_group_idx ON sync_rules(vk_group_id) WHERE enabled;
