# Объявления в МАКС

Mini App для размещения и поиска объявлений с backend на Fastify и интерфейсом на React/Vite.

## Возможности

- автоматическая публикация объявления после отправки формы;
- до 10 изображений;
- иерархические категории и подкатегории;
- поиск по категории, цене и тексту;
- профиль продавца с его объявлениями;
- цена в рублях или статус «Бесплатно»;
- нижняя навигация: Поиск, Создать, Профиль.

## Структура

```text
backend/  API, PostgreSQL, адаптеры загрузки и публикации в MAX
frontend/ React/Vite Mini App
```

## Быстрый запуск

Требуются Node.js 20+, npm и PostgreSQL 15+.

```bash
cp .env.example .env
npm install
npm run db:migrate
npm run dev
```

Frontend будет доступен на `http://localhost:5173`, API — на `http://localhost:3000`.

Для продакшена:

```bash
npm run build
```

## Публичное демо

При отправке изменений в `main` GitHub Actions публикует frontend на GitHub Pages:
`https://ispovednik1905-sudo.github.io/obyavleniya-v-max/`.

Это демонстрационный режим без backend и без публикации в MAX. Начальное объявление показывается для примера; созданные объявления и отметки «Продано» сохраняются только в `localStorage` браузера. Для реальной публикации запустите backend и PostgreSQL по настройкам ниже.

## Переменные окружения

- `DATABASE_URL` — строка подключения PostgreSQL;
- `MAX_BOT_TOKEN` — токен бота;
- `MAX_BOT_USERNAME` — username бота для кнопки `open_app`;
- `PUBLISH_CHAT_ID` — ID канала или чата;
- `MINI_APP_URL` — публичный URL Mini App;
- `MAX_UPLOAD_URL` — endpoint подготовки загрузки изображений;
- `MAX_MESSAGES_URL` — endpoint отправки сообщений;
- `MAX_API_AUTH_SCHEME` — необязательная схема заголовка авторизации;
- `VITE_API_URL` — базовый URL backend для frontend.
- `ADMIN_TOKEN` — длинный секрет администратора для вкладки синхронизации;
- `REDIS_URL` — Redis для очереди BullMQ;
- `SYNC_ENABLED` — включить обработчики синхронизации (`true` только после настройки всех credential);
- `MEDIA_DIRECTORY` — постоянная директория исходных загруженных изображений;
- `VK_ACCESS_TOKEN` — пользовательский VK access token с правами публикации на стене и загрузки фото;
- `VK_SERVICE_KEY` — необязательный ключ приложения, если позже понадобится читать стену через VK API;
- `VK_API_VERSION` — версия VK API (по умолчанию `5.199`);
- `VK_API_URL` — адрес VK API (по умолчанию `https://api.vk.com/method`);
- `VK_CONFIRMATION_CODE` и `VK_CALLBACK_SECRET` — подтверждение и секрет VK Callback API.
- `MAX_ALERT_CHAT_ID` — чат администратора, куда отправляются уведомления о 403/429.

Не коммитьте `.env`, токены или ID каналов.
Сгенерируйте `ADMIN_TOKEN` случайным значением (например, `openssl rand -hex 32`). В production включайте `SYNC_ENABLED=true` только после настройки PostgreSQL, Redis и секретов VK/MAX.

## API

- `GET /api/health`
- `GET /api/categories`
- `POST /api/upload`
- `POST /api/listings`
- `PATCH /api/listings/:id/sold` — отметить объявление проданным (только владелец);
- `GET /api/listings?category=&subcategory=&minPrice=&maxPrice=&search=&page=&limit=`
- `GET /api/sellers/:userId`
- `GET/POST /api/sync-rules` — список и создание правил (Bearer `ADMIN_TOKEN`);
- `PATCH/DELETE /api/sync-rules/:id` — изменение и удаление правила (Bearer `ADMIN_TOKEN`);
- `GET /api/sync-logs` — последние 100 операций (Bearer `ADMIN_TOKEN`);
- `POST /webhook/vk` — VK Callback API; confirmation возвращает `VK_CONFIRMATION_CODE`.

Клиент передаёт данные авторизации MAX в заголовке `X-Max-Init-Data`.
У объявлений есть отметка `is_sold`: владелец ставит её из своего профиля; отметка видна также в поиске.

## Синхронизация MAX ↔ VK

1. Запустите Redis и выполните `npm run db:migrate`.
2. Заполните серверный `.env`; `SYNC_ENABLED=true` проверяет наличие обязательных секретов при запуске.
3. В Mini App откройте «Синхронизация», введите `ADMIN_TOKEN` и создайте правило по паре ID MAX-чата и VK-сообщества. Выберите направление и хэштег (по умолчанию `#объявление`).
4. В настройках Callback API сообщества VK укажите публичный HTTPS URL backend `/webhook/vk`, введите confirmation code и secret, включите событие `wall_post_new`.
5. MAX→VK публикует только объявления Mini App, для которых настроено подходящее правило. Исходные фото сохраняются в `MEDIA_DIRECTORY` и используются при загрузке в VK.
6. VK→MAX пересылает записи Callback API только при совпадении хэштега и направления правила. Пары публикаций, Callback `event_id`, журнал, повторы очереди и ограничения частоты обрабатываются backend.

Воркер обрабатывает задачи последовательно: публикации в VK разделены интервалом не менее секунды, а публикации в MAX — интервалом не менее 500 мс для каждого чата. Ограничители также учитывают исходную публикацию объявления и уведомления, а не только пересылки синхронизации. Вкладка GitHub Pages остаётся демонстрацией и не подключена к Redis/backend, поэтому реальная синхронизация возможна только на развернутой серверной версии по HTTPS.

Контракты внешних API должны быть проверены на используемых аккаунтах/версиях VK и MAX перед production-включением. Документационные сайты платформ были недоступны из среды разработки при добавлении адаптеров; production end-to-end проверка требует настоящих credentials и групп.
