import { fetchNewsItems } from './news.js';
import { searchTorrents } from '../torrent-search.js';
import { parseTorrentMaxBytes } from '../torrent-utils.js';

export function torrentCandidateDedupeKey(item) {
  const hash = String(item?.hash || '').trim().toUpperCase();
  if (hash) return `torrent:${hash}`;
  return `torrent:${item?.source || ''}:${item?.provider || ''}:${item?.id || item?.detailsUrl || item?.title || ''}`;
}

export function videoCandidateDedupeKey(candidate) {
  const key = String(candidate?.videoUrl || candidate?.pageUrl || candidate?.url || '').trim().toLowerCase();
  return `video:${key}`;
}

export async function purgeExpiredCandidates(pool) {
  await pool.query('DELETE FROM video_candidates WHERE expires_at < NOW()');
}

export async function countPendingCandidates(pool, channelId, sourceType) {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS count FROM video_candidates
     WHERE channel_id = $1 AND source_type = $2 AND status IN ('pending', 'approved') AND expires_at > NOW()`,
    [channelId, sourceType]
  );
  return Number(result.rows[0]?.count) || 0;
}

export async function listCandidates(pool, channelId, limit = 100) {
  await purgeExpiredCandidates(pool);
  const result = await pool.query(
    `SELECT id, source_type, status, title, source_url, source_site, video_url, torrent_url,
            size_bytes, seeders, duration_seconds, query, error, created_at, updated_at, expires_at
     FROM video_candidates
     WHERE channel_id = $1 AND status IN ('pending', 'approved') AND expires_at > NOW()
     ORDER BY CASE status WHEN 'approved' THEN 0 ELSE 1 END, created_at DESC, id DESC
     LIMIT $2`,
    [channelId, Math.max(1, Math.min(200, Number(limit) || 100))]
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    sourceType: row.source_type,
    status: row.status,
    title: row.title || '',
    sourceUrl: row.source_url || row.video_url || row.torrent_url || '',
    sourceSite: row.source_site || '',
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    seeders: row.seeders === null ? null : Number(row.seeders),
    durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
    query: row.query || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  }));
}

export async function setCandidateStatus(pool, channelId, id, status) {
  const result = await pool.query(
    `UPDATE video_candidates SET status = $3, updated_at = NOW()
     WHERE id = $2 AND channel_id = $1 AND status IN ('pending', 'approved') AND expires_at > NOW()
     RETURNING *`,
    [channelId, id, status]
  );
  return result.rows[0] || null;
}

export async function claimCandidate(pool, channelId, sourceType, { includePending = true } = {}) {
  const statuses = includePending ? "('approved', 'pending')" : "('approved')";
  const result = await pool.query(
    `UPDATE video_candidates SET status = 'downloading', updated_at = NOW()
     WHERE id = (
       SELECT id FROM video_candidates
       WHERE channel_id = $1 AND source_type = $2
         AND status IN ${statuses} AND expires_at > NOW()
       ORDER BY CASE status WHEN 'approved' THEN 0 ELSE 1 END, created_at ASC, id ASC
       LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     RETURNING *`,
    [channelId, sourceType]
  );
  return result.rows[0] || null;
}

export async function markCandidateStatus(pool, id, status, error = null) {
  await pool.query(
    `UPDATE video_candidates SET status = $2, error = $3, updated_at = NOW() WHERE id = $1`,
    [id, status, error]
  );
}

export async function markTorrentCandidateQueued(pool, channelId, hash) {
  if (!hash) return;
  await pool.query(
    `UPDATE video_candidates SET status = 'queued', updated_at = NOW()
     WHERE channel_id = $1 AND torrent_hash = $2 AND status IN ('pending', 'approved', 'downloading')`,
    [channelId, String(hash)]
  );
}

export async function storeTorrentCandidates(pool, channelId, items, query = '') {
  if (!Array.isArray(items) || !items.length) return 0;
  let added = 0;
  for (const item of items) {
    const dedupeKey = torrentCandidateDedupeKey(item);
    const hash = String(item.hash || '').trim().toUpperCase();
    const result = await pool.query(
      `INSERT INTO video_candidates
         (channel_id, source_type, status, dedupe_key, title, source_url, source_site,
          torrent_url, magnet, torrent_source, torrent_provider, torrent_id, torrent_hash,
          size_bytes, seeders, query, meta)
       VALUES ($1, 'torrent', 'pending', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
       ON CONFLICT (channel_id, dedupe_key) DO NOTHING`,
      [
        channelId,
        dedupeKey,
        String(item.title || '').slice(0, 300),
        String(item.detailsUrl || item.torrentUrl || '').slice(0, 1000),
        String(item.provider || item.source || 'torrent').slice(0, 100),
        String(item.torrentUrl || '').slice(0, 1000),
        String(item.magnet || '').slice(0, 4000),
        String(item.source || '').slice(0, 50),
        String(item.provider || '').slice(0, 100),
        String(item.id || '').slice(0, 200),
        hash,
        Number(item.sizeBytes) > 0 ? Number(item.sizeBytes) : null,
        Number.isFinite(Number(item.seeders)) ? Number(item.seeders) : null,
        String(query || '').slice(0, 300),
        JSON.stringify({
          category: item.category || '',
          preferred: Boolean(item.preferred),
          date: item.date || '',
        }),
      ]
    );
    added += result.rowCount || 0;
  }
  return added;
}

export async function storeVideoCandidate(pool, channelId, candidate, query = '') {
  const dedupeKey = videoCandidateDedupeKey(candidate);
  const result = await pool.query(
    `INSERT INTO video_candidates
       (channel_id, source_type, status, dedupe_key, title, source_url, source_site, video_url,
        duration_seconds, query, meta)
     VALUES ($1, 'video', 'pending', $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     ON CONFLICT (channel_id, dedupe_key) DO NOTHING`,
    [
      channelId,
      dedupeKey,
      String(candidate.title || '').slice(0, 300),
      String(candidate.pageUrl || candidate.videoUrl || '').slice(0, 1000),
      String(candidate.site || '').slice(0, 100),
      String(candidate.videoUrl || '').slice(0, 1000),
      Number(candidate.duration) > 0 ? Number(candidate.duration) : null,
      String(query || '').slice(0, 300),
      JSON.stringify(candidate),
    ]
  );
  return result.rowCount || 0;
}

function isVideoTorrentResult(item) {
  const text = `${item?.title || ''} ${item?.category || ''}`.toLowerCase();
  const videoMarker =
    /(видео|фильм|сериал|кино|мульт|клип|док|video|movie|tv|hd|web|bdrip|hdr|1080|720|480|360|mp4|mkv|avi|mov|трейлер|обзор)/;
  const excluded = /(музык|песн|альбом|mp3|flac|книг|pdf|epub|игр|софт|программ|repack)/;
  return videoMarker.test(text) && !excluded.test(text);
}

export async function discoverTorrentCandidates(pool, channelId, { env = process.env } = {}) {
  if (!Number.isInteger(Number(channelId)) || Number(channelId) <= 0) return 0;
  const maxBytes = parseTorrentMaxBytes(env.TORRENT_MAX_BYTES);
  const minSeeders = Math.max(1, Number(env.TORRENT_MIN_SEEDERS) || 5);
  const topicsResult = await pool.query(
    `SELECT topic FROM content_posts
     WHERE channel_id = $1 AND ctype = 'video' AND status = 'planned'
       AND btrim(coalesce(topic, '')) <> ''
     ORDER BY publish_at ASC NULLS LAST, id ASC
     LIMIT 8`,
    [channelId]
  );
  const topics = topicsResult.rows
    .map((row) => String(row.topic || '').trim())
    .filter(Boolean);
  let newsQueries = [];
  try {
    const news = await fetchNewsItems({ limit: 8 });
    newsQueries = news.slice(0, 3).map((item) => item.title).filter(Boolean);
  } catch {
    // ignore news failures
  }
  const fallbackQueries = String(env.TORRENT_AUTO_QUERIES || '')
    .split(/[\n,;]+/)
    .map((query) => query.trim())
    .filter(Boolean);
  const queries = [...new Set([...topics, ...newsQueries, ...fallbackQueries])];
  if (!queries.length) return 0;
  let added = 0;
  for (const query of queries) {
    let searchResult;
    try {
      searchResult = await searchTorrents(query.slice(0, 120), { limit: 10, env });
    } catch {
      continue;
    }
    const items = (searchResult.results || [])
      .filter(
        (item) =>
          Number(item.sizeBytes) > 0 &&
          Number(item.sizeBytes) <= maxBytes &&
          Number(item.seeders) >= minSeeders &&
          isVideoTorrentResult(item)
      )
      .sort((a, b) => b.seeders - a.seeders || a.sizeBytes - b.sizeBytes)
      .slice(0, 4);
    added += await storeTorrentCandidates(pool, channelId, items, query);
  }
  return added;
}
