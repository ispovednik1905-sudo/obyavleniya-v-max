-- 031_upload_progress: track MAX video upload progress for admin UI.

ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS upload_progress INTEGER NOT NULL DEFAULT 0;
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS upload_stage TEXT NOT NULL DEFAULT '';
