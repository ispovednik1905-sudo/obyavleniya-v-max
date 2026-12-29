import {
  PREFERRED_TORRENT_EXTENSIONS,
  buildTorrentMagnet,
  extractTorrentHash,
  isValidTorrentHash,
  parseSizeText,
  parseTorrentMaxBytes,
} from './torrent-utils.js';

const REQUEST_TIMEOUT_MS = 20000;

function timeoutSignal(ms = REQUEST_TIMEOUT_MS) {
  return AbortSignal.timeout(ms);
}

function providerSlug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '');
}

function sanitizeProwlarrUrl(value) {
  const text = String(value || '').trim();
  if (!text || /^magnet:/i.test(text)) return '';
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.searchParams.delete('apikey');
    return url.toString();
  } catch {
    return '';
  }
}

export function normalizeTorApiResults(data, { provider = '', limit = 50 } = {}) {
  const groups = [];
  if (Array.isArray(data)) {
    groups.push([provider || 'torapi', data]);
  } else if (data && typeof data === 'object') {
    for (const [name, value] of Object.entries(data)) {
      if (Array.isArray(value)) groups.push([name, value]);
    }
  }
  const results = [];
  for (const [name, items] of groups) {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const magnet = String(item.Magnet || item.magnet || '');
      const rawHash = String(item.Hash || extractTorrentHash(magnet) || '').toUpperCase();
      const hash = isValidTorrentHash(rawHash) ? rawHash : '';
      const sizeText = String(item.Size || '');
      const title = String(item.Name || item.Title || '').trim();
      if (!title || item.Id === undefined || item.Id === null || item.Id === '') continue;
      results.push({
        source: 'torapi',
        provider: providerSlug(name || provider || ''),
        id: String(item.Id),
        title,
        sizeText,
        sizeBytes: parseSizeText(sizeText),
        seeders: Number(item.Seeds) || 0,
        leechers: Number(item.Peers) || 0,
        date: String(item.Date || ''),
        category: String(item.Type || item.Category || ''),
        detailsUrl: String(item.Url || ''),
        torrentUrl: String(item.Torrent || ''),
        magnet: magnet || buildTorrentMagnet(hash),
        hash,
        preferred: PREFERRED_TORRENT_EXTENSIONS.some((ext) => title.toLowerCase().endsWith(ext)),
      });
    }
  }
  return results
    .sort((a, b) => b.seeders - a.seeders)
    .slice(0, Math.max(1, Number(limit) || 50));
}

export function normalizeProwlarrResults(data, { limit = 50 } = {}) {
  const items = Array.isArray(data) ? data : [];
  return items
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const rawMagnet = String(item.magnetUrl || item.magnet || '').trim();
      const magnet = /^magnet:/i.test(rawMagnet) ? rawMagnet : '';
      const downloadUrl = sanitizeProwlarrUrl(item.downloadUrl || rawMagnet);
      const title = String(item.title || '').trim();
      const indexer = String(item.indexer || 'prowlarr');
      const guid = String(item.guid || '');
      if (!title) return null;
      return {
        source: 'prowlarr',
        provider: indexer,
        indexerId: item.indexerId ?? null,
        id: guid || `${item.indexerId ?? ''}:${title}`,
        guid,
        title,
        sizeText: String(item.size || ''),
        sizeBytes: Number(item.size) || 0,
        seeders: Number(item.seeders) || 0,
        leechers: Number(item.leechers) || 0,
        date: String(item.publishDate || ''),
        category: Array.isArray(item.categories)
          ? item.categories.map((entry) => entry?.name || entry).filter(Boolean).join(', ')
          : '',
        detailsUrl: String(item.infoUrl || ''),
        downloadUrl,
        torrentUrl: downloadUrl,
        magnet,
        hash: extractTorrentHash(magnet),
        preferred: PREFERRED_TORRENT_EXTENSIONS.some((ext) => title.toLowerCase().endsWith(ext)),
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.seeders - a.seeders)
    .slice(0, Math.max(1, Number(limit) || 50));
}

