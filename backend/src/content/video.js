import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchWithRetry } from '../fetch-retry.js';
import { isPathInside } from '../upload.js';
import { createPlusVibeClient } from './plusvibe.js';

const execFileAsync = promisify(execFile);
const VIDEO_EXTENSIONS = new Map([
  ['mp4', 'video/mp4'],
  ['mov', 'video/quicktime'],
  ['mkv', 'video/x-matroska'],
  ['webm', 'video/webm'],
]);
const KNOWN_STOCK_HOSTS = [
  'pexels.com',
  'videos.pexels.com',
  'pixabay.com',
  'cdn.pixabay.com',
  'mixkit.co',
  'assets.mixkit.co',
  'coverr.co',
];
const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
const USER_AGENT = 'Mozilla/5.0 (compatible; MaxContentBot/1.0)';

function normalizeDomainList(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value || '')
        .split(/[\n,;\s]+/)
        .map((item) => item.trim());
  const out = [];
  for (const item of raw) {
    let host = String(item || '').trim().toLowerCase();
    if (!host) continue;
    host = host.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].split(':')[0];
    if (host && !out.includes(host)) out.push(host);
  }
  return out;
}

export function videoSettingsFromChannel(channel) {
  const allowed = (value, list, fallback) => (list.includes(value) ? value : fallback);
  const int = (value, fallback, min, max) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
  };
  const slots = Array.isArray(channel?.video_slots) ? channel.video_slots.map(String) : [];
  return {
    postsPerDay: int(channel?.video_posts_per_day, 1, 0, 10),
    slots,
    searchMode: allowed(channel?.video_search_mode, ['plusvibe', 'web', 'sites'], 'plusvibe'),
    sites: normalizeDomainList(channel?.video_sites),
    searchResults: int(channel?.video_search_results, 5, 1, 20),
    maxAttempts: int(channel?.video_max_attempts, 3, 1, 10),
    minSeconds: int(channel?.video_min_seconds, 3, 0, 600),
    maxSeconds: int(channel?.video_max_seconds, 60, 3, 600),
    processMode: allowed(channel?.video_process_mode, ['transcode', 'skip', 'fallback'], 'transcode'),
    attributionMode: allowed(channel?.video_attribution_mode, ['auto', 'always', 'never'], 'auto'),
    whitelistOnly: channel?.video_whitelist_only === true,
    whitelistSources: normalizeDomainList(channel?.video_whitelist_sources),
    fallbackCover: channel?.video_fallback_cover !== false,
  };
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isWhitelisted(url, settings) {
  if (!settings.whitelistOnly) return true;
  if (!settings.whitelistSources.length) return true;
  const host = hostOf(url);
  return settings.whitelistSources.some((source) => host === source || host.endsWith(`.${source}`));
}

