# Объявления в МАКС

Production-версия Mini App для размещения и поиска объявлений: React/Vite, Fastify, PostgreSQL, Redis, BullMQ, публикация в MAX и синхронизация с VK.

## Возможности

- размещение объявления с телефоном и согласием на публикацию (152-ФЗ);
- до 10 фотографий: потоковая загрузка, `sharp` (≤ 2000 px, без EXIF), magic bytes;
- категории и подкатегории из БД, редактируются в админке без деплоя;
- асинхронная публикация через outbox: `POST /api/listings` → `202`, пост создаёт воркер;
- авто-модерация по правилам (term/regex/category), очередь ручной проверки;
- роли MAX (`admin`, `moderator`) + аварийный `ADMIN_TOKEN`;
- несколько сообществ VK с шифрованием токенов (AES-256-GCM);
- «Продано» правит пост MAX, VK — best-effort;
- демо-режим GitHub Pages без backend.

## Структура

```text
backend/   Fastify API, воркер, миграции, тесты
frontend/  React/Vite Mini App, i18n (ru.ts)
infra/     nginx, CA Минцифры, postgres init, systemd backup
scripts/   bootstrap VPS и бэкап
docs/      legal-документы
```

## Локальная разработка

Требуются Node.js 22+, PostgreSQL 16+ и Redis.

```bash
cp .env.example .env
# поправьте DATABASE_URL/REDIS_URL под локальные порты, задайте POSTGRES_PASSWORD и SECRETS_KEY
npm ci
npm run db:migrate
npm run dev        # api + worker + frontend
```

Frontend: `http://localhost:5173`, API: `http://localhost:3000`. Для локального входа без MAX задайте `ALLOW_DEV_AUTH=true` (только вне production).

## Тесты и проверки

```bash
npm run lint
npm run typecheck
npm test              # unit + integration (нужен TEST_DATABASE_URL)
npm run test:coverage
npm run build -w frontend
```

Интеграционные тесты пропускаются, если `TEST_DATABASE_URL` не задан. В CI поднимается `postgres:16`, миграции применяются до тестов.

## Миграции

Версионированные SQL-файлы в `backend/migrations/`, учёт в `schema_migrations`.

```bash
npm run db:migrate
npm run db:migrate:dry
```

`009_cleanup_legacy_columns` удаляет устаревшие колонки; при необходимости отложите её через `MIGRATE_SKIP_CLEANUP=true`.

## API (основное)

- `GET /api/health`, `GET /api/ready`
- `GET /api/public-config`, `GET /api/categories`
- `GET /api/listings`, `GET /api/listings/:id`, `GET /api/sellers/:userId`
- `GET /api/media/:assetId`
- `POST /api/upload` (auth MAX, 1 файл ≤ 10 МБ)
- `POST /api/listings` (auth, `clientRequestId` идемпотентен)
- `PATCH /api/listings/:id/sold`, `GET /api/listings/:id/status`
- `POST /api/webhook/vk`
- `GET/POST/PATCH/DELETE /api/sync-rules`, `GET /api/sync-logs`
- `GET/POST/PATCH/DELETE /api/admin/categories|vk-groups|moderation-rules|users`
- `GET /api/moderation/queue`, `POST /api/moderation/:id/approve|reject|hide`
- `GET /api/admin/me`, `GET /api/admin/actions`

Ошибки возвращаются как `{ code, message }`; русские тексты живут только в `frontend/src/i18n/ru.ts`.

## Администрирование

1. Откройте Mini App, запомните свой MAX ID (виден в админке).
2. Добавьте первого администратора под `ADMIN_TOKEN`:
   `POST /api/admin/users {"maxUserId":"<id>","role":"admin"}`.
3. Дальше админка доступна по `X-Max-Init-Data`; `ADMIN_TOKEN` остаётся break-glass и ограничен 10 неудачными попытками в минуту на IP.

Сообщества VK добавляются в админке: токен и callback-секрет шифруются `SECRETS_KEY`, confirmation code хранится открыто. Для подключения через **«Войти через VK ID»** задайте `VK_CLIENT_ID`, `VK_CLIENT_SECRET`, `VK_SERVICE_KEY` и `VK_REDIRECT_URI` (`https://<домен>/api/admin/vk/oauth/callback`) для VK ID-приложения типа «Веб-сайт»: кнопка в админке запустит VK ID OAuth 2.1 с PKCE (`id.vk.ru`), покажет сообщества, где вы администратор/редактор, сохранит токены зашифрованными и создаст правило `MAX → VK` для `PUBLISH_CHAT_ID`.

Канал публикации MAX определяется автоматически: при `MAX_WEBHOOK_SECRET` админка подписывает бота на `POST /api/max/webhook` дополнительной подпиской MAX, сохраняет `chat_id` из событий (`bot_added` и др.) и `initData`, а выбранный чат хранится в `app_settings` с приоритетом над `PUBLISH_CHAT_ID`.

## Деплой

Production-домен: `объявлениямакс.рф` (`xn--80abdmpndkhf6b8fzcf.xn--p1ai`). Он подключается через `infra/nginx/app*.template`, `scripts/setup-domain.sh` и GitHub variable `APP_URL` после настройки DNS; `kilocloud.online` отключён от приложения 20.12.2026. Пошаговый runbook, переменные и откат — в [DEPLOY.md](DEPLOY.md), безопасность и ротация — в [SECURITY.md](SECURITY.md).

Исходящие вызовы `platform-api2.max.ru` требуют Russian Trusted Root CA: сертификат ставится в образы и на хост, Node использует `NODE_EXTRA_CA_CERTS`. Не отключайте проверку TLS (`NODE_TLS_REJECT_UNAUTHORIZED=0`, `curl -k`).

## Документы

- `docs/legal/privacy-policy.md` — политика обработки ПД;
- `docs/legal/phone-consent.md` — согласие на публикацию телефона;
- `docs/legal/listing-rules.md` — правила площадки;
- `docs/legal/rkn-notification.md` — уведомление РКН;
- `docs/legal/owner-requisites-template.md` — реквизиты владельца.

Документы требуют финальной проверки юристом.