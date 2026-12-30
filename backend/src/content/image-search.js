import sharp from 'sharp';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';
const MIN_WIDTH = 1100;
const MIN_HEIGHT = 600;
const MIN_RATIO = 0.9;
const MAX_RATIO = 3.0;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const BLACKLISTED_HOSTS = [
  'shutterstock.com',
  'gettyimages.com',
  'istockphoto.com',
  'adobestock.com',
  'stock.adobe.com',
  'depositphotos.com',
  '123rf.com',
  'alamy.com',
  'dreamstime.com',
  'pond5.com',
  'pinterest.com',
  'pinimg.com',
  'vectorstock.com',
  'canstockphoto.com',
  'bigstockphoto.com',
  'colourbox.com',
  'agefotostock.com',
  'stockfresh.com',
  'yayimages.com',
  'envato.com',
  'stocksy.com',
  'freepik.com',
  'vecteezy.com',
  'rawpixel.com',
];

export function isBlacklistedImageHost(url) {
  try {
    const host = new URL(url, 'https://example.com').hostname.toLowerCase();
    return BLACKLISTED_HOSTS.some((bad) => host === bad || host.endsWith(`.${bad}`));
  } catch {
    return true;
  }
}

export function cleanSearchQuery(value, maxLength = 140) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^(скриншот|схема)\s*:\s*/iu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function buildSearchQueries(post, generated) {
  const topic = cleanSearchQuery(post?.topic);
  const prompt = cleanSearchQuery(generated?.imagePrompt, 120);
  const title = cleanSearchQuery(generated?.title || post?.title);
  const candidates = [prompt, topic, title].filter(Boolean);
  return [...new Set(candidates)].slice(0, 2);
}

function timeoutSignal(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function fetchWithTimeout(url, { timeoutMs = 12_000, headers = {} } = {}) {
  const { signal, clear } = timeoutSignal(timeoutMs);
  try {
    return await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, ...headers },
      signal,
    });
  } finally {
    clear();
  }
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function normalizeCandidate(raw) {
  const imageUrl = String(raw?.imageUrl || raw?.url || '').trim();
  if (!/^https?:\/\//i.test(imageUrl)) return null;
  if (isBlacklistedImageHost(imageUrl)) return null;
  const sourceUrl = String(raw?.sourceUrl || imageUrl).trim();
  if (sourceUrl && isBlacklistedImageHost(sourceUrl)) return null;
  return {
    provider: raw.provider || 'web',
    title: String(raw.title || '').slice(0, 200),
    imageUrl,
    sourceUrl,
    sourceSite: raw.sourceSite || hostOf(sourceUrl),
    author: String(raw.author || '').slice(0, 160),
    license: String(raw.license || '').slice(0, 120),
    attributionRequired: Boolean(raw.attributionRequired),
    width: Number(raw.width) > 0 ? Number(raw.width) : null,
    height: Number(raw.height) > 0 ? Number(raw.height) : null,
    query: String(raw.query || '').slice(0, 200),
  };
}

function dedupeCandidates(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const candidate = normalizeCandidate(item);
    if (!candidate) continue;
    const keys = [candidate.imageUrl.toLowerCase(), candidate.sourceUrl.toLowerCase()].filter(Boolean);
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    out.push(candidate);
  }
  return out;
}

const PROVIDER_PRIORITY = { openverse: 0, wikimedia: 1, bing: 2, ddg: 3, web: 4 };

export function sortCandidates(list) {
  return [...list].sort((a, b) => {
    const pa = PROVIDER_PRIORITY[a.provider] ?? 9;
    const pb = PROVIDER_PRIORITY[b.provider] ?? 9;
    if (pa !== pb) return pa - pb;
    return (b.width || 0) - (a.width || 0);
  });
}

