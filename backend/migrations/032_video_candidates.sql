-- 032_video_candidates: candidates found by search, pending preview/approval for 7 days.

CREATE TABLE IF NOT EXISTS video_candidates (
  id BIGSERIAL PRIMARY KEY,
  channel_id BIGINT NOT NULL REFERENCES content_channels(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('torrent', 'video')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'downloading', 'queued', 'rejected', 'failed')),
  dedupe_key TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  source_site TEXT NOT NULL DEFAULT '',
  video_url TEXT NOT NULL DEFAULT '',
  torrent_url TEXT NOT NULL DEFAULT '',
  magnet TEXT NOT NULL DEFAULT '',
  torrent_source TEXT NOT NULL DEFAULT '',
  torrent_provider TEXT NOT NULL DEFAULT '',
  torrent_id TEXT NOT NULL DEFAULT '',
  torrent_hash TEXT NOT NULL DEFAULT '',
  size_bytes BIGINT,
  seeders INTEGER,
  duration_seconds DOUBLE PRECISION,
  query TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

CREATE UNIQUE INDEX IF NOT EXISTS video_candidates_channel_dedupe_idx ON video_candidates(channel_id, dedupe_key);
CREATE INDEX IF NOT EXISTS video_candidates_channel_status_idx ON video_candidates(channel_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS video_candidates_expires_idx ON video_candidates(expires_at);
