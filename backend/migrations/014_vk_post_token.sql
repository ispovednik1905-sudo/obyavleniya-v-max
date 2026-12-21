-- 014_vk_post_token: separate token for VK wall operations when the user token
-- comes from an app that VK does not allow to call wall.post (non-standalone).
ALTER TABLE vk_groups ADD COLUMN IF NOT EXISTS post_token_encrypted TEXT;
