import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { fetchNewsItems } from './content/news.js';
import { isQuietHours } from './quiet-hours.js';
import { downloadTorrent, searchTorrents } from './torrent-search.js';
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
const AUTO_SEEN_KEY = 'torrent-bridge:auto-seen';
const LOCK_TTL_SECONDS = 300;
const config = loadConfig();
const pool = createPool(config);
const qbUrl = String(process.env.QBITTORRENT_URL || 'http://qbittorrent:8080').replace(/\/+$/, '');
const qbUsername = String(process.env.QBITTORRENT_USERNAME || 'admin');
const qbPassword = String(process.env.QBITTORRENT_PASSWORD || '');
const qbTag = String(process.env.QBITTORRENT_TAG || 'obyavleniya-max');
const downloadDir = path.resolve(process.env.TORRENT_DOWNLOAD_DIR || '/downloads');
const mediaDir = path.resolve(process.env.TORRENT_MEDIA_DIR || config.mediaDirectory || '/data/media');
const maxBytes = parseTorrentMaxBytes(process.env.TORRENT_MAX_BYTES);
const pollIntervalMs = Math.max(5000, Number(process.env.TORRENT_POLL_INTERVAL_MS) || 30000);
const license = String(process.env.TORRENT_LICENSE || 'unknown');
const autoFillEnabled = String(process.env.TORRENT_AUTO_FILL || '1') !== '0';
const queueTarget = Math.max(1, Number(process.env.TORRENT_QUEUE_TARGET) || 3);
const minSeeders = Math.max(1, Number(process.env.TORRENT_MIN_SEEDERS) || 5);
const autoFillIntervalMs = Math.max(60000, Number(process.env.TORRENT_AUTO_FILL_INTERVAL_MS) || 300000);
const autoFillChannelId = Number(process.env.TORRENT_CHANNEL_ID || 0);
const autoFillFallbackQueries = String(process.env.TORRENT_AUTO_QUERIES || '')
  .split(/[\n,;]+/)
  .map((query) => query.trim())
  .filter(Boolean);

const redisConnection = createRedisConnection(config);
const queueConnection = createRedisConnection(config);
const heavyQueue = createHeavyQueue(queueConnection);
let cookie = '';
let stopping = false;
let lastAutoFillAt = 0;
let pausedForDay = false;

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