function extractVideoUrls(html, baseUrl) {
  const text = String(html || '');
  const found = [];
  const add = (raw) => {
    if (!raw) return;
    let value = raw.trim().replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\\//g, '/');
    value = value.replace(/^["']|["']$/g, '');
    if (value.startsWith('//')) value = `https:${value}`;
    try {
      const absolute = new URL(value, baseUrl).toString();
      if (/\.(mp4|webm|mov|mkv)(\?|#|$)/i.test(absolute)) {
        if (!found.includes(absolute)) found.push(absolute);
      }
    } catch {
      // ignore invalid url
    }
  };
  const attrRe = /(?:src|href|content|data-src)\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = attrRe.exec(text))) {
    const value = match[1];
    if (/\.(mp4|webm|mov|mkv)(\?|#|$)/i.test(value) || /\/video\//i.test(value)) add(value);
  }
  const directRe = /https?:\/\/[^\s"'<>\\]+\.(?:mp4|webm|mov|mkv)(?:\?[^\s"'<>\\]*)?/gi;
  while ((match = directRe.exec(text))) add(match[0]);
  const jsonRe = /"contentUrl"\s*:\s*"([^"]+)"/gi;
  while ((match = jsonRe.exec(text))) add(match[1]);
  return found.slice(0, 20);
}

async function fetchPage(url, timeoutMs = 12_000) {
  const response = await fetchWithRetry(
    url,
    { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,video/*,*/*' }, timeoutMs },
    1,
    1000
  );
  if (!response.ok) throw new Error(`page fetch ${response.status}`);
  const contentType = String(response.headers.get('content-type') || '');
  if (/^video\//i.test(contentType) || /\.(mp4|webm|mov|mkv)(\?|#|$)/i.test(url)) {
    return { directVideo: true, urls: [url], title: '', text: '' };
  }
  const html = (await response.text()).slice(0, 500_000);
  const title =
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i.exec(html)?.[1] ||
    /<title[^>]*>([^<]+)/i.exec(html)?.[1] ||
    '';
  return { directVideo: false, urls: extractVideoUrls(html, url), title: title.trim().slice(0, 200), text: html };
}

async function duckDuckGoSearch(query, limit) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetchWithRetry(url, { headers: { 'User-Agent': USER_AGENT }, timeoutMs: 20_000 }, 1, 1000);
  if (!response.ok) return [];
  const html = await response.text();
  const out = [];
  const re = /uddg=([^&"']+)/g;
  let match;
  while ((match = re.exec(html))) {
    try {
      const target = decodeURIComponent(match[1]);
      if (!/^https?:\/\//i.test(target)) continue;
      if (out.some((item) => item.url === target)) continue;
      out.push({ url: target, title: '', snippet: '' });
      if (out.length >= limit) break;
    } catch {
      // skip malformed
    }
  }
  return out;
}

async function plusvibeSearchPages(ctx, queries, settings) {
  if (!ctx.plusvibe) ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
  const results = [];
  const seen = new Set();
  for (const query of queries) {
    try {
      const response = await ctx.plusvibe.searchWeb(query, { num: settings.searchResults });
      for (const item of Array.isArray(response?.results) ? response.results : []) {
        if (!item?.url || seen.has(item.url)) continue;
        seen.add(item.url);
        results.push({ url: item.url, title: item.title || '', snippet: item.snippet || '' });
        if (results.length >= settings.searchResults) break;
      }
    } catch {
      // try next query
    }
    if (results.length >= settings.searchResults) break;
  }
  return results;
}

async function searchPages(ctx, queries, settings) {
  const mode = settings.searchMode;
  if (mode === 'plusvibe') return plusvibeSearchPages(ctx, queries, settings);
  const queriesToRun =
    mode === 'sites' && settings.sites.length
      ? settings.sites.slice(0, 5).map((site) => `site:${site} ${queries[0]}`)
      : queries;
  const results = [];
  const seen = new Set();
  for (const query of queriesToRun) {
    const items = await duckDuckGoSearch(query, settings.searchResults).catch(() => []);
    for (const item of items) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      results.push(item);
      if (results.length >= settings.searchResults) break;
    }
    if (results.length >= settings.searchResults) break;
  }
  if (!results.length) return plusvibeSearchPages(ctx, queriesToRun, settings);
  return results;
}

export function buildVideoQueries(post) {
  const base = [post?.title, post?.topic]
    .map((item) => String(item || '').replace(/<[^>]*>/g, '').trim())
    .filter(Boolean);
  const queries = [];
  const add = (value) => {
    const clean = value.replace(/[«»"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (clean && !queries.includes(clean)) queries.push(clean);
  };
  if (base[0]) add(`${base[0]} видео`);
  if (base[1] && base[1] !== base[0]) add(base[1]);
  if (base[0]) add(`${base[0]} technology`);
  return queries.slice(0, 3);
}

function candidateMetadata(page, videoUrl) {
  const site = hostOf(page?.url || videoUrl);
  const author = page?.title || site;
  const stock = KNOWN_STOCK_HOSTS.some((host) => site === host || site.endsWith(`.${host}`));
  return {
    pageUrl: page?.url || videoUrl,
    videoUrl,
    site,
    author: author.slice(0, 200),
    title: String(page?.title || '').slice(0, 200),
    snippet: String(page?.snippet || '').slice(0, 400),
    attributionRequired: !stock,
    license: stock ? 'stock' : 'unknown',
  };
}

async function collectVideoCandidates(ctx, queries, settings) {
  const pages = await searchPages(ctx, queries, settings);
  const candidates = [];
  const errors = [];
  for (const page of pages.slice(0, 5)) {
    if (candidates.length >= settings.searchResults) break;
    try {
      const fetched = await fetchPage(page.url);
      const urls = fetched.directVideo ? [page.url] : fetched.urls;
      for (const videoUrl of urls) {
        if (!isWhitelisted(videoUrl, settings) && !isWhitelisted(page.url, settings)) continue;
        const meta = candidateMetadata({ ...page, title: page.title || fetched.title }, videoUrl);
        if (!candidates.some((item) => item.videoUrl === meta.videoUrl)) candidates.push(meta);
        if (candidates.length >= settings.searchResults) break;
      }
    } catch (error) {
      errors.push({ url: page.url, error: String(error?.message || error).slice(0, 200) });
    }
  }
  return { pages: pages.length, candidates, errors };
}

export async function testVideoSearch(ctx, { channel, query, overrides = {} }) {
  const normalizedOverrides = { ...overrides };
  if (normalizedOverrides.sites !== undefined) normalizedOverrides.sites = normalizeDomainList(normalizedOverrides.sites);
  if (normalizedOverrides.whitelistSources !== undefined) {
    normalizedOverrides.whitelistSources = normalizeDomainList(normalizedOverrides.whitelistSources);
  }
  let settings = { ...videoSettingsFromChannel(channel), ...normalizedOverrides };
  const post = { title: query, topic: query };
  const fallbackQueries = ['artificial intelligence office', 'office automation technology', 'business technology abstract', 'robot technology'];
  const queries = [...new Set([...buildVideoQueries(post), ...fallbackQueries])].slice(0, 5);
  let result = await collectVideoCandidates(ctx, queries, settings);
  let whitelistBypassed = false;
  if (!result.candidates.length && settings.whitelistOnly && settings.whitelistSources.length) {
    settings = { ...settings, whitelistOnly: false };
    result = await collectVideoCandidates(ctx, queries, settings);
    whitelistBypassed = true;
  }
  return { queries, pages: result.pages, candidates: result.candidates, errors: result.errors.slice(0, 10), whitelistBypassed };
}

async function probeVideo(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height:format=duration',
      '-of',
      'json',
      filePath,
    ]);
    const parsed = JSON.parse(stdout || '{}');
    const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
    return {
      duration: Number(parsed.format?.duration) || null,
      width: Number(stream?.width) || null,
      height: Number(stream?.height) || null,
    };
  } catch {
    return { duration: null, width: null, height: null };
  }
}

async function transcodeVideo(inputPath, outputPath, maxSeconds) {
  const args = ['-y', '-i', inputPath];
  if (maxSeconds > 0) args.push('-t', String(maxSeconds));
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '28',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    outputPath
  );
  await execFileAsync('ffmpeg', args, { timeout: 300_000, maxBuffer: 10 * 1024 * 1024 });
}

export async function downloadVideoCandidate(ctx, channel, candidate, settings) {
  const { storage } = ctx;
  if (!candidate?.videoUrl) return { skipped: true, reason: 'no_url' };
  if (!isWhitelisted(candidate.videoUrl, settings) && !isWhitelisted(candidate.pageUrl || '', settings)) {
    return { skipped: true, reason: 'whitelist' };
  }
  await storage.ensureDirectories();
  const tempPath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.download`);
  let finalPath = '';
  try {
    const response = await fetchWithRetry(
      candidate.videoUrl,
      { headers: { 'User-Agent': USER_AGENT, Referer: candidate.pageUrl || '' }, timeoutMs: 180_000 },
      2,
      1000
    );
    if (!response.ok || !response.body) throw new Error(`video download ${response.status}`);
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const urlExt = path.extname(new URL(candidate.videoUrl).pathname).slice(1).toLowerCase();
    let ext = VIDEO_EXTENSIONS.has(urlExt) ? urlExt : '';
    if (!ext) {
      if (contentType.includes('webm')) ext = 'webm';
      else if (contentType.includes('quicktime')) ext = 'mov';
      else if (contentType.includes('matroska')) ext = 'mkv';
      else ext = 'mp4';
    }
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tempPath, { mode: 0o600 }));
    let stat = await fsp.stat(tempPath);
    let probe = await probeVideo(tempPath);
    if (probe.duration !== null && probe.duration < settings.minSeconds) {
      return { skipped: true, reason: 'too_short' };
    }
    const durationLimit = settings.maxSeconds > 0 && probe.duration && probe.duration > settings.maxSeconds;
    const needTranscode = ext !== 'mp4' || stat.size > MAX_VIDEO_BYTES || durationLimit;
    if (needTranscode) {
      if (settings.processMode === 'fallback') return { fallback: true, reason: 'process_mode' };
      if (settings.processMode === 'skip') return { skipped: true, reason: 'format_or_size' };
      finalPath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.mp4`);
      await transcodeVideo(tempPath, finalPath, durationLimit ? settings.maxSeconds : 0);
      stat = await fsp.stat(finalPath);
      if (stat.size > MAX_VIDEO_BYTES) {
        return settings.fallbackCover ? { fallback: true, reason: 'too_large' } : { skipped: true, reason: 'too_large' };
      }
      probe = await probeVideo(finalPath);
      ext = 'mp4';
    } else {
      finalPath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.${ext}`);
      await fsp.rename(tempPath, finalPath).catch(async () => {
        await fsp.copyFile(tempPath, finalPath);
        await fsp.rm(tempPath, { force: true });
      });
    }
    if (!isPathInside(storage.mediaDirectory, finalPath)) throw new Error('video_outside_storage');
    const meta = {
      sourceUrl: candidate.videoUrl,
      sourcePageUrl: candidate.pageUrl || '',
      sourceSite: candidate.site || hostOf(candidate.videoUrl),
      sourceTitle: candidate.title || '',
      sourceAuthor: candidate.author || candidate.site || '',
      sourceLicense: candidate.license || 'unknown',
      attributionRequired: Boolean(candidate.attributionRequired),
      attributionText: '',
      durationSeconds: probe.duration || null,
      fallback: false,
      searchedAt: new Date().toISOString(),
    };
    return {
      media: {
        path: finalPath,
        mimeType: VIDEO_EXTENSIONS.get(ext) || 'video/mp4',
        width: probe.width || null,
        height: probe.height || null,
        size: stat.size,
      },
      meta,
    };
  } catch (error) {
    if (finalPath) await fsp.rm(finalPath, { force: true }).catch(() => {});
    return { skipped: true, reason: String(error?.message || error).slice(0, 200) };
  } finally {
    await fsp.rm(tempPath, { force: true }).catch(() => {});
  }
}

export function videoAttributionLine(meta, mode) {
  if (!meta || meta.fallback) return '';
  if (mode === 'never') return '';
  if (mode === 'auto' && !meta.attributionRequired) return '';
  const author = meta.sourceAuthor || meta.sourceSite || 'неизвестный источник';
  return `Видео: ${author}`;
}

export function appendVideoAttribution(text, attribution) {
  const base = String(text ?? '').trim();
  if (!base || !attribution) return base;
  if (base.includes(attribution)) return base;
  return `${base}\n\n${attribution}`;
}

export async function generateVideoQueries(ctx, post) {
  const base = buildVideoQueries(post).slice(0, 2);
  try {
    if (!ctx.plusvibe) ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
    const result = await ctx.plusvibe.chatJson({
      model: ctx.config.plusvibeTextModel,
      messages: [
        {
          role: 'system',
          content:
            'You generate short English search queries for web video search. Return JSON only: {"queries":["query 1","query 2","query 3"]}. Each query must describe a visible subject of a short video (technology, office, robot, data, finance, city, etc.), 2-5 words, no site names, no quotes.',
        },
        { role: 'user', content: String(post?.title || post?.topic || '').slice(0, 300) },
      ],
      maxTokens: 200,
      temperature: 0.4,
    });
    const list = Array.isArray(result?.obj?.queries)
      ? result.obj.queries.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    if (list.length) return list.slice(0, 3);
  } catch {
    // fallback to keyword queries
  }
  return base;
}

export async function findVideoForPost(ctx, { channel, post, generated }) {
  const settings = videoSettingsFromChannel(channel);
  if (settings.searchMode === 'sites' && !settings.sites.length) {
    return { fallback: true, reason: 'video_no_sites' };
  }
  const aiQueries = await generateVideoQueries(ctx, {
    title: generated?.title || post?.title,
    topic: post?.topic,
  });
  const fallbackQueries = [
    'artificial intelligence office',
    'office automation technology',
    'business technology abstract',
    'robot technology',
  ];
  const queries = [...new Set([...aiQueries, ...fallbackQueries])].slice(0, 5);
  if (!queries.length) return { fallback: true, reason: 'video_no_query' };
  const runPass = async (passSettings) => {
    let attempts = 0;
    for (const query of queries) {
      if (attempts >= passSettings.maxAttempts) break;
      const pages = await searchPages(ctx, [query], passSettings);
      for (const page of pages.slice(0, 5)) {
        if (attempts >= passSettings.maxAttempts) break;
        let fetched;
        try {
          fetched = await fetchPage(page.url);
        } catch {
          continue;
        }
        const urls = fetched.directVideo ? [page.url] : fetched.urls;
        for (const videoUrl of urls) {
          if (attempts >= passSettings.maxAttempts) break;
          const candidate = candidateMetadata({ ...page, title: page.title || fetched.title }, videoUrl);
          if (!isWhitelisted(candidate.videoUrl, passSettings) && !isWhitelisted(candidate.pageUrl, passSettings)) continue;
          attempts += 1;
          const result = await downloadVideoCandidate(ctx, channel, candidate, passSettings);
          if (result.media) {
            const attribution = videoAttributionLine(result.meta, passSettings.attributionMode);
            result.meta.attributionText = attribution;
            result.attribution = attribution;
            return result;
          }
          if (result.fallback) return { fallback: true, reason: result.reason || 'video_fallback' };
        }
      }
    }
    return null;
  };
  let result = await runPass(settings);
  if (!result && settings.whitelistOnly && settings.whitelistSources.length) {
    result = await runPass({ ...settings, whitelistOnly: false });
    if (result?.media) result.meta.whitelistBypassed = true;
  }
  return result || { fallback: true, reason: 'video_not_found' };
}
