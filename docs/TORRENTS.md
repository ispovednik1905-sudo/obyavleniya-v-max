# Torrent sidecar (POC)

Отдельный profile `torrent` в `docker-compose.yml`:

- `qbittorrent` — Web UI/API на `127.0.0.1:8080`, файлы в `./data/torrents` (в контейнере `/downloads`), конфиг в `./data/qbittorrent`.
- `torapi` — поиск/RSS по RuTracker, Kinozal, RuTor и NoNameClub, API на `127.0.0.1:8444`, внутри compose `http://torapi:8443`.
- `prowlarr` — агрегатор трекеров с Torznab/API, Web UI на `127.0.0.1:9696`, конфиг в `./data/prowlarr`.
- `monitorrent` — опциональный мониторинг тем, Web UI на `127.0.0.1:6687`, SQLite в `./data/monitorrent`.
- `torrent-bridge` — опрашивает qBittorrent Web API, проверяет лимит размера, переносит завершённый файл в `./data/media/torrents` и ставит job `ingest_torrent` в heavy-очередь `obyavleniya-max-heavy`. При включённом `TORRENT_AUTO_FILL=1` сам ищет видео-торренты до 250 МБ с сидами не меньше `TORRENT_MIN_SEEDERS` по темам запланированных video-постов и добавляет их в qBittorrent, пока в `content_video_queue` не наберётся `TORRENT_QUEUE_TARGET` готовых видео.
- `compressor` (heavy worker) обрабатывает `ingest_torrent`: проверяет размер/путь, определяет MIME и при заданном `TORRENT_CHANNEL_ID` добавляет файл в `content_video_queue` со статусом `ready`.

## Поиск и скачивание через API приложения

Поиск вызывается из backend:

```http
GET /api/admin/content/torrents/search?q=<запрос>&limit=20
```

Возвращает объединённый список из TorAPI и Prowlarr: `source`, `provider`, `title`, `sizeBytes`, `seeders`, `leechers`, `category`, `date`, `magnet`, `torrentUrl`, `detailsUrl`, `hash`. Ошибки одного источника возвращаются в поле `errors`, второй источник продолжает работать.

Выбранная раздача ставится в qBittorrent после подтверждения:

```http
POST /api/admin/content/torrents/download
Content-Type: application/json

{ "source": "torapi", "provider": "RuTracker", "id": "123", "title": "..." }
```

или просто `{ "magnet": "magnet:?xt=urn:btih:..." }`. Для результата TorAPI без готового магнита backend сам добирает магнит по `provider` + `id`. Дальше qBittorrent скачивает файл, `torrent-bridge` переносит его в `/data/media/torrents` и ставит `ingest_torrent` в heavy-очередь.

## Настройка

1. Добавьте в `.env`:

```env
QBITTORRENT_USERNAME=admin
QBITTORRENT_PASSWORD=<пароль qBittorrent>
PROWLARR_API_KEY=<API Key из Prowlarr>
TORRENT_MAX_BYTES=262144000
TORRENT_LICENSE=unknown
QBITTORRENT_TAG=obyavleniya-max
TORRENT_POLL_INTERVAL_MS=30000
TORRENT_AUTO_FILL=1
TORRENT_QUEUE_TARGET=3
TORRENT_MIN_SEEDERS=5
TORRENT_AUTO_FILL_INTERVAL_MS=300000
TORRENT_AUTO_QUERIES=короткометражка,мультфильм
VIDEO_MAX_HEIGHT=360
VIDEO_QUEUE_TARGET=3
TORRENT_CHANNEL_ID=<id канала content_channels, например 1>
```

Опционально для TorAPI: `TORAPI_PROXY_ADDRESS`, `TORAPI_PROXY_PORT`, `TORAPI_PROXY_USERNAME`, `TORAPI_PROXY_PASSWORD`.

2. Соберите образ worker (его использует `torrent-bridge`) и поднимите profile:

```bash
docker compose build worker
docker compose --profile torrent up -d qbittorrent torapi prowlarr monitorrent torrent-bridge
```

`torrent-bridge` обрабатывает только торренты с тегом `QBITTORRENT_TAG` (по умолчанию `obyavleniya-max`): backend ставит этот тег при добавлении через API. Обычный deploy без profile `torrent` эти сервисы не запускает.

3. В qBittorrent (`http://127.0.0.1:8080`) смените пароль по умолчанию (временный пароль — в `docker compose logs qbittorrent`) и при необходимости установите search-плагины.

4. В Prowlarr (`http://127.0.0.1:9696`) добавьте индексаторы и скопируйте API Key в `PROWLARR_API_KEY`. Для qBittorrent-клиента и автозагрузки в Prowlarr можно указать `http://qbittorrent:8080`.

5. В monitorrent (`http://127.0.0.1:6687`) смените пароль `monitorrent`; при необходимости добавьте qBittorrent как клиент (`host: qbittorrent`, `port: 8080`) и разрешённые темы.

6. Проверьте логи и очередь:

```bash
docker compose logs -f torapi prowlarr torrent-bridge
docker compose exec -T redis redis-cli --scan --pattern 'bull:obyavleniya-max-heavy:*'
```

## Ограничения

- TorAPI и Prowlarr — неофициальные агрегаторы/скраперы; публичные трекеры могут быть недоступны без аккаунтов, Cloudflare/FlareSolverr и прокси. Решение о прокси/FlareSolverr принимается после POC.
- Прямые `.torrent`-ссылки RuTracker/Kinozal могут требовать учётку; магниты по ID работают без неё.
- По умолчанию `torapi` и `prowlarr` не содержат настроенных трекеров и поисковых плагинов.
- Поиск/скачивание идёт только после подтверждения администратора (`POST /torrents/download`); автоматической автозагрузки нет.
- Лимит размера — `TORRENT_MAX_BYTES` (по умолчанию 250 МБ), один файл на торрент переносится в heavy-очередь.
- Сервисы profile `torrent` не стартуют обычным деплоем; порты опубликованы только на `127.0.0.1`.

## Юридическое замечание

Используйте только контент, на который у вас есть права/лицензия. Подключение публичных трекеров и search-плагинов — ответственность владельца сервиса; перед включением проверьте условия источников и применимое законодательство.
