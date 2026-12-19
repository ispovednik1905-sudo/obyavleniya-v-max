# Деплой «Объявления в МАКС» на VPS

Production: `https://kilocloud.online` (VPS #532723, Ubuntu 24.04).
Соседний сервис «Такси Иван» (`taxi-max-backend.service`, `taxi_max`, `taxi-max.conf`,
`taxi-max-backup.timer`) не трогаем.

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

`A @ → 132.243.230.77`, `A www → 132.243.230.77` (при желании `AAAA`).
Проверка: `Resolve-DnsName kilocloud.online -Type A`.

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
sudo -u deploy mkdir -p data/media
# контейнер работает от пользователя node (uid 1000); владелец deploy обычно тоже 1000
id -u deploy
```

### 2.3. nginx и Let's Encrypt

Перед любым изменением nginx — бэкап:

```bash
sudo tar -czf /root/nginx-backup-$(date -u +%Y%m%dT%H%M%SZ).tar.gz /etc/nginx
```

Установить vhost и выпустить сертификат (сначала сертификат, потом reload,
иначе `nginx -t` упадёт из-за отсутствующих файлов):

```bash
sudo cp infra/nginx/kilocloud.online.conf /etc/nginx/sites-available/kilocloud.online.conf
sudo ln -sf /etc/nginx/sites-available/kilocloud.online.conf /etc/nginx/sites-enabled/kilocloud.online.conf

sudo certbot certonly --webroot -w /var/www/certbot \
  -d kilocloud.online -d www.kilocloud.online

sudo nginx -t && sudo systemctl reload nginx
```

`default_server` / `kilocloud.ru` не менять. ACME-челлендж обслуживается по HTTP
**до** редиректа на HTTPS.

### 2.4. `.env`

`.env` живёт только на сервере, не в git и не перезаписывается деплоем.
Минимальный production-набор:

```
NODE_ENV=production
POSTGRES_PASSWORD=<strong-password>
MAX_BOT_TOKEN=<token из business.max.ru>
MAX_BOT_USERNAME=<username бота>
PUBLISH_CHAT_ID=<chat_id канала>
MINI_APP_URL=https://kilocloud.online/
MAX_ALERT_CHAT_ID=
ADMIN_TOKEN=<openssl rand -hex 32>
SECRETS_KEY=<openssl rand -base64 32>
SECRETS_KEY_VERSION=1
CORS_ORIGINS=https://kilocloud.online
TRUST_PROXY=true
PRIVACY_VERSION=2026-12-01
SYNC_ENABLED=false
IMAGE_TAG=dev
```

`NODE_ENV=production` требует заполненных `MAX_BOT_TOKEN`, `MAX_BOT_USERNAME`, `PUBLISH_CHAT_ID`, `MINI_APP_URL`, `ADMIN_TOKEN`, `CORS_ORIGINS`; без них `api` завершится с ошибкой конфигурации. Для промежуточного инфраструктурного smoke до получения токенов допускается `NODE_ENV=staging` (dev-auth выключен, публикация недоступна).

Compose сам подставляет `DATABASE_URL`, `REDIS_URL`, `MEDIA_DIRECTORY`, `TZ`.
`POSTGRES_PASSWORD` должен быть URL-безопасным (латиница, цифры, `-`, `_`), потому что
он попадает в `DATABASE_URL`. Полный список переменных — `.env.example`.

### 2.5. Первый запуск

```bash
cd /opt/obyavleniya-max
sudo -u deploy docker compose build
sudo -u deploy docker compose up -d postgres redis
sudo -u deploy IMAGE_TAG=dev docker compose --profile tools run --rm migrate
sudo -u deploy IMAGE_TAG=dev docker compose up -d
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

Публичная часть ключа добавляется в `/home/deploy/.ssh/authorized_keys`.
После настройки ключей отключить вход root по паролю (`PasswordAuthentication no`,
`PermitRootLogin prohibit-password`) и ротировать старый root-пароль.

### 2.8. Превращение каталога в git-клон (перед включением CI)

Если код на сервер попал архивом, а не `git clone`, один раз выполните:

```bash
cd /opt/obyavleniya-max
sudo -u deploy git init
sudo -u deploy git remote add origin https://github.com/ispovednik1905-sudo/obyavleniya-v-max.git
sudo -u deploy git fetch origin
sudo -u deploy git checkout -f -B main origin/main
```

`.env` и `data/media` не затрагиваются (они в `.gitignore`). После этого
`deploy.yml` сможет делать `git pull --ff-only`. Требуется, чтобы коммит с
production-кодом уже был в `origin/main`.

## 4. Как идёт деплой

1. PR → `ci.yml`: lint, typecheck, миграции на `obyavleniya_test`, тесты, сборка фронта,
   артефакт `frontend-dist`.
2. Merge в `main` → `deploy.yml` (только при `DEPLOY_ENABLED == 'true'`):
   checkout `head_sha` CI-рана, скачивание `frontend-dist`, `rsync --delete` в
   `/var/www/obyavleniya-max`, затем по SSH:
   `git pull --ff-only` → `migrate` → `docker compose up -d --build` с `IMAGE_TAG=<sha>`.
3. Smoke: `https://kilocloud.online/api/ready`, до 60 секунд; ошибка — деплой красный.

Ошибка миграции останавливает деплой до перезапуска сервисов.

## 5. Защита `main`

Settings → Branches → Add branch protection rule для `main`:

- Require a pull request before merging.
- Require status checks to pass: `Lint, test and build` (job из `ci.yml`).
- Require branches to be up to date before merging.
- Do not allow bypassing (для владельца — по необходимости).
- Restrict direct pushes.

## 6. Откат

Backend (предыдущий успешный SHA):

```bash
cd /opt/obyavleniya-max
sudo -u deploy IMAGE_TAG=<prev-sha> docker compose up -d
```

Если образ удалён:

```bash
cd /opt/obyavleniya-max
sudo -u deploy git fetch --all
sudo -u deploy git checkout <prev-sha>
sudo -u deploy IMAGE_TAG=<prev-sha> docker compose up -d --build
sudo -u deploy git checkout main
```

Статика: перезапустить предыдущий успешный `deploy` run в GitHub Actions
(он развернёт `frontend-dist` из своего CI-рана).

БД: миграции аддитивные; при необходимости восстановить `pg_dump`:

```bash
gunzip -c /var/backups/obyavleniya-max/db-<timestamp>.sql.gz \
  | sudo -u deploy docker compose exec -T postgres psql -U ads_user -d obyavleniya_max
```

Хранить последние 5 тегов образов (`docker image prune` с фильтром по возрасту, не `-a`).

## 7. Миграции вручную

```bash
cd /opt/obyavleniya-max
sudo -u deploy IMAGE_TAG=<sha> docker compose --profile tools run --rm migrate
# dry-run:
sudo -u deploy docker compose run --rm migrate npm run migrate:dry -w backend
```

`MIGRATE_SKIP_CLEANUP=true` пропускает миграцию `009_cleanup_legacy_columns`.

## 8. Диагностика

```bash
cd /opt/obyavleniya-max
sudo -u deploy docker compose ps
sudo -u deploy docker compose logs -f --tail=200 api worker
sudo -u deploy docker compose exec postgres pg_isready -U ads_user -d obyavleniya_max
curl -fsS https://kilocloud.online/api/health
curl -fsS https://kilocloud.online/api/ready
sudo nginx -t
```

`UNABLE_TO_GET_ISSUER_CERT_LOCALLY` — проверить CA в образе и `NODE_EXTRA_CA_CERTS`
(раздел 2.6). `/api/ready` возвращает 503, если недоступны postgres/redis/медиа.