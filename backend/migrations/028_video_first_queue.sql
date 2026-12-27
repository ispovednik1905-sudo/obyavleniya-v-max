-- 028_video_first_queue: video-first queue, speech/translation/TTS settings and all-sources search.

ALTER TABLE content_channels ALTER COLUMN video_search_mode SET DEFAULT 'all';
UPDATE content_channels SET video_search_mode = 'all' WHERE video_search_mode IN ('plusvibe', 'web', 'sites');
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_require_speech BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_min_words INTEGER NOT NULL DEFAULT 20;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_relevance_threshold DOUBLE PRECISION NOT NULL DEFAULT 0.7;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_language_mode TEXT NOT NULL DEFAULT 'ru_or_translate';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_translate_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS video_tts_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS content_video_queue (
  id BIGSERIAL PRIMARY KEY,
  channel_id BIGINT NOT NULL REFERENCES content_channels(id) ON DELETE CASCADE,
  post_id BIGINT REFERENCES content_posts(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'assigned', 'failed')),
  source_url TEXT NOT NULL DEFAULT '',
  source_page_url TEXT NOT NULL DEFAULT '',
  source_site TEXT NOT NULL DEFAULT '',
  source_author TEXT NOT NULL DEFAULT '',
  source_license TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  duration_seconds DOUBLE PRECISION,
  language TEXT NOT NULL DEFAULT '',
  translated BOOLEAN NOT NULL DEFAULT FALSE,
  transcript TEXT NOT NULL DEFAULT '',
  transcript_ru TEXT NOT NULL DEFAULT '',
  relevance_score DOUBLE PRECISION,
  media_path TEXT,
  media_mime TEXT,
  media_width INTEGER,
  media_height INTEGER,
  video_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  audit JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS content_video_queue_channel_status_idx ON content_video_queue(channel_id, status, id);
