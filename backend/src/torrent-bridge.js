import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import {
  JOB_NAMES,
  createHeavyQueue,
  createRedisConnection,
} from './queue.js';
import {
  buildTorrentMagnet,
  isPathInside,
  isValidTorrentHash,
  parseTorrentMaxBytes,
  pickTorrentFile,
  resolveTorrentFilePath,
} from './torrent-utils.js';

const SEEN_KEY = 'torrent-bridge:seen';
const LOCK_TTL_SECONDS = 300;
const config = loadConfig();
const qbUrl = String(process.env.QBITTORRENT_URL || 'http://qbittorrent:8080').replace(/\/+$/, '');
const qbUsername = String(process.env.QBITTORRENT_USERNAME || 'admin');
const qbPassword = String(process.env.QBITTORRENT_PASSWORD || '');
const qbTag = String(process.env.QBITTORRENT_TAG || 'obyavleniya-max');
const downloadDir = path.resolve(process.env.TORRENT_DOWNLOAD_DIR || '/downloads');
const mediaDir = path.resolve(process.env.TORRENT_MEDIA_DIR || config.mediaDirectory || '/data/media');
const maxBytes = parseTorrentMaxBytes(process.env.TORRENT_MAX_BYTES);
const pollIntervalMs = Math.max(5000, Number(process.env.TORRENT_POLL_INTERVAL_MS) || 30000);
const license = String(process.env.TORRENT_LICENSE || 'unknown');

const redisConnection = createRedisConnection(config);
const queueConnection = createRedisConnection(config);
const heavyQueue = createHeavyQueue(queueConnection);
let cookie = '';
let stopping = false;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

async function qbRequest(pathname, options = {}) {
  return fetch(`${qbUrl}${pathname}`, {
    redirect: 'error',
    ...options,
    headers: {
      Referer: qbUrl,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(20000),
  });
}

async function qbLogin() {
  const body = new URLSearchParams({ username: qbUsername, password: qbPassword });
  const response = await fetch(`${qbUrl}/api/v2/auth/login`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: qbUrl },
    body,
    signal: AbortSignal.timeout(20000),
  });
  const text = await response.text();
  const normalized = text.trim();
  if (!response.ok || (normalized && normalized !== 'Ok.')) {
    throw new Error(`qBittorrent login failed: HTTP ${response.status} ${text.slice(0, 80)}`);
  }
  const setCookie = response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0];
  if (!cookie) throw new Error('qBittorrent login returned no session cookie');
}

async function qbJson(pathname) {
  if (!cookie) await qbLogin();
  let response = await qbRequest(pathname);
  if (response.status === 403) {
    cookie = '';
    await qbLogin();
    response = await qbRequest(pathname);
  }
  if (!response.ok) throw new Error(`qBittorrent ${pathname} failed: HTTP ${response.status}`);
  return response.json();
}

