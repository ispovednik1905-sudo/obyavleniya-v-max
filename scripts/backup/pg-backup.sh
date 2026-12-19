#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/obyavleniya-max}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/obyavleniya-max}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
DB_NAME="${DB_NAME:-obyavleniya_max}"
DB_USER="${DB_USER:-ads_user}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

umask 077
install -d -m 0700 "${BACKUP_DIR}"

cd "${APP_DIR}"

db_tmp="${BACKUP_DIR}/db-${TIMESTAMP}.sql.gz.part"
db_final="${BACKUP_DIR}/db-${TIMESTAMP}.sql.gz"
media_tmp="${BACKUP_DIR}/media-${TIMESTAMP}.tar.gz.part"
media_final="${BACKUP_DIR}/media-${TIMESTAMP}.tar.gz"

cleanup() {
  rm -f "${db_tmp}" "${media_tmp}"
}
trap cleanup EXIT

echo "[backup] dumping ${DB_NAME} database"
docker compose exec -T postgres \
  pg_dump -U "${DB_USER}" -d "${DB_NAME}" --no-owner --clean --if-exists \
  | gzip -9 > "${db_tmp}"
mv "${db_tmp}" "${db_final}"

if [[ -d "${APP_DIR}/data/media" ]]; then
  echo "[backup] archiving media directory"
  tar -czf "${media_tmp}" -C "${APP_DIR}" data/media
  mv "${media_tmp}" "${media_final}"
else
  echo "[backup] media directory not found, skipping"
fi

echo "[backup] removing backups older than ${RETENTION_DAYS} days"
find "${BACKUP_DIR}" -maxdepth 1 -type f \
  \( -name 'db-*.sql.gz' -o -name 'media-*.tar.gz' \) \
  -mtime +"${RETENTION_DAYS}" -delete

echo "[backup] completed: ${db_final}"