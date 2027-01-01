-- 033_video_queue_missing: allow marking queue items whose media file disappeared and could not be restored.

ALTER TABLE content_video_queue DROP CONSTRAINT IF EXISTS content_video_queue_status_check;
ALTER TABLE content_video_queue ADD CONSTRAINT content_video_queue_status_check
  CHECK (status IN ('ready', 'assigned', 'failed', 'missing'));
