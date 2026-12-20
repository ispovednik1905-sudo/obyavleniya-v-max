-- 011_vk_oauth: short-lived OAuth state for connecting VK communities via VK ID.
CREATE TABLE IF NOT EXISTS vk_oauth_states (
  state TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  token_encrypted TEXT,
  vk_user_id TEXT,
  communities JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS vk_oauth_states_expires_idx ON vk_oauth_states(expires_at);