async function searchOpenverse(query, limit = 10) {
  const params = new URLSearchParams({
    q: query,
    page_size: String(Math.min(20, Math.max(5, limit))),
    license_type: 'commercial,modification',
    mature: 'false',
  });
  const response = await fetchWithTimeout(`https://api.openverse.org/v1/images/?${params.toString()}`, {
    timeoutMs: 12_000,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return [];
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data?.results) ? data.results : [];
  return results
    .filter((item) => item && item.url)
    .map((item) => {
      const license = String(item.license || '').toLowerCase();
      return {
        provider: 'openverse',
        title: item.title || '',
        imageUrl: item.url,
        sourceUrl: item.foreign_landing_url || item.url,
        sourceSite: item.source || hostOf(item.foreign_landing_url || item.url),
        author: item.creator || '',
        license: item.license ? `CC ${String(item.license).toUpperCase()}${item.license_version ? ` ${item.license_version}` : ''}` : 'CC',
        attributionRequired: !['cc0', 'pdm'].includes(license),
        width: Number(item.width) || null,
        height: Number(item.height) || null,
        query,
      };
    });
}

async function searchWikimedia(query, limit = 10) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrnamespace: '6',
    gsrsearch: `filetype:bitmap ${query}`,
    gsrlimit: String(Math.min(20, Math.max(5, limit))),
    prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: '1600',
  });
  const url = `https://commons.wikimedia.org/w/api.php?${params.toString()}`;
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'obyavleniya-max/1.0 (image search; +https://xn--80abdmpndkhf6b8fzcf.xn--p1ai)',
  };
  let response = await fetchWithTimeout(url, { timeoutMs: 12_000, headers });
  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    response = await fetchWithTimeout(url, { timeoutMs: 12_000, headers });
  }
  if (!response.ok) return [];
  const data = await response.json().catch(() => null);
  const pages = Object.values(data?.query?.pages || {});
  const out = [];
  for (const page of pages) {
    const info = page?.imageinfo?.[0];
    if (!info) continue;
    const mime = String(info.mime || '');
    if (!/^image\/(jpeg|png|webp)$/i.test(mime)) continue;
    if (Number(info.width) > 0 && Number(info.width) < MIN_WIDTH) continue;
    const meta = info.extmetadata || {};
    const license = stripHtml(meta.LicenseShortName?.value || '') || 'Wikimedia Commons';
    const author = stripHtml(meta.Artist?.value || meta.Credit?.value || '');
    const imageUrl = info.thumburl || info.url;
    if (!imageUrl) continue;
    out.push({
      provider: 'wikimedia',
      title: stripHtml(page.title || '').replace(/^File:/i, ''),
      imageUrl,
      sourceUrl: info.descriptionurl || imageUrl,
      sourceSite: 'commons.wikimedia.org',
      author,
      license,
      attributionRequired: !/(cc0|public domain|pd)/i.test(license),
      width: Number(info.width) || null,
      height: Number(info.height) || null,
      query,
    });
  }
  return out;
}

function decodeBingJson(raw) {
  return String(raw || '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&#x2f;/gi, '/');
}

export function parseBingImageHtml(html, query) {
  const out = [];
  const re = /[^a-z]m="(\{[^"]*\})"/g;
  let match;
  while ((match = re.exec(String(html || '')))) {
    let obj;
    try {
      obj = JSON.parse(decodeBingJson(match[1]));
    } catch {
      continue;
    }
    if (!obj?.murl || !/^https?:\/\//i.test(obj.murl)) continue;
    out.push({
      provider: 'bing',
      title: obj.t || '',
      imageUrl: obj.murl,
      sourceUrl: obj.purl || obj.murl,
      sourceSite: hostOf(obj.purl || obj.murl),
      author: '',
      license: 'Bing commercial filter',
      attributionRequired: false,
      query,
    });
  }
  return out;
}