async function qbSetTaggedState(action) {
  const torrents = await qbJson(`/api/v2/torrents/info?tag=${encodeURIComponent(qbTag)}`);
  const hashes = (Array.isArray(torrents) ? torrents : []).map((item) => item.hash).filter(Boolean);
  if (!hashes.length) return;
  const body = new URLSearchParams({ hashes: hashes.join('|') });
  const response = await qbRequest(`/api/v2/torrents/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) throw new Error(`qBittorrent ${action} failed: HTTP ${response.status}`);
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

function isVideoTorrentResult(item) {
  const text = `${item?.title || ''} ${item?.category || ''}`.toLowerCase();
  const videoMarker = /(видео|фильм|сериал|кино|мульт|клип|док|video|movie|tv|hd|web|bdrip|hdr|1080|720|480|360|mp4|mkv|avi|mov|трейлер|обзор)/;
  const excluded = /(музык|песн|альбом|mp3|flac|книг|pdf|epub|игр|софт|программ|repack)/;
  return videoMarker.test(text) && !excluded.test(text);
}

async function countReadyVideos() {
  if (!autoFillChannelId) return 0;
  const result = await pool.query(
    "SELECT COUNT(*)::int AS count FROM content_video_queue WHERE channel_id = $1 AND status = 'ready'",
    [autoFillChannelId]
  );
  return Number(result.rows[0]?.count) || 0;
}

async function loadVideoTopics(limit = 8) {
  if (!autoFillChannelId) return [];
  const result = await pool.query(
    `SELECT topic FROM content_posts
     WHERE channel_id = $1 AND ctype = 'video' AND status = 'planned'
       AND btrim(coalesce(topic, '')) <> ''
     ORDER BY publish_at ASC NULLS LAST, id ASC
     LIMIT $2`,
    [autoFillChannelId, limit]
  );
  return result.rows.map((row) => String(row.topic || '').trim()).filter(Boolean);
}

async function autoFillTorrents() {
  if (!autoFillEnabled || !autoFillChannelId || !isQuietHours()) return;
  const ready = await countReadyVideos();
  if (ready >= queueTarget) return;
  const needed = queueTarget - ready;
  const topics = await loadVideoTopics(Math.max(needed + 2, 5));
  let newsQueries = [];
  try {
    const news = await fetchNewsItems({ limit: 8 });
    newsQueries = news.slice(0, 3).map((item) => item.title);
  } catch (error) {
    log('AUTO_NEWS_ERR', error?.message || error);
  }
  const queries = [...new Set([...topics, ...newsQueries, ...autoFillFallbackQueries])];
  if (!queries.length) return;
  let added = 0;
  for (const topic of queries) {
    if (added >= needed || stopping) break;
    let searchResult;
    try {
      searchResult = await searchTorrents(topic.slice(0, 120), { limit: 10, env: process.env });
    } catch (error) {
      log('AUTO_SEARCH_ERR', topic.slice(0, 60), error?.message || error);
      continue;
    }
    const candidates = (searchResult.results || [])
      .filter(
        (item) =>
          Number(item.sizeBytes) > 0 &&
          Number(item.sizeBytes) <= maxBytes &&
          Number(item.seeders) >= minSeeders &&
          isVideoTorrentResult(item)
      )
      .sort((a, b) => b.seeders - a.seeders || a.sizeBytes - b.sizeBytes);
    for (const item of candidates) {
      if (added >= needed) break;
      const key = item.hash || `${item.source}:${item.provider}:${item.id}`;
      if (await redisConnection.sismember(AUTO_SEEN_KEY, key)) continue;
      try {
        await downloadTorrent(
          {
            source: item.source,
            provider: item.provider,
            id: item.id,
            title: item.title,
            sizeBytes: item.sizeBytes,
            magnet: item.magnet || undefined,
            torrentUrl: item.torrentUrl || undefined,
          },
          process.env
        );
        await redisConnection.sadd(AUTO_SEEN_KEY, key);
        added += 1;
        log('AUTO_ADDED', item.source, item.provider, item.title.slice(0, 80), item.sizeBytes, item.seeders);
        break;
      } catch (error) {
        await redisConnection.sadd(AUTO_SEEN_KEY, key);
        log('AUTO_ADD_ERR', item.source, item.provider, String(error?.message || error).slice(0, 120));
      }
    }
  }
  if (added > 0) log('AUTO_FILL', { ready, needed, added });
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log('Bridge stopping', signal);
  await heavyQueue.close().catch(() => {});
  await queueConnection.quit().catch(() => {});
  await redisConnection.quit().catch(() => {});
  await pool.end().catch(() => {});
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

log('Torrent bridge started', { qbUrl, downloadDir, mediaDir, maxBytes, pollIntervalMs, qbTag });
while (!stopping) {
  try {
    if (!isQuietHours()) {
      if (!pausedForDay) {
        await qbSetTaggedState('stop').catch((error) =>
          log('QUIET_PAUSE_ERR', error?.message || error)
        );
        pausedForDay = true;
        log('QUIET_HOURS', 'paused tagged torrents until quiet window');
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      continue;
    }
    if (pausedForDay) {
      await qbSetTaggedState('start').catch((error) =>
        log('QUIET_RESUME_ERR', error?.message || error)
      );
      pausedForDay = false;
      log('QUIET_HOURS', 'resumed tagged torrents');
    }
    await tick();
    if (Date.now() - lastAutoFillAt >= autoFillIntervalMs) {
      lastAutoFillAt = Date.now();
      await autoFillTorrents();
    }
  } catch (error) {
    log('TICK_ERR', error?.message || error);
  }
  await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
}
