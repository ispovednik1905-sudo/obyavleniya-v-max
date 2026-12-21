-- 013_vkid_oauth: VK ID OAuth 2.1 (PKCE, device_id) and refresh token storage.
ALTER TABLE vk_oauth_states ADD COLUMN IF NOT EXISTS code_verifier TEXT;
ALTER TABLE vk_oauth_states ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE vk_oauth_states ADD COLUMN IF NOT EXISTS refresh_token_encrypted TEXT;
ALTER TABLE vk_oauth_states ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ;

ALTER TABLE vk_groups ADD COLUMN IF NOT EXISTS refresh_token_encrypted TEXT;
ALTER TABLE vk_groups ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ;
ALTER TABLE vk_groups ADD COLUMN IF NOT EXISTS device_id TEXT;
