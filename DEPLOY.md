# Деплой «Объявления в МАКС» на VPS

Целевой production-домен: `объявлениямакс.рф` (`xn--80abdmpndkhf6b8fzcf.xn--p1ai`).
Он подключается через `infra/nginx/app*.template`, `scripts/setup-domain.sh` и GitHub variable `APP_URL`
после настройки DNS. `kilocloud.online` отключён от приложения 20.12.2026.
VPS #532723, Ubuntu 24.04. Соседний сервис «Такси Иван» (`taxi-max-backend.service`, `taxi_max`,
`taxi-max.conf`, `taxi-max-backup.timer`) не трогаем.

## 1. Что где лежит

| Путь | Назначение |
|---|---|
| `/opt/obyavleniya-max` | git-клон репозитория, `docker-compose.yml`, `.env` (600), `data/media` |
| `/var/www/obyavleniya-max` | статика `frontend/dist` из CI (`rsync --delete`) |
| `/var/www/certbot` | webroot для ACME Let's Encrypt |
| `/var/backups/obyavleniya-max` | `pg_dump` + архив медиа, retention 14 дней |

Порты на хосте (только loopback): api `127.0.0.1:3001`, postgres `127.0.0.1:5433`,
redis `127.0.0.1:6380`. Наружу открыты только 22/80/443 (UFW + nginx).

## 2. Первый деплой

### 2.1. DNS

Для выбранного домена: `A @ → 132.243.230.77`, `A www → 132.243.230.77` (при желании `AAAA`).
Проверка: `Resolve-DnsName <APP_DOMAIN> -Type A`.

### 2.2. Базовая настройка сервера

```bash
sudo DEPLOY_SSH_PUBKEY="ssh-ed25519 AAAA... deploy@ci" bash scripts/vps-bootstrap.sh
```

Скрипт идемпотентен: swap 2G, пользователь `deploy` + группа `docker`, каталоги,
UFW 22/80/443, `docker.io` + `docker compose`, `certbot`, установка CA Минцифры на хост
(если репозиторий уже склонирован в `/opt/obyavleniya-max`).
Он **не** меняет nginx, `taxi-max-backend`, `taxi_max`, `taxi-max.conf`.

Затем клонировать репозиторий и создать `.env`:

```bash
sudo -u deploy git clone <repo-url> /opt/obyavleniya-max
cd /opt/obyavleniya-max
sudo -u deploy touch .env
sudo chmod 600 .env
# контейнер работает от пользователя node (uid/gid 1000) и пишет в этот каталог
sudo install -d -m 0755 -o 1000 -g 1000 /opt/obyavleniya-max/data/media
```

### 2.3. nginx и Let's Encrypt (новый домен)

`kilocloud.online` отключён: его vhost заменён заглушкой (444 / `ssl_reject_handshake`),
сертификат удалён. После настройки DNS (A/AAAA для apex и `www`) подключение выполняется одной командой:

```bash
sudo scripts/setup-domain.sh xn--80abdmpndkhf6b8fzcf.xn--p1ai
```

Скрипт делает бэкап nginx, поднимает HTTP-only vhost, выпускает Let's Encrypt
через webroot, включает полный TLS-vhost и перезагружает nginx. Ручной порядок:

```bash
APP_DOMAIN=xn--80abdmpndkhf6b8fzcf.xn--p1ai
sudo tar -czf /root/nginx-backup-$(date -u +%Y%m%dT%H%M%SZ).tar.gz /etc/nginx

# 1. HTTP-only: ACME-челлендж и редирект, без ssl_* директив
sed "s/__DOMAIN__/${APP_DOMAIN}/g" infra/nginx/app.http.conf.template \
  | sudo tee /etc/nginx/sites-available/obyavleniya-max.conf >/dev/null
sudo ln -sf /etc/nginx/sites-available/obyavleniya-max.conf /etc/nginx/sites-enabled/obyavleniya-max.conf
sudo nginx -t && sudo systemctl reload nginx

# 2. Выпуск сертификата через webroot (nginx уже отдаёт /.well-known/acme-challenge/)
sudo certbot certonly --webroot -w /var/www/certbot \
  -d "${APP_DOMAIN}" -d "www.${APP_DOMAIN}"

# 3. Полный vhost с TLS
sed "s/__DOMAIN__/${APP_DOMAIN}/g" infra/nginx/app.conf.template \
  | sudo tee /etc/nginx/sites-available/obyavleniya-max.conf >/dev/null
sudo nginx -t && sudo systemctl reload nginx
```

`default_server` / `kilocloud.ru` не менять. ACME-челлендж обслуживается по HTTP
**до** редиректа на HTTPS. Для продления достаточно `certbot renew` (webroot
`/var/www/certbot` уже доступен на 80 порту).