async function qbDelete(hash) {
  const body = new URLSearchParams({ hashes: hash, deleteFiles: 'true' });
  const response = await qbRequest('/api/v2/torrents/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) throw new Error(`qBittorrent delete failed: HTTP ${response.status}`);
}

async function moveFile(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    const temp = `${destination}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fs.copyFile(source, temp);
      await fs.rename(temp, destination);
    } catch (copyError) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw copyError;
    }
    await fs.rm(source, { force: true });
  }
}

async function skipTorrent(hash, reason, ...details) {
  await redisConnection.sadd(SEEN_KEY, hash);
  log(reason, hash.slice(0, 12), ...details);
  await qbDelete(hash).catch((error) => log('DELETE_ERR', hash.slice(0, 12), error?.message || error));
}

async function removeFinishedJob(jobId) {
  const existing = await heavyQueue.getJob(jobId);
  if (!existing) return;
  const state = await existing.getState();
  if (state === 'completed' || state === 'failed') await existing.remove().catch(() => {});
}

async function processTorrentLocked(torrent, hash) {
  const totalSize = Number(torrent?.size) || 0;
  if (totalSize <= 0 || totalSize > maxBytes) {
    await skipTorrent(hash, 'SKIP_SIZE', totalSize, 'max', maxBytes);
    return;
  }
  const files = await qbJson(`/api/v2/torrents/files?hash=${encodeURIComponent(hash)}`);
  const selected = pickTorrentFile(files, { maxBytes });
  if (!selected) {
    await skipTorrent(hash, 'SKIP_NO_FILE', torrent?.name || '');
    return;
  }
  const sourcePath = resolveTorrentFilePath({
    contentPath: torrent?.content_path,
    file: selected,
    downloadDir,
  });
  const safeName = `${hash}-${path.basename(selected.name).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const destination = path.join(mediaDir, 'torrents', safeName);
  let exists = false;
  try {
    const stat = await fs.lstat(destination);
    exists = stat.isFile() && !stat.isSymbolicLink() && stat.size <= maxBytes;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (!exists) {
    if (!sourcePath || !isPathInside(downloadDir, sourcePath)) {
      await skipTorrent(hash, 'SKIP_PATH', sourcePath || 'empty');
      return;
    }
    const realDownloadDir = await fs.realpath(downloadDir).catch(() => '');
    const realSourcePath = await fs.realpath(sourcePath).catch(() => '');
    if (!realDownloadDir || !realSourcePath || !isPathInside(realDownloadDir, realSourcePath)) {
      await skipTorrent(hash, 'SKIP_PATH', sourcePath);
      return;
    }
    const stat = await fs.lstat(realSourcePath).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
      await skipTorrent(hash, 'SKIP_STAT', stat?.size || 0);
      return;
    }
    await moveFile(realSourcePath, destination);
  }
  const stat = await fs.stat(destination);
  const jobId = `torrent-${hash}`;
  await removeFinishedJob(jobId);
  await heavyQueue.add(
    JOB_NAMES.ingestTorrent,
    {
      hash,
      name: String(torrent?.name || selected.name),
      fileName: path.basename(selected.name),
      path: destination,
      size: stat.size,
      magnet: buildTorrentMagnet(hash),
      license,
    },
    {
      jobId,
      attempts: 2,
      backoff: { type: 'fixed', delay: 10000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    }
  );
  await redisConnection.sadd(SEEN_KEY, hash);
  await qbDelete(hash).catch((error) => log('DELETE_ERR', hash.slice(0, 12), error?.message || error));
  log('ENQUEUED', hash.slice(0, 12), selected.name, stat.size);
}

async function processTorrent(torrent) {
  const hash = String(torrent?.hash || '').toLowerCase();
  if (!hash || !isValidTorrentHash(hash)) return;
  const tags = String(torrent?.tags || '').split(',').map((tag) => tag.trim().toLowerCase());
  if (!tags.includes(qbTag.toLowerCase())) return;
  if (await redisConnection.sismember(SEEN_KEY, hash)) return;
  const lockKey = `torrent-bridge:lock:${hash}`;
  const acquired = await redisConnection.set(lockKey, '1', 'NX', 'EX', LOCK_TTL_SECONDS);
  if (!acquired) return;
  try {
    if (await redisConnection.sismember(SEEN_KEY, hash)) return;
    await processTorrentLocked(torrent, hash);
  } finally {
    await redisConnection.del(lockKey).catch(() => {});
  }
}

async function tick() {
  const torrents = await qbJson(
    `/api/v2/torrents/info?filter=completed&tag=${encodeURIComponent(qbTag)}`
  );
  const list = Array.isArray(torrents) ? torrents : [];
  for (const torrent of list) {
    if (stopping) return;
    try {
      await processTorrent(torrent);
    } catch (error) {
      log('TORRENT_ERR', String(torrent?.hash || '').slice(0, 12), error?.message || error);
    }
  }
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log('Bridge stopping', signal);
  await heavyQueue.close().catch(() => {});
  await queueConnection.quit().catch(() => {});
  await redisConnection.quit().catch(() => {});
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

log('Torrent bridge started', { qbUrl, downloadDir, mediaDir, maxBytes, pollIntervalMs, qbTag });
while (!stopping) {
  try {
    await tick();
  } catch (error) {
    log('TICK_ERR', error?.message || error);
  }
  await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
}
