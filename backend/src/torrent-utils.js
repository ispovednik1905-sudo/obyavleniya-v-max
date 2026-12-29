import path from 'node:path';

export const DEFAULT_TORRENT_MAX_BYTES = 250 * 1024 * 1024;

export const PREFERRED_TORRENT_EXTENSIONS = ['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi'];
export const VIDEO_TORRENT_EXTENSIONS = new Set(PREFERRED_TORRENT_EXTENSIONS);

export function parseTorrentMaxBytes(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_TORRENT_MAX_BYTES;
  return Math.floor(value);
}

export function pickTorrentFile(files, { maxBytes = DEFAULT_TORRENT_MAX_BYTES } = {}) {
  const candidates = (Array.isArray(files) ? files : [])
    .map((file) => ({
      name: String(file?.name || ''),
      size: Number(file?.size) || 0,
      priority: Number(file?.priority),
    }))
    .filter(
      (file) =>
        file.name &&
        file.size > 0 &&
        file.size <= maxBytes &&
        VIDEO_TORRENT_EXTENSIONS.has(path.extname(file.name).toLowerCase())
    );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.size - a.size);
  return candidates[0];
}

export function isPathInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function resolveTorrentFilePath({ contentPath, file, downloadDir }) {
  if (!contentPath) return '';
  const root = path.resolve(String(contentPath));
  const contentName = path.basename(root);
  const rawName = String(file?.name || '').replace(/\\/g, '/').trim();
  if (!rawName || path.isAbsolute(rawName)) return '';
  if (contentName && rawName === contentName) {
    return isPathInside(downloadDir, root) ? root : '';
  }
  let relativeName = rawName;
  if (contentName && rawName.startsWith(`${contentName}/`)) {
    relativeName = rawName.slice(contentName.length + 1);
  } else if (contentName && rawName.endsWith(`/${contentName}`)) {
    return isPathInside(downloadDir, root) ? root : '';
  }
  if (!relativeName || relativeName.split('/').includes('..')) return '';
  const candidate = path.join(root, relativeName);
  if (!isPathInside(downloadDir, candidate)) return '';
  return candidate;
}

export function isValidTorrentHash(hash) {
  return /^[a-f0-9]{40}$/i.test(String(hash || '')) || /^[a-z2-7]{32}$/i.test(String(hash || ''));
}

export function buildTorrentMagnet(hash) {
  const clean = String(hash || '').trim().toLowerCase();
  return isValidTorrentHash(clean) ? `magnet:?xt=urn:btih:${clean}` : '';
}

export function extractTorrentHash(value) {
  const match = String(value || '').match(/btih:([a-f0-9]{40}|[a-z2-7]{32})(?:[&#]|$)/i);
  return match ? match[1].toUpperCase() : '';
}

export function parseSizeText(value) {
  const text = String(value || '')
    .trim()
    .replace(/\u00a0/g, ' ')
    .replace(/(\d)[\s,](?=\d{3}(?:\D|$))/g, '$1');
  if (!text) return 0;
  const match = text.match(/(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB|TB|\u041a\u0411|\u041c\u0411|\u0413\u0411|\u0422\u0411)?/i);
  if (!match) return 0;
  const amount = Number(match[1].replace(',', '.'));
  const unit = String(match[2] || 'B').toUpperCase();
  const multipliers = {
    B: 1,
    KB: 1024,
    '\u041a\u0411': 1024,
    MB: 1024 ** 2,
    '\u041c\u0411': 1024 ** 2,
    GB: 1024 ** 3,
    '\u0413\u0411': 1024 ** 3,
    TB: 1024 ** 4,
    '\u0422\u0411': 1024 ** 4,
  };
  return Math.round(amount * (multipliers[unit] || 1));
}