async function searchBing(query, limit = 10) {
  const qft = '+filterui:license-L2_L3_L4+filterui:imagesize-large';
  const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&qft=${encodeURIComponent(qft)}&form=IRFLTR&first=1`;
  const response = await fetchWithTimeout(url, {
    timeoutMs: 12_000,
    headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8' },
  });
  if (!response.ok) return [];
  const html = await response.text();
  return parseBingImageHtml(html, query).slice(0, limit);
}

async function searchDuckDuckGoImages(query, limit = 10) {
  const pageUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images`;
  const page = await fetchWithTimeout(pageUrl, { timeoutMs: 10_000 });
  if (!page.ok) return [];
  const html = await page.text();
  const vqdMatch = /vqd=["']?([\d-]+)/.exec(html);
  const vqd = vqdMatch?.[1];
  if (!vqd) return [];
  const apiUrl = `https://duckduckgo.com/i.js?l=ru-ru&o=json&q=${encodeURIComponent(query)}&vqd=${vqd}`;
  const response = await fetchWithTimeout(apiUrl, {
    timeoutMs: 10_000,
    headers: { Referer: 'https://duckduckgo.com/', Accept: 'application/json' },
  });
  if (!response.ok) return [];
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data?.results) ? data.results : [];
  return results
    .filter((item) => item?.image && /^https?:\/\//i.test(item.image))
    .slice(0, limit)
    .map((item) => ({
      provider: 'ddg',
      title: item.title || '',
      imageUrl: item.image,
      sourceUrl: item.url || item.image,
      sourceSite: hostOf(item.url || item.image),
      author: '',
      license: 'unknown',
      attributionRequired: false,
      width: Number(item.width) || null,
      height: Number(item.height) || null,
      query,
    }));
}

async function duckDuckGoPages(query, limit = 5) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetchWithTimeout(url, { timeoutMs: 10_000 });
  if (!response.ok) return [];
  const html = await response.text();
  const out = [];
  const re = /uddg=([^&"']+)/g;
  let match;
  while ((match = re.exec(html))) {
    try {
      const target = decodeURIComponent(match[1]);
      if (!/^https?:\/\//i.test(target)) continue;
      if (isBlacklistedImageHost(target)) continue;
      if (out.some((item) => item.url === target)) continue;
      out.push({ url: target });
      if (out.length >= limit) break;
    } catch {
      // skip malformed
    }
  }
  return out;
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractOgImage(html, pageUrl) {
  const text = String(html || '');
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|og:image:url|twitter:image)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|og:image:secure_url|og:image:url|twitter:image)["']/i,
    /"image"\s*:\s*(?:\[\s*)?["'](https?:\/\/[^"']+\.(?:jpe?g|png|webp)[^"']*)["']/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match?.[1]) continue;
    const raw = decodeHtmlEntities(match[1]).trim();
    if (!raw) continue;
    try {
      const resolved = new URL(raw, pageUrl).toString();
      if (/^https?:\/\//i.test(resolved)) return resolved;
    } catch {
      // try next
    }
  }
  return '';
}

function extractPageTitle(html) {
  const og = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(String(html || ''));
  if (og?.[1]) return decodeHtmlEntities(og[1]).slice(0, 200);
  const title = /<title[^>]*>([^<]+)<\/title>/i.exec(String(html || ''));
  return title?.[1] ? decodeHtmlEntities(title[1]).trim().slice(0, 200) : '';
}

async function searchWebImages(query, limit = 5) {
  const pages = await duckDuckGoPages(query, limit);
  if (!pages.length) return [];
  const results = await Promise.all(
    pages.map(async (page) => {
      try {
        const response = await fetchWithTimeout(page.url, {
          timeoutMs: 9000,
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        if (!response.ok) return [];
        const html = (await response.text()).slice(0, 600_000);
        const imageUrl = extractOgImage(html, page.url);
        if (!imageUrl) return [];
        return [
          {
            provider: 'web',
            title: extractPageTitle(html),
            imageUrl,
            sourceUrl: page.url,
            sourceSite: hostOf(page.url),
            author: hostOf(page.url),
            license: 'unknown',
            attributionRequired: false,
            query,
          },
        ];
      } catch {
        return [];
      }
    })
  );
  return results.flat().slice(0, limit);
}

export async function searchPhotoCandidates(queries, { limit = 18 } = {}) {
  const list = Array.isArray(queries) ? queries.filter(Boolean).slice(0, 2) : [];
  if (!list.length) return [];
  const tasks = [];
  for (const query of list) {
    tasks.push(searchOpenverse(query, 10).catch(() => []));
    tasks.push(searchWikimedia(query, 10).catch(() => []));
    tasks.push(searchBing(query, 10).catch(() => []));
    tasks.push(searchDuckDuckGoImages(query, 10).catch(() => []));
    tasks.push(searchWebImages(query, 4).catch(() => []));
  }
  const settled = await Promise.all(tasks);
  const merged = dedupeCandidates(settled.flat());
  const buckets = new Map();
  for (const candidate of merged) {
    if (!buckets.has(candidate.provider)) buckets.set(candidate.provider, []);
    buckets.get(candidate.provider).push(candidate);
  }
  const order = Object.keys(PROVIDER_PRIORITY).sort(
    (a, b) => (PROVIDER_PRIORITY[a] ?? 9) - (PROVIDER_PRIORITY[b] ?? 9)
  );
  const out = [];
  let progressed = true;
  while (out.length < limit && progressed) {
    progressed = false;
    for (const provider of order) {
      const bucket = buckets.get(provider);
      if (!bucket?.length) continue;
      out.push(bucket.shift());
      progressed = true;
      if (out.length >= limit) break;
    }
  }
  return out;
}

export async function downloadPhotoCandidate(candidate) {
  if (!candidate || !/^https?:\/\//i.test(String(candidate.imageUrl || ''))) return null;
  if (isBlacklistedImageHost(candidate.imageUrl)) return null;
  const { signal, clear } = timeoutSignal(12_000);
  try {
    const response = await fetch(candidate.imageUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        ...(candidate.sourceUrl ? { Referer: candidate.sourceUrl } : {}),
      },
      signal,
    });
    if (!response.ok) return null;
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/')) return null;
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > MAX_DOWNLOAD_BYTES) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_DOWNLOAD_BYTES) return null;
    let meta;
    try {
      meta = await sharp(buffer, { animated: false }).metadata();
    } catch {
      return null;
    }
    const format = String(meta.format || '').toLowerCase();
    if (!['jpeg', 'jpg', 'png', 'webp', 'avif', 'tiff'].includes(format)) return null;
    const width = Number(meta.width) || 0;
    const height = Number(meta.height) || 0;
    if (width < MIN_WIDTH || height < MIN_HEIGHT) return null;
    const ratio = width / height;
    if (ratio < MIN_RATIO || ratio > MAX_RATIO) return null;
    const stats = await sharp(buffer).stats().catch(() => null);
    const colorMean = stats?.channels?.slice(0, 3).map((channel) => Math.round(channel.mean)) || null;
    return { ...candidate, buffer, width, height, format, colorMean };
  } catch {
    return null;
  } finally {
    clear();
  }
}

const PROVIDER_SCORE = { openverse: 30, wikimedia: 30, bing: 22, ddg: 20, web: 10 };

export function rankPhotoCandidates(candidates, { targetRatio = 1.75 } = {}) {
  return (candidates || [])
    .filter(Boolean)
    .map((candidate) => {
      const ratio = (Number(candidate.width) || 0) / (Number(candidate.height) || 1);
      const providerScore = PROVIDER_SCORE[candidate.provider] ?? 0;
      const sizeScore = Math.min(1, (Number(candidate.width) || 0) / 2400) * 20;
      const ratioScore = Math.max(0, 25 - Math.abs(ratio - targetRatio) * 25);
      const licenseScore = candidate.attributionRequired ? 0 : 5;
      return { candidate, score: providerScore + sizeScore + ratioScore + licenseScore };
    })
    .sort((a, b) => b.score - a.score)
    .map((item) => item.candidate);
}

export function pickBestPhotoCandidate(candidates, options = {}) {
  return rankPhotoCandidates(candidates, options)[0] || null;
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function wrapOverlayTitle(value, maxChars = 42, maxLines = 2) {
  const words = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word;
    if (lines.length >= maxLines) break;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (!lines.length) return [];
  const joined = lines.join(' ');
  const full = words.join(' ');
  if (joined.length < full.length) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = `${last.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  }
  return lines.map((line) => (line.length > maxChars ? `${line.slice(0, maxChars - 1).trimEnd()}…` : line));
}

export async function composePhotoCover(candidate, { width = 1792, height = 1024, title = '' } = {}) {
  const targetWidth = Math.max(320, Math.round(Number(width) || 1792));
  const targetHeight = Math.max(200, Math.round(Number(height) || 1024));
  const fontSize = Math.max(28, Math.round(targetHeight * 0.05));
  const maxChars = Math.max(24, Math.floor((targetWidth - 128) / (fontSize * 0.56)));
  const lines = wrapOverlayTitle(title, maxChars, 2);
  const lineHeight = Math.round(fontSize * 1.22);
  const baseY = targetHeight - 64;
  const textNodes = lines
    .map((line, index) => {
      const y = baseY - (lines.length - 1 - index) * lineHeight;
      return `<text x="64" y="${y}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#ffffff" filter="url(#shadow)">${escapeXml(line)}</text>`;
    })
    .join('');
  const svg = `<svg width="${targetWidth}" height="${targetHeight}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0.42" stop-color="#04101c" stop-opacity="0"/>
        <stop offset="1" stop-color="#04101c" stop-opacity="0.84"/>
      </linearGradient>
      <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%">
        <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#000000" flood-opacity="0.55"/>
      </filter>
    </defs>
    <rect x="0" y="${Math.round(targetHeight * 0.42)}" width="${targetWidth}" height="${targetHeight - Math.round(targetHeight * 0.42)}" fill="url(#g)"/>
    <rect x="0" y="${targetHeight - 10}" width="${targetWidth}" height="10" fill="#168ce6"/>
    ${textNodes}
  </svg>`;
  const buffer = await sharp(candidate.buffer, { animated: false })
    .rotate()
    .resize({ width: targetWidth, height: targetHeight, fit: 'cover', position: 'attention' })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
  return { buffer, titleText: lines.join(' ') };
}