async function fetchJson(url, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(url, { redirect: 'error', ...options, signal: timeoutSignal() });
  if (!response.ok) {
    await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

export async function resolveTorApiMagnet({ provider, id }, env = process.env, fetchImpl = fetch) {
  const base = String(env.TORAPI_URL || 'http://torapi:8443').replace(/\/+$/, '');
  const slug = providerSlug(provider);
  if (!slug || !id) throw new Error('torapi_provider_and_id_required');
  const url = `${base}/api/search/id/${encodeURIComponent(slug)}?query=${encodeURIComponent(String(id))}`;
  const data = await fetchJson(url, {}, fetchImpl);
  const item = Array.isArray(data)
    ? data[0]
    : data && typeof data === 'object'
      ? Object.values(data).find(Array.isArray)?.[0]
      : null;
  if (!item) throw new Error('torapi_result_not_found');
  const rawMagnet = String(item.Magnet || item.magnet || '');
  const magnet = extractTorrentHash(rawMagnet) ? rawMagnet : buildTorrentMagnet(item.Hash);
  return {
    magnet,
    torrentUrl: String(item.Torrent || ''),
    title: String(item.Name || item.Title || ''),
    hash: (extractTorrentHash(magnet) || String(item.Hash || '')).toUpperCase(),
  };
}

async function searchTorApiSource(query, { limit, env, fetchImpl }) {
  const base = String(env.TORAPI_URL || 'http://torapi:8443').replace(/\/+$/, '');
  const url = `${base}/api/search/title/all?query=${encodeURIComponent(query)}&page=0&year=0`;
  const data = await fetchJson(url, {}, fetchImpl);
  return normalizeTorApiResults(data, { limit });
}

async function searchProwlarrSource(query, { limit, env, fetchImpl }) {
  const base = String(env.PROWLARR_URL || 'http://prowlarr:9696').replace(/\/+$/, '');
  const apiKey = String(env.PROWLARR_API_KEY || '').trim();
  if (!apiKey) throw new Error('PROWLARR_API_KEY is not configured');
  const url = `${base}/api/v1/search?query=${encodeURIComponent(query)}&limit=${limit}&type=search`;
  const data = await fetchJson(url, { headers: { 'X-Api-Key': apiKey } }, fetchImpl);
  return normalizeProwlarrResults(data, { limit });
}

export async function searchTorrents(query, { limit = 20, env = process.env, fetchImpl = fetch } = {}) {
  const clean = String(query || '').trim();
  if (!clean) throw new Error('query is required');
  const perSourceLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const sources = {};
  const errors = [];
  const [torapiResult, prowlarrResult] = await Promise.allSettled([
    searchTorApiSource(clean, { limit: perSourceLimit, env, fetchImpl }),
    searchProwlarrSource(clean, { limit: perSourceLimit, env, fetchImpl }),
  ]);
  const results = [];
  if (torapiResult.status === 'fulfilled') {
    sources.torapi = 'ok';
    results.push(...torapiResult.value);
  } else {
    sources.torapi = 'error';
    errors.push(`torapi: ${String(torapiResult.reason?.message || torapiResult.reason)}`);
  }
  if (prowlarrResult.status === 'fulfilled') {
    sources.prowlarr = 'ok';
    results.push(...prowlarrResult.value);
  } else {
    sources.prowlarr = 'error';
    errors.push(`prowlarr: ${String(prowlarrResult.reason?.message || prowlarrResult.reason)}`);
  }
  const seen = new Set();
  const deduped = [];
  for (const item of results.sort((a, b) => b.seeders - a.seeders)) {
    const key = item.hash || `${item.source}:${item.provider}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return { query: clean, results: deduped.slice(0, perSourceLimit), errors, sources };
}

export async function qbittorrentLogin(env = process.env, fetchImpl = fetch) {
  const base = String(env.QBITTORRENT_URL || 'http://qbittorrent:8080').replace(/\/+$/, '');
  const body = new URLSearchParams({
    username: String(env.QBITTORRENT_USERNAME || 'admin'),
    password: String(env.QBITTORRENT_PASSWORD || ''),
  });
  const response = await fetchImpl(`${base}/api/v2/auth/login`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base },
    body,
    signal: timeoutSignal(),
  });
  const text = await response.text();
  const normalized = text.trim();
  if (!response.ok || (normalized && normalized !== 'Ok.')) {
    throw new Error(`qBittorrent login failed: HTTP ${response.status} ${text.slice(0, 80)}`);
  }
  const setCookie = response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];
  if (!cookie) throw new Error('qBittorrent login returned no session cookie');
  return { base, cookie };
}

export async function addTorrentToQbittorrent(url, env = process.env, fetchImpl = fetch) {
  const { base, cookie } = await qbittorrentLogin(env, fetchImpl);
  const body = new URLSearchParams({
    urls: String(url),
    paused: 'false',
    category: String(env.QBITTORRENT_CATEGORY || 'obyavleniya-max'),
    tags: String(env.QBITTORRENT_TAG || 'obyavleniya-max'),
  });
  const response = await fetchImpl(`${base}/api/v2/torrents/add`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: cookie,
      Referer: base,
    },
    body,
    signal: timeoutSignal(),
  });
  const text = await response.text();
  if (!response.ok || /fails/i.test(text)) {
    throw new Error(`qBittorrent add failed: HTTP ${response.status} ${text.slice(0, 120)}`);
  }
  return { ok: true, base };
}

function normalizeDownloadTarget(magnet, torrentUrl, env) {
  if (magnet) {
    const hash = extractTorrentHash(magnet);
    if (!hash || !isValidTorrentHash(hash)) throw new Error('invalid_magnet_hash');
    return { target: magnet, usedMagnet: true, hash };
  }
  if (torrentUrl) {
    let url;
    try {
      url = new URL(torrentUrl);
    } catch {
      throw new Error('invalid_torrent_url');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('torrent_url_protocol_not_allowed');
    const prowlarrOrigin = String(env.PROWLARR_URL || 'http://prowlarr:9696').replace(/\/+$/, '');
    if (url.origin !== new URL(prowlarrOrigin).origin) throw new Error('torrent_url_not_allowed');
    if (!url.searchParams.get('apikey') && env.PROWLARR_API_KEY) {
      url.searchParams.set('apikey', String(env.PROWLARR_API_KEY));
    }
    return { target: url.toString(), usedMagnet: false, hash: '' };
  }
  throw new Error('magnet_or_torrent_url_required');
}

export async function downloadTorrent(payload, env = process.env, fetchImpl = fetch) {
  const body = payload && typeof payload === 'object' ? payload : {};
  if (String(body.provider || '').length > 64 || String(body.id || '').length > 128) {
    throw new Error('torrent_identifier_too_long');
  }
  const maxBytes = parseTorrentMaxBytes(env.TORRENT_MAX_BYTES);
  if (body.sizeBytes !== undefined && Number(body.sizeBytes) > maxBytes) {
    throw new Error('torrent_exceeds_max_size');
  }
  let magnet = String(body.magnet || '').trim();
  let torrentUrl = String(body.torrentUrl || body.downloadUrl || '').trim();
  let resolved = null;
  if (!magnet && body.source === 'torapi' && body.provider && body.id) {
    resolved = await resolveTorApiMagnet({ provider: body.provider, id: body.id }, env, fetchImpl);
    magnet = resolved.magnet;
  }
  const { target, usedMagnet, hash } = normalizeDownloadTarget(magnet, torrentUrl, env);
  await addTorrentToQbittorrent(target, env, fetchImpl);
  return {
    ok: true,
    title: String(body.title || resolved?.title || ''),
    source: String(body.source || ''),
    provider: String(body.provider || ''),
    id: String(body.id || ''),
    usedMagnet,
    hash: String(body.hash || resolved?.hash || hash || '').toUpperCase(),
  };
}