### 2.4. `.env`

`.env` живёт только на сервере, не в git и не перезаписывается деплоем.
Минимальный production-набор:

```
NODE_ENV=production
POSTGRES_PASSWORD=<strong-password>
MAX_BOT_TOKEN=<token из business.max.ru>
MAX_BOT_USERNAME=<username бота>
MAX_WEBHOOK_SECRET=<openssl rand -hex 24>
PUBLISH_CHAT_ID=<chat_id канала>
MINI_APP_URL=https://app.example/
MAX_ALERT_CHAT_ID=
ADMIN_TOKEN=<openssl rand -hex 32>
SECRETS_KEY=<openssl rand -base64 32>
SECRETS_KEY_VERSION=1
CORS_ORIGINS=https://app.example
TRUST_PROXY=1
PRIVACY_VERSION=2026-12-01
SYNC_ENABLED=false
VK_CLIENT_ID=<id VK ID-приложения>
VK_CLIENT_SECRET=<секрет VK ID-приложения>
VK_SERVICE_KEY=<сервисный ключ доступа VK ID-приложения>
VK_REDIRECT_URI=https://app.example/api/admin/vk/oauth/callback
IMAGE_TAG=dev
```

Для подключения сообществ VK через «Войти через VK ID» создайте **VK ID-приложение
типа «Веб-сайт»** (не мини-приложение: для mini_app VK не принимает кастомный
redirect URI) с доверенным redirect URI
`https://<APP_DOMAIN>/api/admin/vk/oauth/callback` и доступом `wall photos groups`.
OAuth идёт по VK ID OAuth 2.1 (`id.vk.ru/authorize` + PKCE, обмен кода и refresh
токенов через `id.vk.ru/oauth2/auth`); для конфиденциальных приложений нужен
`VK_SERVICE_KEY`. Access и refresh токены хранятся в `vk_groups` зашифрованными,
access-токен автоматически обновляется воркером до истечения часа.
После заполнения `VK_CLIENT_ID`, `VK_CLIENT_SECRET`, `VK_SERVICE_KEY`,
`VK_REDIRECT_URI` перезапустите `api`/`worker`, откройте
админку → «Кросспостинг MAX → VK» → «Войти через VK ID» и выберите сообщество.
Для активации публикации MAX → VK задайте `PUBLISH_CHAT_ID`, `SYNC_ENABLED=true`
и перезапустите сервисы.

Канал публикации MAX можно выбрать без правки `.env`: задайте `MAX_WEBHOOK_SECRET`,
перезапустите `api`/`worker`, в админке → «Сообщества VK» → «Подключить события MAX»
(бот подписывается на `https://<APP_DOMAIN>/api/max/webhook` дополнительной подпиской,
существующие подписки MAX не затрагиваются), добавьте бота в нужную группу или канал
как администратора и нажмите «Выбрать» у появившегося чата. Значение сохраняется в
`app_settings` и имеет приоритет над `PUBLISH_CHAT_ID` до нажатия «Сбросить».
После выбора канала для `NODE_ENV=production` всё равно заполните `PUBLISH_CHAT_ID`
в `.env` (он проверяется при старте) и перезапустите сервисы.

`NODE_ENV=production` требует заполненных `MAX_BOT_TOKEN`, `MAX_BOT_USERNAME`, `PUBLISH_CHAT_ID`, `MINI_APP_URL`, `ADMIN_TOKEN`, `CORS_ORIGINS`; без них `api` завершится с ошибкой конфигурации. Для промежуточного инфраструктурного smoke до получения токенов допускается `NODE_ENV=staging` (dev-auth выключен, публикация недоступна).

Compose сам подставляет `DATABASE_URL`, `REDIS_URL`, `MEDIA_DIRECTORY`, `TZ`.
`TRUST_PROXY=1` означает «доверять ровно одному прокси» (nginx на этом же хосте);
nginx перезаписывает `X-Forwarded-For` значением `$remote_addr`, поэтому клиент не может
подделать IP для rate limit и логов. `TRUST_PROXY=true` в production не использовать.
`POSTGRES_PASSWORD` должен быть URL-безопасным (латиница, цифры, `-`, `_`), потому что
он попадает в `DATABASE_URL`. Полный список переменных — `.env.example`.

### 2.5. Первый запуск

```bash
cd /opt/obyavleniya-max
sudo -u deploy docker compose build
sudo -u deploy docker compose up -d postgres redis
sudo -u deploy IMAGE_TAG=dev docker compose --profile tools run --rm migrate
sudo -u deploy IMAGE_TAG=dev docker compose up -d
for i in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3001/api/ready && break
  sleep 2
done
sudo -u deploy docker compose ps
curl -fsS http://127.0.0.1:3001/api/health
curl -fsS http://127.0.0.1:3001/api/ready
```

