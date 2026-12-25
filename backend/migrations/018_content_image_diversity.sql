-- 018_content_image_diversity: audience-aware art direction, web research cache, vision QA and variation history.
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS audience_profile TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS web_analysis_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS vision_model TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS search_query_template TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS art_director_system_prompt TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS art_director_user_template TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS image_prompt_suffix TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS image_text_template TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS image_no_text_template TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS vision_check_prompt TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS image_correction_template TEXT NOT NULL DEFAULT '';
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS palette_correction_prompt TEXT NOT NULL DEFAULT '';

ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS image_meta JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS image_text TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS content_research (
  id BIGSERIAL PRIMARY KEY,
  channel_id BIGINT NOT NULL REFERENCES content_channels(id) ON DELETE CASCADE,
  cache_key TEXT NOT NULL,
  query TEXT NOT NULL,
  results JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary TEXT NOT NULL DEFAULT '',
  cost_rub NUMERIC(10, 4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (channel_id, cache_key)
);

CREATE INDEX IF NOT EXISTS content_research_channel_idx ON content_research(channel_id, created_at DESC);

ALTER TABLE content_usage DROP CONSTRAINT IF EXISTS content_usage_kind_check;
ALTER TABLE content_usage ADD CONSTRAINT content_usage_kind_check CHECK (kind IN ('plan', 'text', 'image', 'search', 'vision'));

UPDATE content_channels
SET image_size = '1792x1024',
    audience_profile = 'Канал AI-индустрия: инструменты, кейсы, цифры про ИИ, агентов, вайбкод, модели и деньги. Аудитория: предприниматели и владельцы бизнеса, разработчики, технические лиды, маркетологи и аналитики, которые внедряют ИИ в работу и хотят применять, а не наблюдать. Ценности: практика, конкретика, честность про ограничения, экономика токенов, скорость запуска.',
    image_style_prompt = 'Фотореалистичная яркая журнальная обложка: естественный свет, высокая детализация, кинематографичная композиция, живые эмоции, насыщенные цвета. Референсы используй только для стиля, света, рендера и качества — не копируй людей, одежду и сцены с референсов; типаж, возраст, число людей, сцену и палитру бери из описания поста. Без лишних надписей и водяных знаков.',
    search_query_template = 'тренды и боли аудитории по теме: {{topic}} {{title}}',
    art_director_system_prompt = $ad_sys$Ты — арт-директор и аналитик аудитории канала AI-индустрия. Для каждого поста придумай уникальную обложку 16:9 (1792x1024) для nano-banana-3.
Задача: выбрать, что изобразить, чтобы обложка привлекла целевую аудиторию и не повторяла предыдущие обложки.
Правила разнообразия:
- Люди не обязательны: если по теме уместнее предмет, интерфейс, схема, метафора, абстракция, техника или пейзаж — выбирай их. Люди должны быть уместны теме, но не в каждом посте.
- Если люди есть: 1–4 человека, число выбери под сцену и не повторяй число людей последних постов без причины; пол, возраст и типажи адаптируй под тему и аудиторию. Используй разнообразие: мужчины, женщины/девушки, дети, подростки, пожилые — смотри, кого давно не было в истории, и не делай все обложки с девушками.
- Сцена и композиция — под смысл поста: портрет, рабочая/офисная сцена, быт, улица, семья, учёба, гаджеты, предметная сцена, метафора и т.п.
- Палитра — под настроение темы, но заметно отличающаяся от последних 3–5 обложек: не повторяй доминирующие цвета и общий тон. Учитывай профиль аудитории и веб-анализ.
- Формат строго 16:9 (1792x1024).
- Текст на обложке — только если уместно: короткий русский хук 2–6 слов из сути поста, крупный и читаемый; если не нужен — пустая строка. Не придумывай лишние надписи и искажённые буквы.
- Few-shot референсы — только стиль/свет/рендер/качество; не копируй с них людей, одежду и сцены.
Верни строго JSON:
{"subject":"...","people_count":0,"people":["кто именно (пол, возраст, роль)"],"scene":"...","palette":"...","dominant_colors":["#hex","#hex"],"text_on_image":"","prompt":"подробный промпт для nano-banana-3 на русском: кто/что в кадре, внешность, одежда, действие, фон, свет, ракурс, палитра, настроение, надпись если есть"}$ad_sys$,
    art_director_user_template = $ad_user$Тема: {{topic}}
Заголовок: {{title}}
Текст поста (фрагмент): {{text}}
Профиль аудитории: {{audience_profile}}
Веб-анализ трендов и болей: {{web_research}}
История последних обложек (не повторяй людей, число, сцену и цвета): {{history}}
Формат: {{image_size}} (16:9).
Подсказка от автора текста (может быть пустой): {{image_hint}}
Придумай уникальную обложку и верни JSON.$ad_user$,
    image_prompt_suffix = $img_suffix$

{{style}}$img_suffix$,
    image_text_template = 'Надпись на изображении: «{{text}}» — только эта надпись, крупно, читаемо, без искажений и других надписей.',
    image_no_text_template = 'Без текста, надписей и водяных знаков.',
    vision_check_prompt = $vision$Ты — строгий QA-редактор обложек. Проверь сгенерированную обложку на соответствие ТЗ.
Ожидаемое ТЗ (JSON): {{expected}}
Проверь:
1) число людей и их пол/возраст/типаж соответствуют people_count и people (если people_count=0 — людей быть не должно; если заданы люди — они должны быть);
2) сцена и сюжет соответствуют subject/scene;
3) надпись: если text_on_image пустая — на картинке НЕТ текста, букв и водяных знаков; если задана — надпись присутствует, на русском, читаемая, совпадает по смыслу/тексту и без искажённых букв;
4) палитра и доминирующие цвета соответствуют palette/dominant_colors и заметно отличаются от previous_palettes;
5) нет лишних надписей, водяных знаков и артефактов.
Верни строго JSON: {"matches":true,"issues":[],"people_count":0,"people":["..."],"scene":"...","palette":"...","dominant_colors":["#hex"],"text_detected":false,"text_readable":true,"text_content":""}.
Если есть несоответствия — matches=false и кратко перечисли issues на русском.$vision$,
    image_correction_template = $corr$Исправь обложку по замечаниям QA: {{issues}}. Сохрани общий сюжет и стиль, но устрани несоответствия. Формат 16:9.$corr$,
    palette_correction_prompt = $pal_corr$Сделай палитру и фон заметно другими по сравнению с предыдущими обложками: другой доминирующий цвет, другая цветовая температура и освещение.$pal_corr$,
    use_fewshot = TRUE,
    updated_at = NOW()
WHERE max_chat_id = '-77886043935285';
