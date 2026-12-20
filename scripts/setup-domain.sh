#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${1:?usage: setup-domain.sh <ascii-domain>}"
APP_DIR="${APP_DIR:-/opt/obyavleniya-max}"
SITE_AVAILABLE="/etc/nginx/sites-available/obyavleniya-max.conf"
SITE_ENABLED="/etc/nginx/sites-enabled/obyavleniya-max.conf"

if [[ "${EUID}" -ne 0 ]]; then
  echo "run as root" >&2
  exit 1
fi

cd "${APP_DIR}"
install -d -m 0755 /var/www/certbot
mkdir -p /root/nginx-backups
tar -czf "/root/nginx-backups/nginx-$(date -u +%Y%m%dT%H%M%SZ).tar.gz" /etc/nginx

tmp="$(mktemp)"
trap 'rm -f "${tmp}"' EXIT

sed "s/__DOMAIN__/${DOMAIN}/g" infra/nginx/app.http.conf.template > "${tmp}"
install -m 0644 "${tmp}" "${SITE_AVAILABLE}"
ln -sf "${SITE_AVAILABLE}" "${SITE_ENABLED}"
nginx -t
systemctl reload nginx

certbot certonly --webroot -w /var/www/certbot \
  -d "${DOMAIN}" -d "www.${DOMAIN}" \
  --non-interactive --agree-tos --keep-until-expiring

sed "s/__DOMAIN__/${DOMAIN}/g" infra/nginx/app.conf.template > "${tmp}"
install -m 0644 "${tmp}" "${SITE_AVAILABLE}"
nginx -t
systemctl reload nginx

echo "Domain enabled: https://${DOMAIN}"
echo "Next: set MINI_APP_URL=https://${DOMAIN}/ and CORS_ORIGINS=https://${DOMAIN} in .env,"
echo "add GitHub variable APP_URL=https://${DOMAIN}, and restart api/worker."