`docker compose build` нужен один раз, чтобы образ существовал до `migrate`
(в CI-деплое образы собираются командой `up -d --build`).
`migrate` включён в профиль `tools`, а зависимость `api`/`worker` от него помечена
`required: false`: миграции всегда запускаются отдельной командой до `up -d`.

### 2.6. Проверка TLS Минцифры

```bash
cd /opt/obyavleniya-max
sudo -u deploy bash -lc 'set -a; . ./.env; set +a; curl -fsS \
  --cacert /usr/local/share/ca-certificates/russian_trusted_root_ca.crt \
  -H "Authorization: $MAX_BOT_TOKEN" https://platform-api2.max.ru/me'

sudo -u deploy docker compose exec api \
  node -e "fetch('https://platform-api2.max.ru/me',{headers:{Authorization:process.env.MAX_BOT_TOKEN}}).then(r=>console.log(r.status))"
```

Ожидается `200`. Не использовать `NODE_TLS_REJECT_UNAUTHORIZED=0` и `curl -k`.

### 2.7. Бэкапы

```bash
sudo cp infra/systemd/obyavleniya-max-backup.service /etc/systemd/system/
sudo cp infra/systemd/obyavleniya-max-backup.timer /etc/systemd/system/
sudo chmod +x /opt/obyavleniya-max/scripts/backup/pg-backup.sh /opt/obyavleniya-max/scripts/vps-bootstrap.sh
sudo systemctl daemon-reload
sudo systemctl enable --now obyavleniya-max-backup.timer
sudo systemctl start obyavleniya-max-backup.service
sudo systemctl status obyavleniya-max-backup.timer
```

## 3. GitHub: секреты и переменные

Repository → Settings → Secrets and variables → Actions.

| Тип | Имя | Значение |
|---|---|---|
| Secret | `DEPLOY_SSH_KEY` | приватный ключ CI (ed25519, без passphrase) |
| Secret | `DEPLOY_HOST` | IP/хост VPS |
| Secret | `DEPLOY_USER` | `deploy` |
| Secret | `DEPLOY_KNOWN_HOSTS` | вывод `ssh-keyscan -H <host>` |
| Variable | `DEPLOY_ENABLED` | `true` — включить деплой; иначе job пропускается |
| Variable | `APP_URL` | `https://<домен>` — публичный smoke `/api/ready`; пусто — smoke пропускается |

Публичная часть ключа добавляется в `/home/deploy/.ssh/authorized_keys`.
После настройки ключей отключить вход root по паролю (`PasswordAuthentication no`,
`PermitRootLogin prohibit-password`) и ротировать старый root-пароль.

### 3.1. Превращение каталога в git-клон (перед включением CI)

Если код на сервер попал архивом, а не `git clone`, один раз выполните:

```bash
cd /opt/obyavleniya-max
sudo -u deploy git init
sudo -u deploy git remote add origin https://github.com/ispovednik1905-sudo/obyavleniya-v-max.git
sudo -u deploy git fetch origin
sudo -u deploy git checkout -f -B main origin/main
```

`.env` и `data/media` не затрагиваются (они в `.gitignore`). После этого
`deploy.yml` сможет делать `git fetch origin main`, проверять предка и
`git checkout -f <head_sha>`. Требуется, чтобы коммит с production-кодом уже был
в `origin/main`.

## 4. Как идёт деплой

1. PR → `ci.yml`: lint, typecheck, миграции на `obyavleniya_test`, тесты, сборка фронта,
   артефакт `frontend-dist`.
2. Merge в `main` → `deploy.yml` запускается только при одновременном выполнении:
   `workflow_run.conclusion == 'success'`, `workflow_run.event == 'push'`,
   `head_repository.full_name == github.repository`, `head_branch == 'main'`,
   `DEPLOY_ENABLED == 'true'`. Это защищает от деплоя fork/PR-коммитов.
3. Runner делает checkout `head_sha` того же CI-рана и скачивает его артефакт
   `frontend-dist`; статика пока не заливается.
4. По SSH на сервере:
   `git fetch origin main` → `git merge-base --is-ancestor <sha> origin/main`
   (деплой только предка `origin/main`) → `git checkout -f <sha>` →
   `docker compose build` (новый образ до остановки старого) →
   `docker compose stop api worker` → `migrate` → `docker compose up -d --build` →
   ожидание `http://127.0.0.1:3001/api/ready` до 60 секунд.
