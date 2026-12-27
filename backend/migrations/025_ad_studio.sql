-- 025_ad_studio: advertiser directory, legal/erid/category fields, video media, extended schedule and example templates.

CREATE TABLE IF NOT EXISTS advertisers (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'legal' CHECK (type IN ('legal', 'ip', 'self_employed')),
  name TEXT NOT NULL DEFAULT '',
  inn TEXT NOT NULL DEFAULT '',
  ogrn TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO advertisers (type, name, inn, ogrn, site, address)
SELECT 'legal', 'ООО «МСК»', '2458015108', '', 'https://vk.ru/semeynykluch', ''
WHERE NOT EXISTS (SELECT 1 FROM advertisers);

ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS advertiser_id BIGINT REFERENCES advertisers(id) ON DELETE SET NULL;
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'goods';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS subcategory TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS erid TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS disclaimers TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS license_info TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS registration_info TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS offer_conditions TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_templates ADD COLUMN IF NOT EXISTS partner_material BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS advertiser_id BIGINT REFERENCES advertisers(id) ON DELETE SET NULL;
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'goods';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS subcategory TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS erid TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS disclaimers TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS license_info TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS registration_info TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS offer_conditions TEXT NOT NULL DEFAULT '';
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS partner_material BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ad_schedules ADD COLUMN IF NOT EXISTS pin_until TIMESTAMPTZ;

UPDATE ad_templates
SET
  advertiser_id = (SELECT id FROM advertisers ORDER BY id LIMIT 1),
  category = 'real_estate',
  subcategory = 'land',
  erid = CASE WHEN erid = '' THEN '2Vtzqvdwkqn' ELSE erid END,
  offer_conditions = CASE
    WHEN offer_conditions = '' THEN $cond$Ипотека: банк-партнёр уточняется; полные условия и ПСК — в разделе ипотеки на сайте банка.
Изучите все условия кредита (займа). Оценивайте свои финансовые возможности и риски.$cond$
    ELSE offer_conditions
  END,
  text = replace(text, '— возможна ипотека без первоначального взноса.', '— возможна ипотека.'),
  updated_at = NOW()
WHERE name = 'Участки в ДНТ «Шарье»';

INSERT INTO ad_templates (name, text, links_text, legal_text, media, advertiser_id, category, subcategory, erid, disclaimers, license_info, registration_info, offer_conditions, partner_material)
SELECT
  $name$Курс/вебинар по практическому ИИ$name$,
  $text$Вебинар «AI-агент для отдела продаж за 90 минут» — без кода и лишней теории.

Что разберём:
— где AI-агент реально экономит часы;
— как считать стоимость токенов;
— готовый шаблон промпта и чек-лист запуска.

Когда: [дата], [время] (МСК).
Формат: онлайн + запись.
Стоимость: [цена] ₽. Количество мест ограничено.

Регистрация: https://example.com/registration
Программа: https://example.com/program$text$,
  $links$Регистрация: https://example.com/registration
Программа: https://example.com/program$links$,
  '',
  '[]'::jsonb,
  (SELECT id FROM advertisers ORDER BY id LIMIT 1),
  'education',
  'course',
  '',
  'Результат зависит от вашей практики; гарантия трудоустройства не предоставляется.',
  $lic$Лицензия на образовательную деятельность: № ___ от ___ (если требуется для программы)$lic$,
  '',
  '',
  FALSE
WHERE NOT EXISTS (SELECT 1 FROM ad_templates WHERE name = 'Курс/вебинар по практическому ИИ');

INSERT INTO ad_templates (name, text, links_text, legal_text, media, advertiser_id, category, subcategory, erid, disclaimers, license_info, registration_info, offer_conditions, partner_material)
SELECT
  $name$AI-бот для отдела продаж$name$,
  $text$AI-бот для отдела продаж: отвечает клиентам 24/7 и передаёт менеджеру готовые заявки.

Что умеет:
— отвечает на частые вопросы;
— квалифицирует лида;
— напоминает о следующем шаге;
— собирает аналитику по диалогам.

Покажем демо на ваших сценариях и рассчитаем стоимость до старта.
Напишите «ДЕМО» в личные сообщения или оставьте заявку: https://example.com/demo
Политика обработки персональных данных: https://example.com/privacy$text$,
  $links$Демо: https://example.com/demo
Политика ПД: https://example.com/privacy$links$,
  '',
  '[]'::jsonb,
  (SELECT id FROM advertisers ORDER BY id LIMIT 1),
  'it',
  'bot',
  '',
  '',
  '',
  '',
  '',
  FALSE
WHERE NOT EXISTS (SELECT 1 FROM ad_templates WHERE name = 'AI-бот для отдела продаж');

INSERT INTO ad_templates (name, text, links_text, legal_text, media, advertiser_id, category, subcategory, erid, disclaimers, license_info, registration_info, offer_conditions, partner_material)
SELECT
  $name$Партнёрская подборка / промокод$name$,
  $text$5 сервисов для работы с AI-ассистентами: подборка редакции.

В подборке:
— конструктор ботов без кода;
— приём платежей;
— GPU-хостинг;
— шаблоны промптов;
— аналитика расходов на токены.

Промокод [ПРОМОКОД] даёт скидку [XX]% на первый месяц.
Срок акции: с [дата] по [дата].
Организатор и правила акции: https://example.com/promo-rules
Ссылки на сервисы: https://example.com/promo$text$,
  $links$Подборка: https://example.com/promo
Правила акции: https://example.com/promo-rules$links$,
  '',
  '[]'::jsonb,
  (SELECT id FROM advertisers ORDER BY id LIMIT 1),
  'partner',
  'promo',
  '',
  '',
  '',
  '',
  $cond$Срок акции: с [дата] по [дата]. Организатор и правила акции: https://example.com/promo-rules$cond$,
  TRUE
WHERE NOT EXISTS (SELECT 1 FROM ad_templates WHERE name = 'Партнёрская подборка / промокод');
