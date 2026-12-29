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
import { downloadYtDlp, probeYtDlp } from './ytdlp.js';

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
const BLOCKED_PREVIEW_HOSTS = [
  'gettyimages.com',
  'istockphoto.com',
  'shutterstock.com',
  'alamy.com',
  'dreamstime.com',
  'depositphotos.com',
  '123rf.com',
  'vecteezy.com',
  'storyblocks.com',
];
const USER_AGENT = 'Mozilla/5.0 (compatible; MaxContentBot/1.0)';

function isBlockedPreviewHost(host) {
  const value = String(host || '').toLowerCase();
  return BLOCKED_PREVIEW_HOSTS.some((blocked) => value === blocked || value.endsWith(`.${blocked}`));
}

const searchCache = new Map();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

function withTimeout(promise, ms, fallback) {
  let timer;
  return Promise.race([
    promise.catch(() => fallback),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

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
    searchMode: allowed(channel?.video_search_mode, ['all', 'plusvibe', 'web', 'sites'], 'all'),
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
    requireSpeech: channel?.video_require_speech !== false,
    minWords: int(channel?.video_min_words, 20, 1, 500),
    relevanceThreshold: Math.max(
      0,
      Math.min(1, Number.isFinite(Number(channel?.video_relevance_threshold)) ? Number(channel.video_relevance_threshold) : 0.7)
    ),
    languageMode: allowed(channel?.video_language_mode, ['ru_or_translate', 'ru_only'], 'ru_or_translate'),
    translateEnabled: channel?.video_translate_enabled !== false,
    ttsEnabled: channel?.video_tts_enabled !== false,
    downloadMode: allowed(channel?.video_download_mode, ['clip', 'full'], 'clip'),
    transcribeSeconds: int(channel?.video_transcribe_seconds, 40, 5, 1800),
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

async function fetchPage(url, timeoutMs = 8_000) {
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

async function webSearchPages(queries, limit) {
  const results = [];
  const seen = new Set();
  for (const query of queries) {
    const items = await duckDuckGoSearch(query, limit).catch(() => []);
    for (const item of items) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      results.push(item);
      if (results.length >= limit) break;
    }
    if (results.length >= limit) break;
  }
  return results;
}

async function searchPages(ctx, queries, settings) {
  const mode = settings.searchMode;
  const cacheKey = JSON.stringify({
    mode,
    queries,
    results: settings.searchResults,
    sites: settings.sites,
  });
  const cached = searchCache.get(cacheKey);
  if (cached && cached.at + SEARCH_CACHE_TTL_MS > Date.now()) return cached.value;
  const remember = (value) => {
    searchCache.set(cacheKey, { at: Date.now(), value });
    if (searchCache.size > 100) {
      const oldest = [...searchCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) searchCache.delete(oldest[0]);
    }
    return value;
  };
  if (mode === 'plusvibe') {
    return remember(await withTimeout(plusvibeSearchPages(ctx, queries.slice(0, 2), settings), 15_000, []));
  }
  const siteQueries =
    settings.sites.length > 0 ? settings.sites.slice(0, 3).map((site) => `site:${site} ${queries[0]}`) : [];
  if (mode === 'sites') {
    const siteResults = await withTimeout(
      webSearchPages(siteQueries.length ? siteQueries : queries.slice(0, 2), settings.searchResults),
      12_000,
      []
    );
    if (siteResults.length) return remember(siteResults);
    return remember(
      await withTimeout(plusvibeSearchPages(ctx, siteQueries.length ? siteQueries : queries.slice(0, 2), settings), 15_000, [])
    );
  }
  if (mode === 'web') {
    const webResults = await withTimeout(webSearchPages(queries.slice(0, 2), settings.searchResults), 12_000, []);
    if (webResults.length) return remember(webResults);
    return remember(await withTimeout(plusvibeSearchPages(ctx, queries.slice(0, 2), settings), 15_000, []));
  }
  const baseQuery = queries[0] || '';
  const platformQueries = [`site:rutube.ru/video ${baseQuery}`, `site:vk.com/video ${baseQuery}`];
  const settled = await Promise.allSettled([
    ...platformQueries.map((query) =>
      withTimeout(plusvibeSearchPages(ctx, [query], { ...settings, searchResults: 1 }), 10_000, [])
    ),
    siteQueries.length
      ? withTimeout(plusvibeSearchPages(ctx, siteQueries, settings), 10_000, [])
      : Promise.resolve([]),
    withTimeout(plusvibeSearchPages(ctx, queries.slice(0, 2), settings), 12_000, []),
    withTimeout(webSearchPages(queries.slice(0, 2), settings.searchResults), 10_000, []),
  ]);
  const merged = [];
  const seen = new Set();
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    for (const page of item.value || []) {
      if (!page?.url || seen.has(page.url)) continue;
      seen.add(page.url);
      merged.push(page);
      if (merged.length >= Math.max(6, settings.searchResults)) break;
    }
  }
  return remember(merged);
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

function candidateMetadata(page, videoUrl, probe = null) {
  const site = hostOf(page?.url || videoUrl);
  const stock = KNOWN_STOCK_HOSTS.some((host) => site === host || site.endsWith(`.${host}`));
  const author = probe?.uploader || page?.title || site;
  return {
    pageUrl: page?.url || videoUrl,
    videoUrl,
    site,
    author: author.slice(0, 200),
    title: String(probe?.title || page?.title || '').slice(0, 200),
    snippet: String(page?.snippet || '').slice(0, 400),
    attributionRequired: !stock,
    license: probe?.license || (stock ? 'stock' : 'unknown'),
    extractor: probe?.extractor || '',
    duration: probe?.duration ?? null,
    ytdlp: Boolean(probe),
  };
}

function probeAllowed(probe, settings) {
  if (!probe || probe.isLive) return false;
  if (probe.duration !== null && probe.duration < settings.minSeconds) return false;
  return true;
}

async function collectVideoCandidates(ctx, queries, settings) {
  const pages = await searchPages(ctx, queries, settings);
  const candidates = [];
  const errors = [];
  let probeCount = 0;
  for (const page of pages.slice(0, 6)) {
    if (candidates.length >= settings.searchResults) break;
    const host = hostOf(page.url);
    if (isBlockedPreviewHost(host)) continue;
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') continue;
    const pathname = (() => {
      try {
        return new URL(page.url).pathname;
      } catch {
        return '';
      }
    })();
    const platformPage =
      ((host === 'rutube.ru' || host.endsWith('.rutube.ru')) && pathname.startsWith('/video/')) ||
      ((host === 'vk.com' || host === 'vk.ru' || host.endsWith('.vk.com')) && pathname.includes('/video')) ||
      (host.endsWith('pexels.com') && pathname.includes('/video')) ||
      (host.endsWith('pixabay.com') && pathname.includes('/videos'));
    if ((host === 'rutube.ru' || host.endsWith('.rutube.ru')) && !pathname.startsWith('/video/')) continue;
    if ((host === 'vk.com' || host === 'vk.ru' || host.endsWith('.vk.com')) && !pathname.includes('/video')) continue;
    if (host.endsWith('pexels.com') && !pathname.includes('/video')) continue;
    if (host.endsWith('pixabay.com') && !pathname.includes('/videos')) continue;
    if (platformPage) {
      if (probeCount >= 4) continue;
      probeCount += 1;
      const probe = await probeYtDlp(page.url, { timeoutMs: 12_000 });
      if (probeAllowed(probe, settings) && (isWhitelisted(page.url, settings) || !settings.whitelistOnly)) {
        const meta = candidateMetadata({ ...page, title: page.title || probe.title }, page.url, probe);
        if (!candidates.some((item) => item.videoUrl === meta.videoUrl)) candidates.push(meta);
      }
      continue;
    }
    try {
      const fetched = await fetchPage(page.url);
      const urls = fetched.directVideo ? [page.url] : fetched.urls;
      for (const videoUrl of urls) {
        if (!isWhitelisted(videoUrl, settings) && !isWhitelisted(page.url, settings)) continue;
        if (isBlockedPreviewHost(hostOf(videoUrl))) continue;
        const meta = candidateMetadata({ ...page, title: page.title || fetched.title }, videoUrl);
        if (!candidates.some((item) => item.videoUrl === meta.videoUrl)) candidates.push(meta);
        if (candidates.length >= settings.searchResults) break;
      }
      if (!urls.length && candidates.length < settings.searchResults && probeCount < 2) {
        probeCount += 1;
        const probe = await probeYtDlp(page.url, { timeoutMs: 12_000 });
        if (probeAllowed(probe, settings) && (isWhitelisted(page.url, settings) || !settings.whitelistOnly)) {
          const meta = candidateMetadata({ ...page, title: page.title || probe.title }, page.url, probe);
          if (!candidates.some((item) => item.videoUrl === meta.videoUrl)) candidates.push(meta);
        }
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
  await execFileAsync('ffmpeg', args, { timeout: 2_700_000, maxBuffer: 10 * 1024 * 1024 });
}

function compressionMaxHeight() {
  const value = Number(process.env.VIDEO_MAX_HEIGHT);
  return Number.isFinite(value) && value >= 240 ? Math.min(2160, Math.floor(value)) : 360;
}

export function computeCompressionPlan(
  duration,
  {
    maxBytes = MAX_VIDEO_BYTES,
    maxSeconds = 0,
    budgetRatio = 0.87,
    minVideoKbps = 16,
    maxHeight = 1080,
  } = {}
) {
  const rawDuration = Math.max(1, Number(duration) || 60);
  const durationSec = maxSeconds > 0 ? Math.min(rawDuration, Number(maxSeconds)) : rawDuration;
  const budgetBytes = Math.floor(maxBytes * budgetRatio);
  const budgetKbps = Math.floor((budgetBytes * 8) / durationSec / 1000);
  const audioKbps = budgetKbps >= 400 ? 64 : budgetKbps >= 180 ? 48 : budgetKbps >= 100 ? 32 : 16;
  const videoKbps = Math.max(minVideoKbps, budgetKbps - audioKbps);
  const totalKbps = videoKbps + audioKbps;
  const autoHeight = durationSec > 3600 ? 360 : durationSec > 1800 ? 480 : durationSec > 900 ? 720 : 1080;
  const height = Math.min(autoHeight, Math.max(240, Number(maxHeight) || 1080));
  return { durationSec, budgetBytes, budgetKbps, totalKbps, videoKbps, audioKbps, height };
}

let nvencCheck = null;
async function hasNvenc() {
  if (process.env.VIDEO_NVENC === '0') return false;
  if (process.env.VIDEO_NVENC === '1') return true;
  if (nvencCheck) return nvencCheck;
  nvencCheck = (async () => {
    try {
      await execFileAsync('nvidia-smi', ['-L'], { timeout: 3000 });
      const { stdout } = await execFileAsync('ffmpeg', ['-hide_banner', '-encoders'], {
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      return /\bh264_nvenc\b/.test(stdout || '');
    } catch {
      return false;
    }
  })();
  return nvencCheck;
}

async function cleanupPassLogs(passlog) {
  const dir = path.dirname(passlog);
  const base = path.basename(passlog);
  const files = await fsp.readdir(dir).catch(() => []);
  for (const name of files) {
    if (name.startsWith(base)) await fsp.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
}

async function compressVideoToLimit(
  inputPath,
  outputPath,
  { duration, maxSeconds = 0, maxBytes = MAX_VIDEO_BYTES, sourceBytes = null }
) {
  const plan = computeCompressionPlan(duration, {
    maxBytes,
    maxSeconds,
    maxHeight: compressionMaxHeight(),
  });
  const startedAt = Date.now();
  const audioKbps = plan.audioKbps;
  let videoKbps = plan.videoKbps;
  let height = plan.height;
  let lastError = null;
  const resultBase = {
    sourceBytes: sourceBytes ?? null,
    targetBytes: maxBytes,
    budgetBytes: plan.budgetBytes,
    audioKbps,
  };
  const inputArgs = ['-y', '-i', inputPath];
  if (maxSeconds > 0) inputArgs.push('-t', String(maxSeconds));
  if (await hasNvenc()) {
    try {
      const nvencArgs = [
        ...inputArgs,
        '-vf',
        `scale=-2:${height}`,
        '-c:v',
        'h264_nvenc',
        '-preset',
        'p4',
        '-b:v',
        `${videoKbps}k`,
        '-maxrate',
        `${videoKbps}k`,
        '-bufsize',
        `${videoKbps * 2}k`,
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        `${audioKbps}k`,
        '-movflags',
        '+faststart',
        outputPath,
      ];
      await execFileAsync('ffmpeg', nvencArgs, { timeout: 2_700_000, maxBuffer: 10 * 1024 * 1024 });
      const stat = await fsp.stat(outputPath);
      if (stat.size <= maxBytes) {
        return {
          ...resultBase,
          size: stat.size,
          totalKbps: videoKbps + audioKbps,
          videoKbps,
          height,
          passes: 1,
          attempts: 1,
          codec: 'h264_nvenc',
          durationMs: Date.now() - startedAt,
        };
      }
      lastError = new Error(`nvenc_compressed_too_large:${stat.size}`);
    } catch (error) {
      lastError = error;
    }
    await fsp.rm(outputPath, { force: true }).catch(() => {});
  }
  const singlePassThreshold = Math.max(300, Number(process.env.VIDEO_SINGLE_PASS_SECONDS) || 1800);
  const useSinglePass = plan.durationSec > singlePassThreshold;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const attempts = attempt + 1;
    let attemptPasses = 0;
    const passlog = path.join(path.dirname(outputPath), `ffmpeg-pass-${crypto.randomUUID()}`);
    try {
      const videoArgs = [
        '-vf',
        `scale=-2:${height}`,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-b:v',
        `${videoKbps}k`,
        '-maxrate',
        `${videoKbps}k`,
        '-bufsize',
        `${videoKbps * 2}k`,
        '-pix_fmt',
        'yuv420p',
      ];
      if (useSinglePass) {
        await execFileAsync(
          'ffmpeg',
          [
            ...inputArgs,
            ...videoArgs,
            '-c:a',
            'aac',
            '-b:a',
            `${audioKbps}k`,
            '-movflags',
            '+faststart',
            outputPath,
          ],
          { timeout: 2_700_000, maxBuffer: 10 * 1024 * 1024 }
        );
        attemptPasses = 1;
      } else {
        await execFileAsync(
          'ffmpeg',
          [...inputArgs, ...videoArgs, '-pass', '1', '-passlogfile', passlog, '-an', '-f', 'null', '/dev/null'],
          { timeout: 2_700_000, maxBuffer: 10 * 1024 * 1024 }
        );
        attemptPasses += 1;
        await execFileAsync(
          'ffmpeg',
          [
            ...inputArgs,
            ...videoArgs,
            '-pass',
            '2',
            '-passlogfile',
            passlog,
            '-c:a',
            'aac',
            '-b:a',
            `${audioKbps}k`,
            '-movflags',
            '+faststart',
            outputPath,
          ],
          { timeout: 2_700_000, maxBuffer: 10 * 1024 * 1024 }
        );
        attemptPasses += 1;
      }
      const stat = await fsp.stat(outputPath);
      if (stat.size <= maxBytes) {
        return {
          ...resultBase,
          size: stat.size,
          totalKbps: videoKbps + audioKbps,
          videoKbps,
          height,
          passes: attemptPasses,
          attempts,
          codec: 'libx264',
          durationMs: Date.now() - startedAt,
        };
      }
      lastError = new Error(`compressed_too_large:${stat.size}`);
    } catch (error) {
      lastError = error;
    } finally {
      await cleanupPassLogs(passlog);
    }
    await fsp.rm(outputPath, { force: true }).catch(() => {});
    videoKbps = Math.max(16, Math.floor(videoKbps * 0.85));
    height = Math.max(360, Math.min(height, 480));
  }
  throw lastError || new Error('video_compress_failed');
}

export async function downloadVideoCandidate(ctx, channel, candidate, settings) {
  const { storage } = ctx;
  if (!candidate?.videoUrl) return { skipped: true, reason: 'no_url' };
  if (!isWhitelisted(candidate.videoUrl, settings) && !isWhitelisted(candidate.pageUrl || '', settings)) {
    return { skipped: true, reason: 'whitelist' };
  }
  await storage.ensureDirectories();
  const tempPath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.download`);
  const ytdlpDir = path.join(storage.mediaDirectory, `ytdlp-${crypto.randomUUID()}`);
  let finalPath = '';
  let sourcePath = tempPath;
  let ext;
  let ytdlpMeta = null;
  let compressionMeta = null;
  const directVideo = /\.(mp4|webm|mov|mkv)(\?|#|$)/i.test(candidate.videoUrl) && !candidate.ytdlp;
  try {
    if (directVideo) {
      const response = await fetchWithRetry(
        candidate.videoUrl,
        { headers: { 'User-Agent': USER_AGENT, Referer: candidate.pageUrl || '' }, timeoutMs: 180_000 },
        2,
        1000
      );
      if (!response.ok || !response.body) throw new Error(`video download ${response.status}`);
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const urlExt = path.extname(new URL(candidate.videoUrl).pathname).slice(1).toLowerCase();
      ext = VIDEO_EXTENSIONS.has(urlExt) ? urlExt : '';
      if (!ext) {
        if (contentType.includes('webm')) ext = 'webm';
        else if (contentType.includes('quicktime')) ext = 'mov';
        else if (contentType.includes('matroska')) ext = 'mkv';
        else ext = 'mp4';
      }
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tempPath, { mode: 0o600 }));
    } else {
      const fullMode = settings.downloadMode === 'full';
      const downloaded = await downloadYtDlp(candidate.videoUrl, ytdlpDir, {
        maxFilesize: fullMode ? '2G' : '250M',
        maxDuration: fullMode ? 0 : settings.maxSeconds,
        timeoutMs: fullMode ? 1_800_000 : 240_000,
      });
      sourcePath = downloaded.filePath;
      const downloadedExt = path.extname(downloaded.filePath).slice(1).toLowerCase();
      ext = VIDEO_EXTENSIONS.has(downloadedExt) ? downloadedExt : 'mp4';
      ytdlpMeta = await probeYtDlp(candidate.videoUrl);
    }
    let stat = await fsp.stat(sourcePath);
    let probe = await probeVideo(sourcePath);
    if (probe.duration !== null && probe.duration < settings.minSeconds) {
      return { skipped: true, reason: 'too_short' };
    }
    const fullMode = settings.downloadMode === 'full';
    const durationLimit = !fullMode && settings.maxSeconds > 0 && probe.duration && probe.duration > settings.maxSeconds;
    const needTranscode = ext !== 'mp4' || stat.size > MAX_VIDEO_BYTES || durationLimit;
    const sourceSize = stat.size;
    if (needTranscode) {
      if (settings.processMode === 'fallback') return { fallback: true, reason: 'process_mode' };
      if (settings.processMode === 'skip') return { skipped: true, reason: 'format_or_size' };
      finalPath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.mp4`);
      if (fullMode) {
        try {
          compressionMeta = await compressVideoToLimit(sourcePath, finalPath, {
            duration: probe.duration || 60,
            maxSeconds: 0,
            maxBytes: MAX_VIDEO_BYTES,
            sourceBytes: sourceSize,
          });
        } catch (error) {
          await fsp.rm(finalPath, { force: true }).catch(() => {});
          const reason = `compress_failed:${String(error?.message || error).slice(0, 160)}`;
          return settings.fallbackCover ? { fallback: true, reason } : { skipped: true, reason };
        }
      } else {
        await transcodeVideo(sourcePath, finalPath, durationLimit ? settings.maxSeconds : 0);
      }
      stat = await fsp.stat(finalPath);
      if (stat.size > MAX_VIDEO_BYTES) {
        return settings.fallbackCover ? { fallback: true, reason: 'too_large' } : { skipped: true, reason: 'too_large' };
      }
      probe = await probeVideo(finalPath);
      ext = 'mp4';
    } else {
      finalPath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.${ext}`);
      await fsp.rename(sourcePath, finalPath).catch(async () => {
        await fsp.copyFile(sourcePath, finalPath);
        await fsp.rm(sourcePath, { force: true });
      });
      if (fullMode) {
        compressionMeta = {
          sourceBytes: sourceSize,
          targetBytes: MAX_VIDEO_BYTES,
          budgetBytes: computeCompressionPlan(probe.duration || 60, { maxBytes: MAX_VIDEO_BYTES }).budgetBytes,
          totalKbps: null,
          size: stat.size,
          videoKbps: null,
          audioKbps: null,
          height: probe.height || null,
          passes: 0,
          attempts: 0,
          codec: 'copy',
          durationMs: 0,
        };
      }
    }
    if (!isPathInside(storage.mediaDirectory, finalPath)) throw new Error('video_outside_storage');
    const site = candidate.site || hostOf(candidate.videoUrl);
    const stock = KNOWN_STOCK_HOSTS.some((host) => site === host || site.endsWith(`.${host}`));
    const meta = {
      sourceUrl: candidate.videoUrl,
      sourcePageUrl: candidate.pageUrl || '',
      sourceSite: site,
      sourceTitle: ytdlpMeta?.title || candidate.title || '',
      sourceAuthor: ytdlpMeta?.uploader || candidate.author || site || '',
      sourceLicense: ytdlpMeta?.license || candidate.license || (stock ? 'stock' : 'unknown'),
      attributionRequired: !stock && Boolean(candidate.attributionRequired || !ytdlpMeta),
      attributionText: '',
      durationSeconds: probe.duration || null,
      extractor: ytdlpMeta?.extractor || candidate.extractor || '',
      fullMode: settings.downloadMode === 'full',
      compression: compressionMeta,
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
    await fsp.rm(ytdlpDir, { recursive: true, force: true }).catch(() => {});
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
        const candidates = urls.map((videoUrl) =>
          candidateMetadata({ ...page, title: page.title || fetched.title }, videoUrl)
        );
        if (!urls.length && attempts < passSettings.maxAttempts) {
          const probe = await probeYtDlp(page.url);
          if (probeAllowed(probe, passSettings)) {
            candidates.push(candidateMetadata({ ...page, title: page.title || probe.title }, page.url, probe));
          }
        }
        for (const candidate of candidates) {
          if (attempts >= passSettings.maxAttempts) break;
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
