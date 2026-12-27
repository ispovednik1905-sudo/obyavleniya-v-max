FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    TZ=Europe/Moscow \
    NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/russian_trusted_root_ca.crt

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata fontconfig fonts-dejavu-core ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY infra/certs/russian_trusted_root_ca.pem /usr/local/share/ca-certificates/russian_trusted_root_ca.crt
RUN update-ca-certificates

COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json

RUN npm ci --omit=dev --workspace @max-ads/backend \
    && npm cache clean --force

COPY backend ./backend

RUN mkdir -p /data/media && chown node:node /data/media

USER node

EXPOSE 3000

CMD ["node", "backend/src/server.js"]