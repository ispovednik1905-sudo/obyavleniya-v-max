-- 017_content_fewshot_refs: style reference images for nano-banana-3 covers and persisted image prompts.
ALTER TABLE content_channels ADD COLUMN IF NOT EXISTS use_fewshot BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE content_posts ADD COLUMN IF NOT EXISTS image_prompt TEXT NOT NULL DEFAULT '';

UPDATE content_channels
SET image_size = '1792x1024',
    use_fewshot = TRUE,
    image_style_prompt = 'Фотореалистичная яркая журнальная обложка: выразительная девушка в кадре, насыщенные цвета, естественный свет, высокая детализация, кинематографичная композиция. Стиль, палитра и настроение — как на приложенных референсах. Без текста и надписей.',
    image_prompt_template = '{{style}}
Сюжет: {{topic}}
{{image_prompt}}
Опирайся на стиль и композицию приложенных референсов. Без текста и надписей.',
    updated_at = NOW()
WHERE max_chat_id = '-77886043935285';