5. Только после успешного readiness — `rsync -az --delete frontend-dist/`
   в `/var/www/obyavleniya-max`.
6. Smoke: `${APP_URL}/api/ready` (если задана variable `APP_URL`), до 60 секунд; ошибка — деплой красный. Если `APP_URL` пуста, выполняется только локальный readiness на сервере.

Ошибка проверки предка или сборки останавливает деплой до остановки сервисов.
Ошибка миграции оставляет `api`/`worker` остановленными, а статику — не обновлённой:
сайт остаётся недоступным до ручного исправления или отката. Миграции аддитивные,
кроме `004` (PK webhook) и `009` (удаление legacy-колонок).

## 5. Защита `main`

Settings → Branches → Add branch protection rule для `main`:

- Require a pull request before merging.
- Require status checks to pass: job verify (см. ci.yml).
- Require branches to be up to date before merging.
- Do not allow bypassing (для владельца — по необходимости).
- Restrict direct pushes.

## 6. Откат

Backend (предыдущий успешный SHA, если образ ещё существует):

```bash
cd /opt/obyavleniya-max
sudo -u deploy IMAGE_TAG=<prev-sha> docker compose up -d
```

Если образ удалён:

```bash
cd /opt/obyavleniya-max
sudo -u deploy git fetch origin main
sudo -u deploy git checkout -f <prev-sha>
sudo -u deploy IMAGE_TAG=<prev-sha> docker compose up -d --build
```

Статика: перезапустить предыдущий успешный `deploy` run в GitHub Actions
(он развернёт `frontend-dist` из своего CI-рана).

### 6.1. Откат через миграцию 009

`009_cleanup_legacy_columns` удаляет legacy-колонки (`listings.category`,
`listings.subcategory`, `listings.username`, `first_name`, `photo_url`,
`image_tokens`, `media_assets.max_token`). Старый образ, собранный до `009`,
обращается к ним и после её применения работать не будет.

Поэтому откат на SHA, где `009` ещё не применена, требует восстановления БД
из `pg_dump`, сделанного до деплоя:

```bash
# 1. Остановить сервисы
cd /opt/obyavleniya-max
sudo -u deploy docker compose stop api worker

# 2. Восстановить дамп, снятый до миграции 009
gunzip -c /var/backups/obyavleniya-max/db-<timestamp>.sql.gz \
  | sudo -u deploy docker compose exec -T postgres psql -U ads_user -d obyavleniya_max

# 3. Поднять старый образ
sudo -u deploy git checkout -f <prev-sha>
sudo -u deploy IMAGE_TAG=<prev-sha> docker compose up -d --build
```

Если откат не нужен, `009` можно отложить: `MIGRATE_SKIP_CLEANUP=true` в окружении
команды `migrate` (см. раздел 7). Это оставляет БД совместимой со старыми образами.

Откат на образ до `004` (PK webhook) также требует восстановления схемы: вернуть PK
`(provider, provider_event_id)` вручную или восстановить `pg_dump`.

Хранить последние 5 тегов образов (`docker image prune` с фильтром по возрасту, не `-a`).

## 7. Миграции вручную

```bash
cd /opt/obyavleniya-max
sudo -u deploy IMAGE_TAG=<sha> docker compose --profile tools run --rm migrate
# dry-run:
sudo -u deploy docker compose run --rm migrate npm run migrate:dry -w backend
```

`MIGRATE_SKIP_CLEANUP=true` пропускает только `009_cleanup_legacy_columns`
(остальные миграции, включая `010_review_fixes`, применяются как обычно). Это нужно,
пока старый образ ещё может откатываться: `009` удаляет legacy-колонки. Пример:

```bash
sudo -u deploy IMAGE_TAG=<sha> docker compose --profile tools run --rm \
  -e MIGRATE_SKIP_CLEANUP=true migrate
```

После стабилизации запустить миграции без флага, чтобы `009` применилась.
Перед `009` обязательно снять `pg_dump` (бэкап-таймер или вручную).

## 8. Диагностика

```bash
cd /opt/obyavleniya-max
sudo -u deploy docker compose ps
sudo -u deploy docker compose logs -f --tail=200 api worker
sudo -u deploy docker compose exec postgres pg_isready -U ads_user -d obyavleniya_max
curl -fsS http://127.0.0.1:3001/api/health
curl -fsS http://127.0.0.1:3001/api/ready
curl -fsS "${APP_URL}/api/ready"   # если домен подключён
sudo nginx -t
```

`UNABLE_TO_GET_ISSUER_CERT_LOCALLY` — проверить CA в образе и `NODE_EXTRA_CA_CERTS`
(раздел 2.6). `/api/ready` возвращает 503, если недоступны postgres/redis/медиа.