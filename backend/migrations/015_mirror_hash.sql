-- 015_mirror_hash: snapshot of mirrored MAX content to detect edits (sold, restored, edited).
ALTER TABLE synced_messages ADD COLUMN IF NOT EXISTS source_hash TEXT;
