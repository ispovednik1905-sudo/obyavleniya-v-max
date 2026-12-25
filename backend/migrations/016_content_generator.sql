-- 016_content_generator: AI content generator for MAX channels (plan, posts, versions, notifications, usage).
CREATE TABLE IF NOT EXISTS content_channels (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  max_chat_id TEXT NOT NULL UNIQUE,
  link TEXT NOT NULL DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  timezone TEXT NOT NULL DEFAULT 'Asia/Krasnoyarsk',
  schedule_days SMALLINT[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[],
  schedule_times TEXT[] NOT NULL DEFAULT ARRAY['10:00', '14:00', '20:00']::TEXT[],
  posts_per_month INTEGER NOT NULL DEFAULT 90 CHECK (posts_per_month >= 0 AND posts_per_month <= 1000),
  daily_cap INTEGER NOT NULL DEFAULT 3 CHECK (daily_cap >= 0 AND daily_cap <= 100),
  image_size TEXT NOT NULL DEFAULT '1024x1536',
  plan_model TEXT NOT NULL DEFAULT '',
  text_model TEXT NOT NULL DEFAULT '',
  image_model TEXT NOT NULL DEFAULT '',
  brand_brief TEXT NOT NULL DEFAULT '',
  plan_system_prompt TEXT NOT NULL DEFAULT '',
  plan_user_template TEXT NOT NULL DEFAULT '',
  post_system_prompt TEXT NOT NULL DEFAULT '',
  post_user_template TEXT NOT NULL DEFAULT '',
  manifest_note TEXT NOT NULL DEFAULT '',
  image_style_prompt TEXT NOT NULL DEFAULT '',
  image_prompt_template TEXT NOT NULL DEFAULT '',
  stop_phrases TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  scheme_labels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  generation_lead_hours INTEGER NOT NULL DEFAULT 36 CHECK (generation_lead_hours >= 1 AND generation_lead_hours <= 168),
  retry_delays TEXT NOT NULL DEFAULT '60,300',
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1 AND max_attempts <= 10),
  stale_after_minutes INTEGER NOT NULL DEFAULT 120 CHECK (stale_after_minutes >= 5 AND stale_after_minutes <= 10080),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS content_posts (
  id BIGSERIAL PRIMARY KEY,
  channel_id BIGINT NOT NULL REFERENCES content_channels(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  publish_at TIMESTAMPTZ NOT NULL,
  topic TEXT NOT NULL,
  ctype TEXT NOT NULL DEFAULT 'post' CHECK (ctype IN ('post', 'screenshot', 'scheme')),
  is_manifest BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'generating', 'ready', 'sending', 'sent', 'failed', 'cancelled')),
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  media_path TEXT,
  media_mime TEXT,
  media_width INTEGER,
  media_height INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  generation_attempts INTEGER NOT NULL DEFAULT 0,
  send_attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ,
  max_message_id TEXT,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  error TEXT,
  generated_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel_id, publish_at)
);

CREATE INDEX IF NOT EXISTS content_posts_channel_month_idx ON content_posts(channel_id, month, publish_at);
CREATE INDEX IF NOT EXISTS content_posts_status_idx ON content_posts(channel_id, status, publish_at);

CREATE TABLE IF NOT EXISTS content_post_versions (
  id BIGSERIAL PRIMARY KEY,
  post_id BIGINT NOT NULL REFERENCES content_posts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  media_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (post_id, version)
);

