-- 027_content_video: video posts, internet video search settings, video metadata and future plan routing.

ALTER TABLE content_posts DROP CONSTRAINT IF EXISTS content_posts_ctype_check;
ALTER TABLE content_posts ADD CONSTRAINT content_posts_ctype_check CHECK (ctype IN ('post', 'screenshot', 'scheme', 'video'));
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS video_meta JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_posts_per_day INTEGER NOT NULL DEFAULT 1;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_slots TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_search_mode TEXT NOT NULL DEFAULT 'plusvibe';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_sites TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_search_results INTEGER NOT NULL DEFAULT 5;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_max_attempts INTEGER NOT NULL DEFAULT 3;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_min_seconds INTEGER NOT NULL DEFAULT 3;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_max_seconds INTEGER NOT NULL DEFAULT 60;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_process_mode TEXT NOT NULL DEFAULT 'transcode';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_attribution_mode TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_whitelist_only BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_whitelist_sources TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_fallback_cover BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE content_channels SET video_process_mode = 'transcode' WHERE video_process_mode NOT IN ('transcode', 'skip', 'fallback');
UPDATE content_channels SET video_search_mode = 'plusvibe' WHERE video_search_mode NOT IN ('plusvibe', 'web', 'sites');
UPDATE content_channels SET video_attribution_mode = 'auto' WHERE video_attribution_mode NOT IN ('auto', 'always', 'never');

WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY (publish_at AT TIME ZONE 'Asia/Krasnoyarsk')::date ORDER BY publish_at) AS rn,
         count(*) OVER (PARTITION BY (publish_at AT TIME ZONE 'Asia/Krasnoyarsk')::date) AS cnt
  FROM content_posts
  WHERE status = 'planned' AND publish_at > NOW() AND ctype <> 'video'
)
UPDATE content_posts p
SET ctype = 'video', updated_at = NOW()
FROM ranked r
WHERE p.id = r.id
  AND r.rn = GREATEST(1, (r.cnt + 1) / 2);
