-- 008_vk_groups: multiple VK communities with encrypted credentials, no redeploy required.
CREATE TABLE IF NOT EXISTS vk_groups (
  id BIGSERIAL PRIMARY KEY,
  vk_group_id BIGINT NOT NULL UNIQUE CHECK (vk_group_id > 0),
  name TEXT NOT NULL DEFAULT '',
  token_encrypted TEXT,
  callback_secret_encrypted TEXT,
  confirmation_code TEXT,
  key_version INTEGER NOT NULL DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO vk_groups (vk_group_id, name)
SELECT DISTINCT vk_group_id, ''
FROM sync_rules
ON CONFLICT (vk_group_id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sync_rules_vk_group_fk') THEN
    ALTER TABLE sync_rules
      ADD CONSTRAINT sync_rules_vk_group_fk
      FOREIGN KEY (vk_group_id) REFERENCES vk_groups(vk_group_id) ON DELETE RESTRICT;
  END IF;
END $$;