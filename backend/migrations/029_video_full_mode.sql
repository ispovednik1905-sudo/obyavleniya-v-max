-- 029_video_full_mode: full video download/compression settings and larger transcribe window.

ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_download_mode TEXT NOT NULL DEFAULT 'clip';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_transcribe_seconds INTEGER NOT NULL DEFAULT 40;

UPDATE content_channels
SET video_download_mode = 'full', video_transcribe_seconds = 120, video_max_seconds = 600
WHERE id = 1;