CREATE TABLE IF NOT EXISTS content_usage (
  id BIGSERIAL PRIMARY KEY,
  channel_id BIGINT REFERENCES content_channels(id) ON DELETE SET NULL,
  post_id BIGINT REFERENCES content_posts(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('plan', 'text', 'image')),
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_rub NUMERIC(14, 4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS content_usage_channel_idx ON content_usage(channel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS content_notifications (
  id BIGSERIAL PRIMARY KEY,
  channel_id BIGINT REFERENCES content_channels(id) ON DELETE CASCADE,
  post_id BIGINT REFERENCES content_posts(id) ON DELETE SET NULL,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'error')),
  code TEXT NOT NULL,
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS content_notifications_channel_idx ON content_notifications(channel_id, created_at DESC);

INSERT INTO content_channels (
  title, max_chat_id, link, enabled, timezone, schedule_days, schedule_times,
  posts_per_month, daily_cap, image_size,
  brand_brief, plan_system_prompt, plan_user_template,
  post_system_prompt, post_user_template, manifest_note,
  image_style_prompt, image_prompt_template, stop_phrases, scheme_labels
)
VALUES (
  'AI-индустрия: деньги, вайбкод, модели 🏅',
  '-77886043935285',
  'https://max.ru/channel_Ai_industrial',
  TRUE,
  'Asia/Krasnoyarsk',
  ARRAY[1, 2, 3, 4, 5, 6, 7]::SMALLINT[],
  ARRAY['10:00', '14:00', '20:00']::TEXT[],
  90,
  3,
  '1024x1536',
  $brief$BRAND_BRIEF канала Ai-индустрия.
Голос: инженерный, спокойный, без пафоса. Пишем как практик практикам: конкретика, цифры, проверяемые утверждения. Личное мнение — помечено как мнение.
Аудитория: разработчики, тестировщики, аналитики и технические лиды, которые внедряют агентов и ботов в работу и прод.
Структура поста: цепляющий лид в первой строке; далее разбор с 3-5 рабочими приёмами или выводами; ближе к концу практический чек-лист или вывод; в финале вопрос читателям.
Тон и лексика: без канцелярита, без воды, без обещаний сделать всё автоматически. Эмодзи: не более трёх на пост, только как смысловые маркеры разделов.
Запрещённые клише: "сегодня мы поговорим", "в этом посте мы разберём всё", "не забудьте поставить лайк и подписаться", "далее продолжение следует", "напишем ниже подробнее". Если формулировка звучит как корпоративный пресс-релиз — переписать.
Объём: 500-3500 знаков. Заголовок — до 12 слов.
Темы рубрик: агенты и контекст, выбор моделей, прод и надёжность, экономика токенов, ритуалы и рутина. 20% Магии — о живых историях внедрения, остальное — системный разбор.$brief$,
  $plan_system$Ты — редактор технического канала Ai-индустрия: деньги, вайбкод, модели. Составь темы постов для месячного плана канала.
Верни строго JSON-объект вида {"topics":[{"topic":"...","ctype":"post"}]}.
Поля: topic — тема поста до 120 знаков, без выдуманных дат и цифр; ctype — один из post (текст с иллюстрацией), screenshot (текст со скриншотом), scheme (текст со схемой).
Примерно 70% тем — post, 20% — screenshot, 10% — scheme.
Не повторяй уже существующие темы.$plan_system$,
  $plan_user$Месяц: {{month}}
Нужно тем: {{count}}
Уже есть темы (не повторяй): {{avoid}}$plan_user$,
  $post_system$Ты — автор технического канала Ai-индустрия: деньги, вайбкод, модели.

Бриф канала:
$post_brief$BRAND_BRIEF канала Ai-индустрия.
Голос: инженерный, спокойный, без пафоса. Пишем как практик практикам: конкретика, цифры, проверяемые утверждения. Личное мнение — помечено как мнение.
Аудитория: разработчики, тестировщики, аналитики и технические лиды, которые внедряют агентов и ботов в работу и прод.
Структура поста: цепляющий лид в первой строке; далее разбор с 3-5 рабочими приёмами или выводами; ближе к концу практический чек-лист или вывод; в финале вопрос читателям.
Тон и лексика: без канцелярита, без воды, без обещаний сделать всё автоматически. Эмодзи: не более трёх на пост, только как смысловые маркеры разделов.
Запрещённые клише: "сегодня мы поговорим", "в этом посте мы разберём всё", "не забудьте поставить лайк и подписаться", "далее продолжение следует", "напишем ниже подробнее". Если формулировка звучит как корпоративный пресс-релиз — переписать.
Объём: 500-3500 знаков. Заголовок — до 12 слов.
Темы рубрик: агенты и контекст, выбор моделей, прод и надёжность, экономика токенов, ритуалы и рутина. 20% Магии — о живых историях внедрения, остальное — системный разбор.$post_brief$

Пиши обычным текстом без markdown-разметки. Верни строго JSON-объект: {"title":"...","text":"...","image_prompt":"..."}.
Пример стиля (фрагмент):
Контекстное окно — это не память. У моей модели 200К контекста, она всё помнит — слышу это почти в каждом разговоре про агентов. И каждый раз хочется остановить человека, пока он не построил на этой иллюзии архитектуру. Контекстное окно — оперативная память, а не диск. В нём лежит только то, что вы явно туда положили. Три рабочих приёма: суммаризация старых сообщений, внешнее хранилище фактов и настроек, ключевой контекст ближе к началу диалога. Проверьте своего агента: задайте вопрос из начала длинного диалога. Если он не помнит — у вас контекст, а не память, и это надо чинить осознанно. Как вы храните память агента — суммаризация, база или что-то своё?$post_system$,
  $post_user$Тема: {{topic}}
Тип поста: {{ctype}}
{{manifest_note}}
Напиши пост по брифу и верни строго JSON: title, text, image_prompt.$post_user$,
  'Это первый пост месяца — манифест канала. Сформулируй позиционирование и обещание канала и задай тон на месяц.',
  'Тёмно-синяя плоская иллюстрация, неоновые бирюзово-фиолетовые акценты, без текста и надписей',
  $img_tpl${{style}}
Сюжет: {{topic}}
{{image_prompt}}
Без текста и надписей.$img_tpl$,
  ARRAY[
    'сегодня мы поговорим',
    'не забудьте поставить лайк и подписаться',
    'в этом посте мы разберём всё',
    'напишем ниже подробнее',
    'далее продолжение следует'
  ]::TEXT[],
  ARRAY['Сбор', 'Проверка', 'Правки', 'Релиз']::TEXT[]
)
ON CONFLICT (max_chat_id) DO NOTHING;
