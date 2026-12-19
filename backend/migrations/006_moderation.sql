-- 006_moderation: local moderation rules and listing moderation state.
CREATE TABLE IF NOT EXISTS moderation_rules (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('term', 'regex', 'category')),
  value TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('reject', 'review')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO moderation_rules (code, kind, value, action) VALUES
  ('banned_narcotics', 'term', 'наркотик', 'reject'),
  ('banned_spice', 'term', 'спайс', 'reject'),
  ('banned_documents_passport', 'term', 'паспорт', 'reject'),
  ('weapons_review', 'term', 'оружие', 'review'),
  ('external_links', 'regex', 'https?://|t\.me/', 'review')
ON CONFLICT (code) DO NOTHING;

ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderation_reason TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderated_by TEXT;
ALTER TABLE listings ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ;