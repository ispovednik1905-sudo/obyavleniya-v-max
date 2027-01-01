import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createPlusVibeClient } from './plusvibe.js';
import { analyzeVideoSpeech } from './audio-analysis.js';
import { fetchNewsItems } from './news.js';
import { isQuietHours } from '../quiet-hours.js';
import { isPathInside } from '../upload.js';
import {
  claimCandidate,
  countPendingCandidates,
  discoverTorrentCandidates,
  markCandidateStatus,
  purgeExpiredCandidates,
  storeVideoCandidate,
} from './video-candidates.js';
import {
  downloadVideoCandidate,
  testVideoSearch,
  videoAttributionLine,
  videoSettingsFromChannel,
} from './video.js';

const execFileAsync = promisify(execFile);

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function channelBrief(channel) {
  const title = String(channel?.title || '').trim();
  const brief = String(channel?.brand_brief || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);
  return `${title}. ${brief}`.trim();
}

export async function generateBriefQueries(ctx, channel) {
  const fallback = ['artificial intelligence technology', 'business automation technology', 'robot technology', 'office productivity ai'];
  const newsQueries = [];
  try {
    const plannedNews = await ctx.pool.query(
      `SELECT topic FROM content_posts
       WHERE channel_id = $1 AND status IN ('planned', 'ready') AND topic LIKE '%📰%'
       ORDER BY publish_at ASC NULLS LAST, id ASC
       LIMIT 4`,
      [channel.id]
    );
    for (const row of plannedNews.rows) {
      const clean = String(row.topic || '')
        .replace(/^[^\p{L}\p{N}]+/u, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (clean) newsQueries.push(clean);
    }
    const rssNews = await fetchNewsItems({ limit: 12 }).catch(() => []);
    for (const item of rssNews.slice(0, 4)) newsQueries.push(item.title);
  } catch {
    // ignore news query failures
  }
  const prioritizedNews = [...new Set(newsQueries)].slice(0, 2);
  try {
    if (!ctx.plusvibe) ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
    const result = await ctx.plusvibe.chatJson({
      model: String(channel?.text_model || '').trim() || ctx.config.plusvibeTextModel,
      messages: [
        {
          role: 'system',
          content:
            'You are a video editor for a Russian channel about AI, agents, business, money, vibe coding and models. Generate 4 short English search queries for finding short web videos (with speech) matching this channel brief. Visible topics: AI, robots, office, technology, business, finance, coding. Return JSON only: {"queries":["...","...","...","..."]}. No site names.',
        },
        { role: 'user', content: channelBrief(channel)
        },
      ],
      maxTokens: 300,
      temperature: 0.4,
    });
    const list = Array.isArray(result?.obj?.queries)
      ? result.obj.queries.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    if (list.length) return [...new Set([...prioritizedNews, ...list])].slice(0, 4);
  } catch {
    // fallback below
  }
  return [...new Set([...prioritizedNews, ...fallback])].slice(0, 4);
}

async function extractFrame(filePath, outputPath, atSeconds) {
  await execFileAsync(
    'ffmpeg',
    ['-y', '-ss', String(Math.max(0, atSeconds)), '-i', filePath, '-frames:v', '1', '-vf', 'scale=640:-2', outputPath],
    { timeout: 60_000, maxBuffer: 10 * 1024 * 1024 }
  );
  const buffer = await fs.readFile(outputPath);
  return { buffer, mimeType: 'image/jpeg' };
}

async function scoreVision(ctx, { channel, filePath, duration, textRu, title }) {
  if (!ctx.plusvibe) ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
  const model = String(channel?.vision_model || '').trim() || ctx.config.plusvibeVisionModel;
  const frameTimes = duration && duration > 4 ? [duration * 0.25, duration * 0.75] : [0];
  const images = [];
  for (let i = 0; i < frameTimes.length; i += 1) {
    const framePath = `${filePath}.frame${i}.jpg`;
    try {
      images.push(await extractFrame(filePath, framePath, frameTimes[i]));
    } catch {
      // skip frame
    } finally {
      await fs.rm(framePath, { force: true }).catch(() => {});
    }
  }
  const results = [];
  for (const image of images.slice(0, 2)) {
    try {
      const response = await ctx.plusvibe.visionJson({
        model,
        prompt: `Ты проверяешь видеокадр для канала «${channel?.title || ''}». Тема ролика: ${title}. Текст/речь: ${String(textRu || '').slice(0, 500)}. Оцени, подходит ли кадр по теме канала. Верни JSON только: {"relevant":0..1,"description":"кратко что на кадре","on_screen_text":"текст на кадре","watermark":true/false,"brands":true/false,"unsafe":true/false}`,
        image,
        maxTokens: 350,
      });
      const obj = response?.obj && typeof response.obj === 'object' ? response.obj : {};
      results.push({
        relevant: Math.max(0, Math.min(1, Number(obj.relevant) || 0)),
        description: String(obj.description || '').slice(0, 300),
        onScreenText: String(obj.on_screen_text || obj.onScreenText || '').slice(0, 200),
        watermark: obj.watermark === true,
        brands: obj.brands === true,
        unsafe: obj.unsafe === true,
      });
    } catch {
      // ignore failed frame
    }
  }
  return results;
}

async function scoreTextRelevance(ctx, { channel, title, textRu, transcript }) {
  if (!ctx.plusvibe) ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
  const response = await ctx.plusvibe.chatJson({
    model: String(channel?.text_model || '').trim() || ctx.config.plusvibeTextModel,
    messages: [
      {
        role: 'system',
        content:
          'Ты главный редактор канала про AI, агентов, бизнес, деньги, вайбкод и модели. Оцени, подходит ли ролик тематике канала и можно ли из него сделать полезный пост. Верни JSON только: {"relevant":0..1,"reason":"кратко","on_topic":true/false}.',
      },
      {
        role: 'user',
        content: `Бриф канала: ${channelBrief(channel)}\nНазвание видео: ${title}\nТранскрипт/субтитры: ${String(textRu || transcript || '').slice(0, 2500)}`,
      },
    ],
    maxTokens: 300,
    temperature: 0.2,
  });
  const obj = response?.obj && typeof response.obj === 'object' ? response.obj : {};
  return {
    relevant: Math.max(0, Math.min(1, Number(obj.relevant) || 0)),
    reason: String(obj.reason || '').slice(0, 300),
    onTopic: obj.on_topic !== false,
  };
}

export async function analyzeCandidateForQueue(ctx, { channel, candidate, workDir, settings }) {
  await fs.mkdir(workDir, { recursive: true });
  const downloaded = await downloadVideoCandidate(ctx, channel, candidate, {
    ...settings,
    processMode: 'transcode',
    whitelistOnly: false,
  });
  if (!downloaded.media) return { ok: false, reason: downloaded.reason || 'download_failed' };
  const originalPath = downloaded.media.path;
  try {
    const speech = await analyzeVideoSpeech(ctx, {
      filePath: originalPath,
      channel,
      workDir,
      settings,
      allowTranslate: settings.languageMode !== 'ru_only' && settings.translateEnabled,
    });
    if (!speech.ok) return { ok: false, reason: speech.reason, audit: { audio: speech.audio, transcript: speech.transcript } };
    const frames = await scoreVision(ctx, {
      channel,
      filePath: originalPath,
      duration: speech.audio?.duration || downloaded.meta.durationSeconds,
      textRu: speech.textRu,
      title: downloaded.meta.sourceTitle || candidate.title,
    });
    const visionScore = frames.length
      ? frames.reduce((sum, item) => sum + item.relevant, 0) / frames.length
      : 0;
    const textScore = await scoreTextRelevance(ctx, {
      channel,
      title: downloaded.meta.sourceTitle || candidate.title,
      textRu: speech.textRu,
      transcript: speech.transcript?.text,
    });
    const finalScore = visionScore * 0.35 + textScore.relevant * 0.65;
    const unsafe = frames.some((frame) => frame.watermark || frame.brands || frame.unsafe) || !textScore.onTopic;
    if (unsafe || finalScore < settings.relevanceThreshold) {
      return {
        ok: false,
        reason: unsafe ? 'unsafe_or_branded' : 'low_relevance',
        audit: { visionScore, textScore, finalScore, frames, speech: { language: speech.language, translated: speech.translated } },
      };
    }
    let finalSourcePath = speech.finalPath;
    let finalExt = path.extname(finalSourcePath).slice(1).toLowerCase() || 'mp4';
    let stat = await fs.stat(finalSourcePath);
    if (stat.size > 250 * 1024 * 1024) return { ok: false, reason: 'too_large' };
    const mediaPath = path.join(ctx.storage.mediaDirectory, `${crypto.randomUUID()}.${finalExt}`);
    await fs.copyFile(finalSourcePath, mediaPath);
    if (originalPath !== finalSourcePath) await ctx.storage.removeFile(originalPath).catch(() => {});
    const attribution = videoAttributionLine(
      {
        ...downloaded.meta,
        sourceAuthor: downloaded.meta.sourceAuthor || candidate.author,
        sourceSite: downloaded.meta.sourceSite || candidate.site,
        attributionRequired: downloaded.meta.attributionRequired !== false,
        fallback: false,
      },
      settings.attributionMode
    );
    const videoMeta = {
      ...downloaded.meta,
      sourceUrl: downloaded.meta.sourceUrl || candidate.videoUrl,
      sourceAuthor: downloaded.meta.sourceAuthor || candidate.author || candidate.site || '',
      language: speech.language,
      russian: speech.russian,
      translated: speech.translated,
      transcript: String(speech.transcript?.text || '').slice(0, 4000),
      transcriptRu: String(speech.textRu || '').slice(0, 4000),
      relevanceScore: finalScore,
      visionScore,
      textRelevance: textScore.relevant,
      textReason: textScore.reason,
      frames,
      attributionText: attribution,
      audio: speech.audio,
      speechCheckedAt: new Date().toISOString(),
      fallback: false,
    };
    return {
      ok: true,
      mediaPath,
      mediaMime: 'video/mp4',
      mediaWidth: speech.audio?.width || null,
      mediaHeight: speech.audio?.height || null,
      duration: speech.audio?.duration || null,
      language: speech.language,
      translated: speech.translated,
      transcript: videoMeta.transcript,
      transcriptRu: videoMeta.transcriptRu,
      relevanceScore: finalScore,
      videoMeta,
      audit: { visionScore, textScore, finalScore, frames, speech: { language: speech.language, translated: speech.translated } },
    };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error).slice(0, 250) };
  } finally {
    // temp downloaded file cleanup only if not already moved; handled above
  }
}

export async function discoverSiteCandidates(ctx, channel) {
  const settings = videoSettingsFromChannel(channel);
  if (settings.postsPerDay <= 0) return 0;
  const queries = await generateBriefQueries(ctx, channel);
  const existingRows = (
    await ctx.pool.query(
      'SELECT source_url, source_page_url FROM content_video_queue WHERE channel_id = $1',
      [channel.id]
    )
  ).rows;
  const existing = new Set(
    existingRows.flatMap((row) => [row.source_url, row.source_page_url]).filter(Boolean)
  );
  let added = 0;
  for (const query of queries.slice(0, 4)) {
    let search;
    try {
      search = await testVideoSearch(ctx, {
        channel,
        query,
        overrides: { searchMode: 'all', searchResults: Math.max(5, settings.searchResults), whitelistOnly: false },
      });
    } catch {
      continue;
    }
    for (const candidate of (search.candidates || []).slice(0, Math.max(4, settings.maxAttempts))) {
      if (!candidate?.videoUrl) continue;
      if (existing.has(candidate.videoUrl) || existing.has(candidate.pageUrl)) continue;
      existing.add(candidate.videoUrl);
      added += await storeVideoCandidate(ctx.pool, channel.id, candidate, query);
    }
  }
  return added;
}

export async function materializeVideoCandidate(ctx, channel, row) {
  const settings = videoSettingsFromChannel(channel);
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  const candidate = {
    ...meta,
    videoUrl: row.video_url || meta.videoUrl || '',
    pageUrl: row.source_url || meta.pageUrl || row.video_url || '',
    title: row.title || meta.title || '',
    site: row.source_site || meta.site || '',
    author: meta.author || row.source_site || '',
  };
  if (!candidate.videoUrl) {
    await markCandidateStatus(ctx.pool, row.id, 'failed', 'no_url');
    return { ok: false, reason: 'no_url' };
  }
  const workDir = path.join(ctx.storage.mediaDirectory, `vf-${crypto.randomUUID()}`);
  try {
    const result = await analyzeCandidateForQueue(ctx, { channel, candidate, workDir, settings });
    if (!result.ok) {
      await markCandidateStatus(
        ctx.pool,
        row.id,
        'failed',
        String(result.reason || 'rejected').slice(0, 250)
      );
      return result;
    }
    const inserted = await ctx.pool.query(
      `INSERT INTO content_video_queue
         (channel_id, status, source_url, source_page_url, source_site, source_author, source_license,
          title, duration_seconds, language, translated, transcript, transcript_ru, relevance_score,
          media_path, media_mime, media_width, media_height, video_meta, audit)
       VALUES ($1,'ready',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb)
       RETURNING *`,
      [
        channel.id,
        candidate.videoUrl,
        candidate.pageUrl || '',
        candidate.site || '',
        result.videoMeta.sourceAuthor || candidate.author || '',
        result.videoMeta.sourceLicense || candidate.license || 'unknown',
        result.videoMeta.sourceTitle || candidate.title || '',
        result.duration,
        result.language || '',
        Boolean(result.translated),
        result.transcript || '',
        result.transcriptRu || '',
        result.relevanceScore || 0,
        result.mediaPath,
        result.mediaMime,
        result.mediaWidth,
        result.mediaHeight,
        JSON.stringify(result.videoMeta || {}),
        JSON.stringify(result.audit || {}),
      ]
    );
    await markCandidateStatus(ctx.pool, row.id, 'queued');
    return { ok: true, item: inserted.rows[0], reason: 'queued' };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function searchQueueVideo(ctx, channel) {
  const settings = videoSettingsFromChannel(channel);
  if (settings.postsPerDay <= 0) return { ok: false, reason: 'video_disabled' };
  await discoverSiteCandidates(ctx, channel);
  const candidate = await claimCandidate(ctx.pool, channel.id, 'video');
  if (!candidate) return { ok: false, reason: 'no_candidates' };
  return materializeVideoCandidate(ctx, channel, candidate);
}

export async function videoQueueTick(ctx, options = {}) {
  if (!isQuietHours()) {
    return { skipped: 'outside_quiet_hours', channels: 0, queued: 0, failed: 0, discovered: 0 };
  }
  const { pool } = ctx;
  const channels = (
    await pool.query("SELECT * FROM content_channels WHERE enabled = TRUE AND video_posts_per_day > 0 ORDER BY id")
  ).rows;
  const summary = { channels: channels.length, queued: 0, failed: 0, discovered: 0 };
  for (const channel of channels) {
    try {
      if (!options.skipDiscovery) {
        const pending = await countPendingCandidates(pool, channel.id, 'video');
        if (pending < 12) {
          summary.discovered += await discoverSiteCandidates(ctx, channel).catch(() => 0);
        }
      }
      const count = Number(
        (
          await pool.query(
            "SELECT COUNT(*)::int AS count FROM content_video_queue WHERE channel_id = $1 AND status = 'ready'",
            [channel.id]
          )
        ).rows[0]?.count || 0
      );
      const configuredTarget = Number(process.env.VIDEO_QUEUE_TARGET);
      const target = Math.max(
        1,
        Math.min(
          4,
          Number.isFinite(configuredTarget) && configuredTarget > 0
            ? configuredTarget
            : Math.max(3, Number(channel.video_posts_per_day) || 1)
        )
      );
      let added = 0;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const includePending = count + added < target;
        const candidate = await claimCandidate(pool, channel.id, 'video', { includePending });
        if (!candidate) break;
        const result = await materializeVideoCandidate(ctx, channel, candidate);
        if (result.ok) {
          added += 1;
          summary.queued += 1;
        } else {
          summary.failed += 1;
        }
      }
    } catch {
      summary.failed += 1;
    }
  }
  return summary;
}

export async function videoRefill(ctx, channelId = 0) {
  const { pool } = ctx;
  await purgeExpiredCandidates(pool);
  let discoveredTorrents = 0;
  if (Number(channelId) > 0) {
    discoveredTorrents = await discoverTorrentCandidates(pool, Number(channelId), { env: process.env }).catch(() => 0);
  }
  const tick = await videoQueueTick(ctx, { skipDiscovery: false });
  return { discoveredTorrents, tick };
}

async function videoFileExists(filePath) {
  if (!filePath) return false;
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export async function queuedVideoFileExists(ctx, item) {
  if (!item?.media_path) return false;
  const mediaDirectory = ctx?.storage?.mediaDirectory;
  if (mediaDirectory && !isPathInside(mediaDirectory, item.media_path)) return false;
  return videoFileExists(item.media_path);
}

async function markQueuedVideoMissing(ctx, item, reason = 'media_missing') {
  await ctx.pool.query(
    `UPDATE content_video_queue
     SET status = 'missing', error = $2, updated_at = NOW()
     WHERE id = $1`,
    [item.id, String(reason).slice(0, 250)]
  );
}

async function redownloadQueuedVideo(ctx, item) {
  if (!item?.source_url) return null;
  const channelRows = await ctx.pool.query('SELECT * FROM content_channels WHERE id = $1', [item.channel_id]);
  const channel = channelRows.rows[0];
  if (!channel) return null;
  const settings = videoSettingsFromChannel(channel);
  const candidate = {
    videoUrl: item.source_url,
    pageUrl: item.source_page_url || item.source_url,
    site: item.source_site || hostOf(item.source_url),
    author: item.source_author || item.source_site || '',
    title: item.title || '',
    ytdlp: !/\.(mp4|webm|mov|mkv)(\?|#|$)/i.test(String(item.source_url)),
  };
  try {
    const downloaded = await downloadVideoCandidate(ctx, channel, candidate, {
      ...settings,
      whitelistOnly: false,
      processMode: 'transcode',
    });
    if (!downloaded?.media?.path) return null;
    const meta = {
      ...(item.video_meta && typeof item.video_meta === 'object' ? item.video_meta : {}),
      ...(downloaded.meta && typeof downloaded.meta === 'object' ? downloaded.meta : {}),
    };
    const updated = await ctx.pool.query(
      `UPDATE content_video_queue
       SET media_path = $2, media_mime = $3, media_width = $4, media_height = $5,
           video_meta = $6::jsonb, error = NULL, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        item.id,
        downloaded.media.path,
        downloaded.media.mimeType || item.media_mime || 'video/mp4',
        downloaded.media.width ?? item.media_width ?? null,
        downloaded.media.height ?? item.media_height ?? null,
        JSON.stringify(meta),
      ]
    );
    return updated.rows[0] || null;
  } catch {
    return null;
  }
}

export async function ensureQueuedVideoUsable(ctx, item) {
  if (await queuedVideoFileExists(ctx, item)) return item;
  const restored = await redownloadQueuedVideo(ctx, item);
  if (restored && (await queuedVideoFileExists(ctx, restored))) return restored;
  await markQueuedVideoMissing(ctx, item, 'media_missing');
  if (item?.media_path) await ctx.storage?.removeFile?.(item.media_path).catch?.(() => {});
  return null;
}

export async function consumeQueuedVideo(ctx, post) {
  const { pool } = ctx;
  const attempted = [];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await pool.query(
      `UPDATE content_video_queue
       SET status = 'assigned', post_id = $3, updated_at = NOW()
       WHERE id = (
         SELECT id FROM content_video_queue
         WHERE channel_id = $1
           AND status IN ('ready', 'assigned')
           AND (status = 'ready' OR post_id = $2)
           AND NOT (id = ANY($4::bigint[]))
         ORDER BY CASE WHEN status = 'assigned' AND post_id = $2 THEN 0 ELSE 1 END, id ASC
         LIMIT 1
       )
       RETURNING *`,
      [post.channel_id, post.id, post.id, attempted]
    );
    const item = result.rows[0];
    if (!item) return null;
    attempted.push(Number(item.id));
    const usable = await ensureQueuedVideoUsable(ctx, item);
    if (usable) return usable;
  }
  return null;
}

export async function analyzeUrlForChannel(ctx, { channel, url }) {
  const settings = videoSettingsFromChannel(channel);
  const workDir = path.join(ctx.storage.mediaDirectory, `va-${crypto.randomUUID()}`);
  const host = hostOf(url);
  const candidate = {
    videoUrl: url,
    pageUrl: url,
    site: host,
    author: host,
    title: '',
    attributionRequired: true,
    license: 'unknown',
    ytdlp: !/\.(mp4|webm|mov|mkv)(\?|#|$)/i.test(url),
  };
  try {
    return await analyzeCandidateForQueue(ctx, { channel, candidate, workDir, settings });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
