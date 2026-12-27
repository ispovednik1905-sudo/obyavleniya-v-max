-- 024_ad_templates: ad templates, scheduled ad publications, pin lifecycle and a sample template.

CREATE TABLE IF NOT EXISTS ad_templates (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  links_text TEXT NOT NULL DEFAULT '',
  legal_text TEXT NOT NULL DEFAULT '',
  media JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ad_schedules (
  id BIGSERIAL PRIMARY KEY,
  template_id BIGINT REFERENCES ad_templates(id) ON DELETE SET NULL,
  name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  links_text TEXT NOT NULL DEFAULT '',
  legal_text TEXT NOT NULL DEFAULT '',
  media JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_chat_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  timezone TEXT NOT NULL DEFAULT 'Asia/Krasnoyarsk',
  schedule_type TEXT NOT NULL DEFAULT 'once' CHECK (schedule_type IN ('once', 'recurring')),
  publish_at TIMESTAMPTZ,
  recurrence JSONB NOT NULL DEFAULT '{}'::jsonb,
  pin_duration_minutes INTEGER NOT NULL DEFAULT 0 CHECK (pin_duration_minutes >= 0 AND pin_duration_minutes <= 525600),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'done', 'cancelled')),
  last_slot_key TEXT,
  last_published_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ad_schedules_active_idx ON ad_schedules(enabled, status) WHERE enabled = TRUE AND status = 'active';

CREATE TABLE IF NOT EXISTS ad_publications (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES ad_schedules(id) ON DELETE CASCADE,
  template_id BIGINT REFERENCES ad_templates(id) ON DELETE SET NULL,
  max_chat_id TEXT NOT NULL,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sending', 'published', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_message_id TEXT,
  pinned_until TIMESTAMPTZ,
  unpinned_at TIMESTAMPTZ,
  error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (schedule_id, max_chat_id, scheduled_for)
);

CREATE INDEX IF NOT EXISTS ad_publications_due_idx ON ad_publications(status, scheduled_for);
CREATE INDEX IF NOT EXISTS ad_publications_pin_idx ON ad_publications(pinned_until)
  WHERE pinned_until IS NOT NULL AND unpinned_at IS NULL;

INSERT INTO ad_templates (name, text, links_text, legal_text, media)
SELECT
  $name$Участки в ДНТ «Шарье»$name$,
  $text$Осталось всего 2 участка в полной комплектации 🏡  ❄

Если вы давно задумывались о собственном доме, сейчас самое время решаться.
В ДНТ «Шарье» осталось всего 2 участка по специальной цене — 6 000 000 ₽.

Что входит:
— дом 95,76 м²;
— участок 6 соток;
— полная комплектация;
— все коммуникации уже включены;
— возможна ипотека без первоначального взноса.

Предложение ограничено — свободных участков осталось совсем немного.

Пишите в личные сообщения, чтобы узнать подробности и записаться на показ ✉$text$,
  $links$ВК: https://vk.ru/semeynykluch
Max: https://max.ru/id2458015108_biz$links$,
  $legal$Реклама, ООО "МСК"
ИНН 2458015108
Токен: 2Vtzqvdwkqn$legal$,
  '[]'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM ad_templates);
