-- 012_max_chats: observed MAX chats/channels and editable runtime settings.
CREATE TABLE IF NOT EXISTS max_chats (
  chat_id TEXT PRIMARY KEY,
  chat_type TEXT NOT NULL DEFAULT 'chat',
  title TEXT,
  last_update_type TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS max_chats_last_seen_idx ON max_chats(last_seen_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
