#!/usr/bin/env bash
set -euo pipefail

APP_NAME="obyavleniya-max"
APP_DIR="/opt/${APP_NAME}"
WEB_DIR="/var/www/${APP_NAME}"
CERTBOT_WEBROOT="/var/www/certbot"
SWAP_FILE="/swapfile"
SWAP_SIZE="2G"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
CA_SOURCE="${APP_DIR}/infra/certs/russian_trusted_root_ca.pem"
CA_TARGET="/usr/local/share/ca-certificates/russian_trusted_root_ca.crt"

log() {
  printf '[bootstrap] %s\n' "$*"
}

fail() {
  printf '[bootstrap] ERROR: %s\n' "$*" >&2
  exit 1
}

[[ "${EUID}" -eq 0 ]] || fail "run this script as root"

export DEBIAN_FRONTEND=noninteractive

log "installing base packages"
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates \
  certbot \
  curl \
  docker.io \
  docker-compose-v2 \
  git \
  rsync \
  ufw

log "configuring 2G swap"
if ! swapon --show | grep -q "${SWAP_FILE}"; then
  if [[ ! -f "${SWAP_FILE}" ]]; then
    fallocate -l "${SWAP_SIZE}" "${SWAP_FILE}" || dd if=/dev/zero of="${SWAP_FILE}" bs=1M count=2048
    chmod 600 "${SWAP_FILE}"
    mkswap "${SWAP_FILE}"
  fi
  swapon "${SWAP_FILE}"
fi
if ! grep -q "^${SWAP_FILE}[[:space:]]" /etc/fstab; then
  printf '%s none swap sw 0 0\n' "${SWAP_FILE}" >> /etc/fstab
fi

log "ensuring deploy user and docker group"
if ! id -u "${DEPLOY_USER}" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "${DEPLOY_USER}"
fi
usermod -aG docker "${DEPLOY_USER}"
systemctl enable --now docker

log "creating application directories"
install -d -m 0755 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "${APP_DIR}"
install -d -m 0755 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "${WEB_DIR}"
install -d -m 0755 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "${CERTBOT_WEBROOT}"
install -d -m 0700 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "/home/${DEPLOY_USER}/.ssh"

if [[ -n "${DEPLOY_SSH_PUBKEY:-}" ]]; then
  AUTHORIZED_KEYS="/home/${DEPLOY_USER}/.ssh/authorized_keys"
  touch "${AUTHORIZED_KEYS}"
  chown "${DEPLOY_USER}:${DEPLOY_USER}" "${AUTHORIZED_KEYS}"
  chmod 600 "${AUTHORIZED_KEYS}"
  if ! grep -qxF "${DEPLOY_SSH_PUBKEY}" "${AUTHORIZED_KEYS}"; then
    printf '%s\n' "${DEPLOY_SSH_PUBKEY}" >> "${AUTHORIZED_KEYS}"
    log "added DEPLOY_SSH_PUBKEY to ${AUTHORIZED_KEYS}"
  fi
else
  log "DEPLOY_SSH_PUBKEY is not set; add the CI public key manually"
fi

log "configuring firewall (22/80/443)"
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

if [[ -f "${CA_SOURCE}" ]]; then
  log "installing Russian Trusted Root CA on the host"
  install -m 0644 "${CA_SOURCE}" "${CA_TARGET}"
  update-ca-certificates
else
  log "CA source not found at ${CA_SOURCE}; clone the repo first, then re-run"
fi

log "done"
log "next: clone the repository into ${APP_DIR}, create .env (chmod 600), install nginx vhost and issue the certificate"
log "after clone create media dir: install -d -m 0755 -o 1000 -g 1000 ${APP_DIR}/data/media"
log "this script never modifies taxi-max-backend, taxi_max or taxi-max.conf"
