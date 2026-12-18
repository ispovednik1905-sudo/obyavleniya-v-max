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

Не коммитьте `.env`, токены или ID каналов.

## API

- `GET /api/health`
- `GET /api/categories`
- `POST /api/upload`
- `POST /api/listings`
- `PATCH /api/listings/:id/sold` — отметить объявление проданным (только владелец);
- `GET /api/listings?category=&subcategory=&minPrice=&maxPrice=&search=&page=&limit=`
- `GET /api/sellers/:userId`

Клиент передаёт данные авторизации MAX в заголовке `X-Max-Init-Data`.
У объявлений есть отметка `is_sold`: владелец ставит её из своего профиля; отметка видна также в поиске.
