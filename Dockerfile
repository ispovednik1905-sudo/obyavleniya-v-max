FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    TZ=Europe/Moscow \
    NODE_EXTRA_CA_CERTS=/usr/local/share/ca-certificates/russian_trusted_root_ca.crt

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata fontconfig fonts-dejavu-core ffmpeg python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*

RUN pip3 install --break-system-packages --no-cache-dir \
      --index-url https://download.pytorch.org/whl/cpu \
      --extra-index-url https://pypi.org/simple \
      torch torchaudio \
    && pip3 install --break-system-packages --no-cache-dir faster-whisper soundfile omegaconf

ARG YT_DLP_VERSION=2026.12.12
RUN curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp_linux" -o /usr/local/bin/yt-dlp \
    && echo "57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a  /usr/local/bin/yt-dlp" | sha256sum -c - \
    && chmod +x /usr/local/bin/yt-dlp \
    && /usr/local/bin/yt-dlp --version

COPY infra/certs/russian_trusted_root_ca.pem /usr/local/share/ca-certificates/russian_trusted_root_ca.crt
RUN update-ca-certificates

COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json

RUN npm ci --omit=dev --workspace @max-ads/backend \
    && npm cache clean --force

COPY backend ./backend

RUN mkdir -p /data/media /app/models && chown node:node /data/media /app/models

ENV HF_HOME=/app/models/hf \
    TORCH_HOME=/app/models/torch \
    XDG_CACHE_HOME=/app/models/cache \
    WHISPER_MODEL_DIR=/app/models/whisper

USER node

EXPOSE 3000

CMD ["node", "backend/src/server.js"]