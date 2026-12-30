import fs from 'node:fs/promises';
import path from 'node:path';
import { fileTypeFromFile } from 'file-type';
import { isPathInside, parseTorrentMaxBytes, VIDEO_TORRENT_EXTENSIONS } from '../torrent-utils.js';
import { markTorrentCandidateQueued } from './video-candidates.js';

export async function ingestTorrent(ctx, job, env = process.env) {
  const data = job?.data || {};
  const mediaDir = path.resolve(ctx?.storage?.mediaDirectory || env.MEDIA_DIRECTORY || '/data/media');
  const filePath = path.resolve(String(data.path || ''));
  if (!data.path || !data.hash) throw new Error('ingest_torrent_requires_path_and_hash');
  const relative = path.relative(mediaDir, filePath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('ingest_torrent_path_outside_media');
  }
  const realMediaDir = await fs.realpath(mediaDir).catch(() => '');
  const realFilePath = await fs.realpath(filePath).catch(() => '');
  if (!realMediaDir || !realFilePath || !isPathInside(realMediaDir, realFilePath)) {
    throw new Error('ingest_torrent_path_outside_media');
  }
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('ingest_torrent_not_a_file');
  const maxBytes = parseTorrentMaxBytes(env.TORRENT_MAX_BYTES);
  if (stat.size <= 0 || stat.size > maxBytes) throw new Error(`ingest_torrent_too_large:${stat.size}`);
  const detected = await fileTypeFromFile(filePath).catch(() => null);
  const mediaMime = detected?.mime || 'application/octet-stream';
  const extension = path.extname(filePath).toLowerCase();
  if (!mediaMime.startsWith('video/') && !VIDEO_TORRENT_EXTENSIONS.has(extension)) {
    throw new Error('ingest_torrent_not_video');
  }
  const title = String(data.name || data.fileName || path.basename(filePath));
  const channelId = Number(env.TORRENT_CHANNEL_ID || 0);
  const meta = {
    sourceUrl: String(data.magnet || ''),
    sourceSite: 'torrent',
    sourceTitle: title,
    sourceLicense: String(data.license || 'unknown'),
    sourceAuthor: '',
    torrent: {
      hash: String(data.hash),
      name: title,
      fileName: String(data.fileName || path.basename(filePath)),
      size: stat.size,
    },
  };
  if (!Number.isInteger(channelId) || channelId <= 0) {
    return { queued: false, path: filePath, size: stat.size, mediaMime };
  }
  const channel = await ctx.pool.query('SELECT id FROM content_channels WHERE id = $1', [channelId]);
  if (!channel.rows[0]) throw new Error(`ingest_torrent_channel_not_found:${channelId}`);
  const existing = await ctx.pool.query(
    "SELECT id FROM content_video_queue WHERE video_meta->'torrent'->>'hash' = $1 LIMIT 1",
    [String(data.hash)]
  );
  if (existing.rows[0]) {
    await markTorrentCandidateQueued(ctx.pool, channelId, String(data.hash)).catch(() => {});
    return { queued: true, queueId: existing.rows[0].id, path: filePath, size: stat.size, mediaMime, duplicate: true };
  }
  const inserted = await ctx.pool.query(
    `INSERT INTO content_video_queue
      (channel_id, status, source_url, source_page_url, source_site, source_author, source_license,
       title, media_path, media_mime, video_meta, audit)
     VALUES ($1, 'ready', $2, $3, 'torrent', '', $4, $5, $6, $7, $8::jsonb, $9::jsonb)
     RETURNING id`,
    [
      channelId,
      meta.sourceUrl,
      meta.sourceUrl,
      meta.sourceLicense,
      title,
      filePath,
      mediaMime,
      JSON.stringify(meta),
      JSON.stringify({ receivedAt: new Date().toISOString(), torrentHash: meta.torrent.hash }),
    ]
  );
  await markTorrentCandidateQueued(ctx.pool, channelId, String(data.hash)).catch(() => {});
  return { queued: true, queueId: inserted.rows[0]?.id, path: filePath, size: stat.size, mediaMime };
}
