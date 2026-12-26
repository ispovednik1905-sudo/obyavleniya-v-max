import { Readable } from 'node:stream';
import { fetchWithRetry } from './fetch-retry.js';

const FETCH_TIMEOUT_MS = 20_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtml(value) {
  return String(value ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function parseAttributes(tag) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g;
  let match;
  while ((match = attrRe.exec(tag))) {
    const name = match[1].toLowerCase();
    let value = match[2] || '';
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    attrs[name] = decodeHtml(value);
  }
  return attrs;
}

function textContent(html) {
  return decodeHtml(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseLinkPreview(html, baseUrl = '') {
  const metas = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let match;
  while ((match = metaRe.exec(String(html || '')))) {
    const attrs = parseAttributes(match[0]);
    const key = String(attrs.property || attrs.name || '').trim().toLowerCase();
    if (key && attrs.content !== undefined && metas[key] === undefined) {
      metas[key] = String(attrs.content).trim();
    }
  }
  let title = metas['og:title'] || metas['twitter:title'] || '';
  if (!title) {
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
    if (titleMatch) title = textContent(titleMatch[1]);
  }
  const description =
    metas['og:description'] || metas['twitter:description'] || metas.description || '';
  let imageUrl = metas['og:image'] || metas['og:image:url'] || metas['twitter:image'] || '';
  if (imageUrl && baseUrl) {
    try {
      imageUrl = new URL(imageUrl, baseUrl).toString();
    } catch {
      imageUrl = '';
    }
  }
  return {
    title: textContent(title).slice(0, 300),
    description: textContent(description).slice(0, 2000),
    imageUrl: /^https?:\/\//i.test(imageUrl) ? imageUrl : '',
  };
}

export async function fetchLinkPreview(sourceUrl) {
  const url = String(sourceUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('link.invalid_url');
  const response = await fetchWithRetry(
    url,
    {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MAX link preview; +https://max.ru)',
        Accept: 'text/html,application/xhtml+xml',
      },
      timeoutMs: FETCH_TIMEOUT_MS,
    },
    3,
    1000
  );
  if (!response.ok) throw new Error(`link.fetch_failed:${response.status}`);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('html') && !contentType.includes('xml')) {
    throw new Error('link.not_html');
  }
  const reader = response.body?.getReader?.();
  let html;
  if (reader) {
    const chunks = [];
    let total = 0;
    while (total < MAX_HTML_BYTES) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      chunks.push(Buffer.from(value));
    }
    html = Buffer.concat(chunks).toString('utf-8');
  } else {
    html = await response.text();
  }
  const preview = parseLinkPreview(html, response.url || url);
  return { ...preview, finalUrl: response.url || url };
}

async function downloadImage(imageUrl) {
  const response = await fetchWithRetry(
    imageUrl,
    {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MAX link preview; +https://max.ru)' },
      timeoutMs: FETCH_TIMEOUT_MS,
    },
    3,
    1000
  );
  if (!response.ok) throw new Error(`link.image_fetch_failed:${response.status}`);
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_IMAGE_BYTES) throw new Error('link.image_too_large');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('link.image_invalid');
  return buffer;
}

export async function refreshRecurringLink(ctx, post) {
  if (!post?.source_url) return post;
  const { pool, storage } = ctx;
  try {
    const preview = await fetchLinkPreview(post.source_url);
    let mediaPath = post.media_path;
    let mediaMime = post.media_mime;
    let oldMediaPath = null;
    if (preview.imageUrl && !post.media_locked && storage) {
      const buffer = await downloadImage(preview.imageUrl);
      const processed = await storage.processImage(Readable.from(buffer));
      oldMediaPath = post.media_path;
      mediaPath = processed.filePath;
      mediaMime = processed.mimeType;
    }
    const result = await pool.query(
      `UPDATE recurring_posts
       SET link_title = $2, link_description = $3, link_image_url = $4,
           link_fetched_at = NOW(), link_error = NULL,
           media_path = $5, media_mime = $6, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        post.id,
        preview.title || '',
        preview.description || '',
        preview.imageUrl || '',
        mediaPath || null,
        mediaMime || null,
      ]
    );
    if (oldMediaPath && oldMediaPath !== mediaPath) {
      await storage.removeFile(oldMediaPath).catch(() => {});
    }
    return result.rows[0] || post;
  } catch (error) {
    const message = String(error?.message || error).slice(0, 300);
    await pool
      .query('UPDATE recurring_posts SET link_error = $2, updated_at = NOW() WHERE id = $1', [
        post.id,
        message,
      ])
      .catch(() => {});
    return { ...post, link_error: message };
  }
}

export function buildRecurringText(post) {
  const customTitle = String(post.title || '').trim();
  const customText = String(post.text || '').trim();
  const linkTitle = String(post.link_title || '').trim();
  const linkDescription = String(post.link_description || '').trim();
  const sourceUrl = String(post.source_url || '').trim();
  const title = customTitle || linkTitle;
  const body = customText || (linkDescription ? escapeHtml(linkDescription) : '');
  const lines = [];
  if (title) lines.push(`<b>${escapeHtml(title)}</b>`);
  if (body) {
    if (lines.length) lines.push('');
    lines.push(body);
  }
  if (sourceUrl && !body.includes(sourceUrl) && !title.includes(sourceUrl)) {
    if (lines.length) lines.push('');
    lines.push(escapeHtml(sourceUrl));
  }
  return lines.join('\n');
}
