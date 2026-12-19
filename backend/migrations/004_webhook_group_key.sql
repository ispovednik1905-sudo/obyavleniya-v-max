-- 004_webhook_group_key: VK event ids are unique per community, not globally.
DO $$
DECLARE
  pk_name TEXT;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'processed_webhook_events' AND column_name = 'group_id'
  ) THEN
    SELECT conname INTO pk_name
    FROM pg_constraint
    WHERE conrelid = 'processed_webhook_events'::regclass AND contype = 'p';
    IF pk_name IS NOT NULL THEN
      EXECUTE format('ALTER TABLE processed_webhook_events DROP CONSTRAINT %I', pk_name);
    END IF;
    ALTER TABLE processed_webhook_events ADD COLUMN group_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE processed_webhook_events
      ADD CONSTRAINT processed_webhook_events_pkey PRIMARY KEY (provider, group_id, provider_event_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS processed_webhook_group_idx
  ON processed_webhook_events(provider, group_id, provider_event_id);