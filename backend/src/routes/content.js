import fs from 'node:fs';
import { appErrors, fail } from '../errors.js';
import {
  contentChannelBodySchema,
  contentChannelPatchSchema,
  contentNotificationReadSchema,
  contentPlanBodySchema,
  contentPostPatchSchema,
  recurringPostBodySchema,
  recurringPostPatchSchema,
} from '../schemas.js';
import { deleteMaxMessage, unpinMaxMessage } from '../max.js';
import {
  enqueueContentGenerate,
  enqueueContentPublish,
  enqueueContentPlan,
  enqueueContentRegenerateImage,
  enqueueVideoRefill,
} from '../queue.js';
import { listCandidates, setCandidateStatus } from '../content/video-candidates.js';
import { isPathInside } from '../upload.js';
import { createVideoPreviewToken } from '../media-links.js';
import { isValidTimezone } from '../content/scheduling.js';
import { normalizeSlots, publishRecurringNow } from '../recurring.js';
import { refreshRecurringLink } from '../link-preview.js';
import { testVideoSearch } from '../content/video.js';
import { analyzeUrlForChannel, searchQueueVideo } from '../content/video-first.js';
import { fetchNewsItems, newsFeeds } from '../content/news.js';
import { downloadTorrent, searchTorrents } from '../torrent-search.js';
import {
  loadChannel,
  loadPost,
  loadPostWithChannel,
  notify,
  providerClient,
  validateScreenshotMedia,
} from '../content/service.js';

const CHANNEL_FIELD_MAP = {
  title: 'title',
  maxChatId: 'max_chat_id',
  link: 'link',
  enabled: 'enabled',
  timezone: 'timezone',
  scheduleDays: 'schedule_days',
  scheduleTimes: 'schedule_times',
  postsPerMonth: 'posts_per_month',
  dailyCap: 'daily_cap',
  imageSize: 'image_size',
  useFewshot: 'use_fewshot',
  audienceProfile: 'audience_profile',
  webAnalysisEnabled: 'web_analysis_enabled',
  visionModel: 'vision_model',
  searchQueryTemplate: 'search_query_template',
  artDirectorSystemPrompt: 'art_director_system_prompt',
  artDirectorUserTemplate: 'art_director_user_template',
  imagePromptSuffix: 'image_prompt_suffix',
  imageTextTemplate: 'image_text_template',
  imageNoTextTemplate: 'image_no_text_template',
  visionCheckPrompt: 'vision_check_prompt',
  imageCorrectionTemplate: 'image_correction_template',
  paletteCorrectionPrompt: 'palette_correction_prompt',
  planModel: 'plan_model',
  textModel: 'text_model',
  imageModel: 'image_model',
  brandBrief: 'brand_brief',
  planSystemPrompt: 'plan_system_prompt',
  planUserTemplate: 'plan_user_template',
  postSystemPrompt: 'post_system_prompt',
  postUserTemplate: 'post_user_template',
  manifestNote: 'manifest_note',
  imageStylePrompt: 'image_style_prompt',
  imagePromptTemplate: 'image_prompt_template',
  stopPhrases: 'stop_phrases',
  schemeLabels: 'scheme_labels',
  generationLeadHours: 'generation_lead_hours',
  retryDelays: 'retry_delays',
  maxAttempts: 'max_attempts',
  staleAfterMinutes: 'stale_after_minutes',
  videoPostsPerDay: 'video_posts_per_day',
  videoSlots: 'video_slots',
  videoSearchMode: 'video_search_mode',
  videoSites: 'video_sites',
  videoSearchResults: 'video_search_results',
  videoMaxAttempts: 'video_max_attempts',
  videoMinSeconds: 'video_min_seconds',
  videoMaxSeconds: 'video_max_seconds',
  videoProcessMode: 'video_process_mode',
  videoAttributionMode: 'video_attribution_mode',
  videoWhitelistOnly: 'video_whitelist_only',
  videoWhitelistSources: 'video_whitelist_sources',
  videoFallbackCover: 'video_fallback_cover',
  videoRequireSpeech: 'video_require_speech',
  videoMinWords: 'video_min_words',
  videoRelevanceThreshold: 'video_relevance_threshold',
  videoLanguageMode: 'video_language_mode',
  videoTranslateEnabled: 'video_translate_enabled',
  videoTtsEnabled: 'video_tts_enabled',
  videoDownloadMode: 'video_download_mode',
  videoTranscribeSeconds: 'video_transcribe_seconds',
};

function channelResponse(row) {
  return {
    id: Number(row.id),
    title: row.title,
    maxChatId: row.max_chat_id,
    link: row.link || '',
    enabled: Boolean(row.enabled),
    timezone: row.timezone,
    scheduleDays: Array.isArray(row.schedule_days) ? row.schedule_days.map(Number) : [],
    scheduleTimes: Array.isArray(row.schedule_times) ? row.schedule_times : [],
    postsPerMonth: Number(row.posts_per_month),
    dailyCap: Number(row.daily_cap),
    imageSize: row.image_size,
    useFewshot: row.use_fewshot !== false,
    audienceProfile: row.audience_profile || '',
    webAnalysisEnabled: row.web_analysis_enabled !== false,
    visionModel: row.vision_model || '',
    searchQueryTemplate: row.search_query_template || '',
    artDirectorSystemPrompt: row.art_director_system_prompt || '',
    artDirectorUserTemplate: row.art_director_user_template || '',
    imagePromptSuffix: row.image_prompt_suffix || '',
    imageTextTemplate: row.image_text_template || '',
    imageNoTextTemplate: row.image_no_text_template || '',
    visionCheckPrompt: row.vision_check_prompt || '',
    imageCorrectionTemplate: row.image_correction_template || '',
    paletteCorrectionPrompt: row.palette_correction_prompt || '',
    planModel: row.plan_model || '',
    textModel: row.text_model || '',
    imageModel: row.image_model || '',
    brandBrief: row.brand_brief || '',
    planSystemPrompt: row.plan_system_prompt || '',
    planUserTemplate: row.plan_user_template || '',
    postSystemPrompt: row.post_system_prompt || '',
    postUserTemplate: row.post_user_template || '',
    manifestNote: row.manifest_note || '',
    imageStylePrompt: row.image_style_prompt || '',
    imagePromptTemplate: row.image_prompt_template || '',
    stopPhrases: Array.isArray(row.stop_phrases) ? row.stop_phrases : [],
    schemeLabels: Array.isArray(row.scheme_labels) ? row.scheme_labels : [],
    generationLeadHours: Number(row.generation_lead_hours),
    retryDelays: row.retry_delays || '60,300',
    maxAttempts: Number(row.max_attempts),
    staleAfterMinutes: Number(row.stale_after_minutes),
    videoPostsPerDay: Number(row.video_posts_per_day ?? 1),
    videoSlots: Array.isArray(row.video_slots) ? row.video_slots : [],
    videoSearchMode: row.video_search_mode || 'plusvibe',
    videoSites: row.video_sites || '',
    videoSearchResults: Number(row.video_search_results ?? 5),
    videoMaxAttempts: Number(row.video_max_attempts ?? 3),
    videoMinSeconds: Number(row.video_min_seconds ?? 3),
    videoMaxSeconds: Number(row.video_max_seconds ?? 60),
    videoProcessMode: row.video_process_mode || 'transcode',
    videoAttributionMode: row.video_attribution_mode || 'auto',
    videoWhitelistOnly: Boolean(row.video_whitelist_only),
    videoWhitelistSources: row.video_whitelist_sources || '',
    videoFallbackCover: row.video_fallback_cover !== false,
    videoRequireSpeech: row.video_require_speech !== false,
    videoMinWords: Number(row.video_min_words ?? 20),
    videoRelevanceThreshold: Number(row.video_relevance_threshold ?? 0.7),
    videoLanguageMode: row.video_language_mode || 'ru_or_translate',
    videoTranslateEnabled: row.video_translate_enabled !== false,
    videoTtsEnabled: row.video_tts_enabled !== false,
    videoDownloadMode: row.video_download_mode || 'clip',
    videoTranscribeSeconds: Number(row.video_transcribe_seconds ?? 40),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function previewText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function postListResponse(row) {
  return {
    id: Number(row.id),
    channelId: Number(row.channel_id),
    month: row.month,
    publishAt: row.publish_at,
    topic: row.topic,
    ctype: row.ctype,
    isManifest: Boolean(row.is_manifest),
    status: row.status,
    title: row.title || '',
    textPreview: previewText(row.text),
    hasMedia: Boolean(row.media_path),
    mediaMime: row.media_mime || null,
    version: Number(row.version),
    generationAttempts: Number(row.generation_attempts || 0),
    sendAttempts: Number(row.send_attempts || 0),
    uploadProgress: Number(row.upload_progress || 0),
    uploadStage: row.upload_stage || '',
    retryAt: row.retry_at,
    maxMessageId: row.max_message_id || null,
    pinned: Boolean(row.pinned),
    videoMeta: row.video_meta && typeof row.video_meta === 'object' ? row.video_meta : {},
    imageMeta: row.image_meta && typeof row.image_meta === 'object' ? row.image_meta : {},
    error: row.error || null,
    generatedAt: row.generated_at,
    sentAt: row.sent_at,
  };
}

function postDetailResponse(row, versions) {
  return {
    ...postListResponse(row),
    text: row.text || '',
    mediaWidth: row.media_width || null,
    mediaHeight: row.media_height || null,
    versions: versions.map((version) => ({
      id: Number(version.id),
      version: Number(version.version),
      topic: version.topic || '',
      title: version.title || '',
      textPreview: previewText(version.text),
      hasMedia: Boolean(version.media_path),
      createdAt: version.created_at,
    })),
  };
}

function recurringResponse(row) {
  return {
    id: Number(row.id),
    title: row.title || '',
    text: row.text || '',
    hasMedia: Boolean(row.media_path),
    mediaMime: row.media_mime || null,
    mediaLocked: Boolean(row.media_locked),
    sourceUrl: row.source_url || '',
    linkTitle: row.link_title || '',
    linkDescription: row.link_description || '',
    linkImageUrl: row.link_image_url || '',
    linkFetchedAt: row.link_fetched_at || null,
    linkError: row.link_error || null,
    maxChatId: row.max_chat_id,
    timezone: row.timezone,
    slots: normalizeSlots(row.slots),
    enabled: Boolean(row.enabled),
    lastSlotKey: row.last_slot_key || null,
    lastMessageId: row.last_message_id || null,
    lastPostedAt: row.last_posted_at,
    lastError: row.last_error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function notificationResponse(row) {
  return {
    id: Number(row.id),
    channelId: row.channel_id ? Number(row.channel_id) : null,
    postId: row.post_id ? Number(row.post_id) : null,
    level: row.level,
    code: row.code,
    params: row.params && typeof row.params === 'object' ? row.params : {},
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

async function withTransaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function validateChannelTimezone(body) {
  if (body.timezone !== undefined && !isValidTimezone(body.timezone)) {
    throw appErrors.validationField('timezone', 'Invalid timezone');
  }
}

export function registerContentRoutes(app, ctx) {
  const { pool, config, auth, queue, heavyQueue, storage } = ctx;

  async function admin(request) {
    return auth.requireRole(request, ['admin']);
  }

  async function logAction(authInfo, action, entity, entityId, payload = {}) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [authInfo.maxUserId || 'admin-token', action, entity, entityId ? String(entityId) : null, JSON.stringify(payload)]
      )
      .catch(() => {});
  }

  app.get('/api/admin/content/channels', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM content_channels ORDER BY id ASC');
    return {
      channels: result.rows.map(channelResponse),
      provider: {
        configured: Boolean(config.plusvibeApiKey),
        baseUrl: config.plusvibeBaseUrl,
        models: {
          plan: config.plusvibePlanModel,
          text: config.plusvibeTextModel,
          image: config.plusvibeImageModel,
        },
      },
    };
  });

  app.post('/api/admin/content/channels', { schema: { body: contentChannelBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const body = request.body;
    validateChannelTimezone(body);
    const baseResult = await pool.query('SELECT * FROM content_channels ORDER BY id ASC LIMIT 1');
    const base = baseResult.rows[0] || {};
    const columns = [];
    const values = [];
    const add = (column, value) => {
      values.push(value);
      columns.push(`${column}`);
    };
    const pick = (camel, fallback) => (body[camel] !== undefined ? body[camel] : fallback);
    add('title', body.title);
    add('max_chat_id', body.maxChatId);
    add('link', pick('link', ''));
    add('enabled', pick('enabled', true));
    add('timezone', pick('timezone', base.timezone || 'Asia/Krasnoyarsk'));
    add('schedule_days', pick('scheduleDays', base.schedule_days || [1, 2, 3, 4, 5, 6, 7]));
    add('schedule_times', pick('scheduleTimes', base.schedule_times || ['10:00', '14:00', '20:00']));
    add('posts_per_month', pick('postsPerMonth', base.posts_per_month ?? 90));
    add('daily_cap', pick('dailyCap', base.daily_cap ?? 3));
    add('image_size', pick('imageSize', base.image_size || '1792x1024'));
    add('use_fewshot', pick('useFewshot', base.use_fewshot ?? true));
    add('audience_profile', pick('audienceProfile', base.audience_profile || ''));
    add('web_analysis_enabled', pick('webAnalysisEnabled', base.web_analysis_enabled ?? true));
    add('vision_model', pick('visionModel', base.vision_model || ''));
    add('search_query_template', pick('searchQueryTemplate', base.search_query_template || ''));
    add('art_director_system_prompt', pick('artDirectorSystemPrompt', base.art_director_system_prompt || ''));
    add('art_director_user_template', pick('artDirectorUserTemplate', base.art_director_user_template || ''));
    add('image_prompt_suffix', pick('imagePromptSuffix', base.image_prompt_suffix || ''));
    add('image_text_template', pick('imageTextTemplate', base.image_text_template || ''));
    add('image_no_text_template', pick('imageNoTextTemplate', base.image_no_text_template || ''));
    add('vision_check_prompt', pick('visionCheckPrompt', base.vision_check_prompt || ''));
    add('image_correction_template', pick('imageCorrectionTemplate', base.image_correction_template || ''));
    add('palette_correction_prompt', pick('paletteCorrectionPrompt', base.palette_correction_prompt || ''));
    add('plan_model', pick('planModel', base.plan_model || ''));
    add('text_model', pick('textModel', base.text_model || ''));
    add('image_model', pick('imageModel', base.image_model || ''));
    add('brand_brief', pick('brandBrief', base.brand_brief || ''));
    add('plan_system_prompt', pick('planSystemPrompt', base.plan_system_prompt || ''));
    add('plan_user_template', pick('planUserTemplate', base.plan_user_template || ''));
    add('post_system_prompt', pick('postSystemPrompt', base.post_system_prompt || ''));
    add('post_user_template', pick('postUserTemplate', base.post_user_template || ''));
    add('manifest_note', pick('manifestNote', base.manifest_note || ''));
    add('image_style_prompt', pick('imageStylePrompt', base.image_style_prompt || ''));
    add('image_prompt_template', pick('imagePromptTemplate', base.image_prompt_template || ''));
    add('stop_phrases', pick('stopPhrases', base.stop_phrases || []));
    add('scheme_labels', pick('schemeLabels', base.scheme_labels || []));
    add('generation_lead_hours', pick('generationLeadHours', base.generation_lead_hours ?? 36));
    add('retry_delays', pick('retryDelays', base.retry_delays || '60,300'));
    add('max_attempts', pick('maxAttempts', base.max_attempts ?? 3));
    add('stale_after_minutes', pick('staleAfterMinutes', base.stale_after_minutes ?? 120));
    add('video_posts_per_day', pick('videoPostsPerDay', base.video_posts_per_day ?? 1));
    add('video_slots', pick('videoSlots', base.video_slots || []));
    add('video_search_mode', pick('videoSearchMode', base.video_search_mode || 'plusvibe'));
    add('video_sites', pick('videoSites', base.video_sites || ''));
    add('video_search_results', pick('videoSearchResults', base.video_search_results ?? 5));
    add('video_max_attempts', pick('videoMaxAttempts', base.video_max_attempts ?? 3));
    add('video_min_seconds', pick('videoMinSeconds', base.video_min_seconds ?? 3));
    add('video_max_seconds', pick('videoMaxSeconds', base.video_max_seconds ?? 60));
    add('video_process_mode', pick('videoProcessMode', base.video_process_mode || 'transcode'));
    add('video_attribution_mode', pick('videoAttributionMode', base.video_attribution_mode || 'auto'));
    add('video_whitelist_only', pick('videoWhitelistOnly', base.video_whitelist_only ?? false));
    add('video_whitelist_sources', pick('videoWhitelistSources', base.video_whitelist_sources || ''));
    add('video_fallback_cover', pick('videoFallbackCover', base.video_fallback_cover ?? true));
    add('video_require_speech', pick('videoRequireSpeech', base.video_require_speech ?? true));
    add('video_min_words', pick('videoMinWords', base.video_min_words ?? 20));
    add('video_relevance_threshold', pick('videoRelevanceThreshold', base.video_relevance_threshold ?? 0.7));
    add('video_language_mode', pick('videoLanguageMode', base.video_language_mode || 'ru_or_translate'));
    add('video_translate_enabled', pick('videoTranslateEnabled', base.video_translate_enabled ?? true));
    add('video_tts_enabled', pick('videoTtsEnabled', base.video_tts_enabled ?? true));
    add('video_download_mode', pick('videoDownloadMode', base.video_download_mode || 'clip'));
    add('video_transcribe_seconds', pick('videoTranscribeSeconds', base.video_transcribe_seconds ?? 40));
    try {
      const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
      const result = await pool.query(
        `INSERT INTO content_channels (${columns.join(', ')}) VALUES (${placeholders}) RETURNING *`,
        values
      );
      await logAction(authInfo, 'content.channel.created', 'content_channel', result.rows[0].id, {
        maxChatId: body.maxChatId,
      });
      return reply.code(201).send({ channel: channelResponse(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({ code: 'content.channel_duplicate', message: 'Channel already exists' });
      }
      throw error;
    }
  });

  app.patch(
    '/api/admin/content/channels/:id',
    { schema: { body: contentChannelPatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const channelId = Number(request.params.id);
      const body = request.body;
      validateChannelTimezone(body);
      const fields = [];
      const values = [];
      for (const [camel, column] of Object.entries(CHANNEL_FIELD_MAP)) {
        if (body[camel] === undefined) continue;
        values.push(body[camel]);
        fields.push(`${column} = $${values.length}`);
      }
      if (!fields.length) throw appErrors.validation();
      fields.push('updated_at = NOW()');
      values.push(channelId);
      try {
        const result = await pool.query(
          `UPDATE content_channels SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
          values
        );
        if (!result.rows.length) throw appErrors.contentChannelNotFound();
        await logAction(authInfo, 'content.channel.updated', 'content_channel', channelId, {
          fields: Object.keys(body),
        });
        return { channel: channelResponse(result.rows[0]) };
      } catch (error) {
        if (error.code === '23505') {
          return reply.code(409).send({ code: 'content.channel_duplicate', message: 'Channel already exists' });
        }
        throw error;
      }
    }
  );

  app.delete('/api/admin/content/channels/:id', async (request, reply) => {
    const authInfo = await admin(request);
    const channelId = Number(request.params.id);
    const count = await pool.query(
      'SELECT COUNT(*)::int AS count FROM content_posts WHERE channel_id = $1',
      [channelId]
    );
    if (Number(count.rows[0]?.count) > 0) {
      return reply.code(409).send({ code: 'content.channel_has_posts', message: 'Channel has posts' });
    }
    const result = await pool.query('DELETE FROM content_channels WHERE id = $1 RETURNING id', [channelId]);
    if (!result.rows.length) throw appErrors.contentChannelNotFound();
    await logAction(authInfo, 'content.channel.deleted', 'content_channel', channelId);
    return { ok: true };
  });

  app.post('/api/admin/content/video/test', async (request) => {
    await admin(request);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const channelId = Number(body.channelId);
    if (!Number.isInteger(channelId) || channelId <= 0) {
      throw appErrors.validationField('channelId', 'channelId is required');
    }
    const channel = await loadChannel(pool, channelId);
    if (!channel) throw appErrors.contentChannelNotFound();
    const query = String(body.query || '').trim();
    if (!query) throw appErrors.validationField('query', 'query is required');
    const overrides = {};
    if (body.mode) overrides.searchMode = String(body.mode);
    if (body.sites !== undefined) {
      overrides.sites = Array.isArray(body.sites)
        ? body.sites.map(String)
        : String(body.sites || '')
            .split(/[\n,;]+/)
            .map((item) => item.trim())
            .filter(Boolean);
    }
    if (body.whitelistOnly !== undefined) overrides.whitelistOnly = Boolean(body.whitelistOnly);
    if (body.whitelistSources !== undefined) {
      overrides.whitelistSources = String(body.whitelistSources || '')
        .split(/[\n,;]+/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
    }
    if (body.results !== undefined) overrides.searchResults = Number(body.results) || 5;
    const result = await testVideoSearch(ctx, { channel, query, overrides });
    return result;
  });

  app.post('/api/admin/content/video/analyze', async (request) => {
    await admin(request);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const channelId = Number(body.channelId);
    const url = String(body.url || '').trim();
    if (!Number.isInteger(channelId) || channelId <= 0) throw appErrors.validationField('channelId', 'channelId is required');
    if (!url) throw appErrors.validationField('url', 'url is required');
    const channel = await loadChannel(pool, channelId);
    if (!channel) throw appErrors.contentChannelNotFound();
    return analyzeUrlForChannel(ctx, { channel, url });
  });

  app.post('/api/admin/content/video/queue/search', async (request) => {
    await admin(request);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const channelId = Number(body.channelId);
    if (!Number.isInteger(channelId) || channelId <= 0) throw appErrors.validationField('channelId', 'channelId is required');
    const channel = await loadChannel(pool, channelId);
    if (!channel) throw appErrors.contentChannelNotFound();
    const result = await searchQueueVideo(ctx, channel);
    return result.ok ? { ok: true, item: { id: Number(result.item.id), title: result.item.title, relevanceScore: Number(result.item.relevance_score), translated: Boolean(result.item.translated), language: result.item.language } } : result;
  });

  app.get('/api/admin/content/video/candidates', async (request) => {
    await admin(request);
    const channelId = Number(request.query?.channelId);
    if (!Number.isInteger(channelId) || channelId <= 0) {
      throw appErrors.validationField('channelId', 'channelId is required');
    }
    const candidates = await listCandidates(pool, channelId);
    return { candidates };
  });

  app.post('/api/admin/content/video/candidates/:id/approve', async (request) => {
    const authInfo = await admin(request);
    const candidateId = Number(request.params.id);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const channelId = Number(body.channelId);
    if (!Number.isInteger(candidateId) || candidateId <= 0) {
      throw appErrors.validationField('candidateId', 'candidateId is required');
    }
    if (!Number.isInteger(channelId) || channelId <= 0) {
      throw appErrors.validationField('channelId', 'channelId is required');
    }
    const row = await setCandidateStatus(pool, channelId, candidateId, 'approved');
    if (!row) throw appErrors.mediaMissing();
    await enqueueVideoRefill(heavyQueue, channelId);
    await logAction(authInfo, 'content.video_candidate.approve', 'video_candidate', candidateId, { channelId });
    return { ok: true };
  });

  app.post('/api/admin/content/video/candidates/:id/reject', async (request) => {
    const authInfo = await admin(request);
    const candidateId = Number(request.params.id);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const channelId = Number(body.channelId);
    if (!Number.isInteger(candidateId) || candidateId <= 0) {
      throw appErrors.validationField('candidateId', 'candidateId is required');
    }
    if (!Number.isInteger(channelId) || channelId <= 0) {
      throw appErrors.validationField('channelId', 'channelId is required');
    }
    const row = await setCandidateStatus(pool, channelId, candidateId, 'rejected');
    if (!row) throw appErrors.mediaMissing();
    await logAction(authInfo, 'content.video_candidate.reject', 'video_candidate', candidateId, { channelId });
    return { ok: true };
  });

  app.delete('/api/admin/content/video/:id', async (request) => {
    const authInfo = await admin(request);
    const videoId = Number(request.params.id);
    if (!Number.isInteger(videoId) || videoId <= 0) {
      throw appErrors.validationField('videoId', 'videoId is required');
    }
    const found = await pool.query('SELECT * FROM content_video_queue WHERE id = $1', [videoId]);
    const item = found.rows[0];
    if (!item) throw appErrors.mediaMissing();
    const channelId = Number(item.channel_id);
    if (item.post_id) {
      const postResult = await pool.query('SELECT id, status FROM content_posts WHERE id = $1', [item.post_id]);
      const post = postResult.rows[0];
      if (post && post.status !== 'sent') {
        await pool.query(
          `UPDATE content_posts
           SET status = 'planned', media_path = NULL, media_mime = NULL, media_width = NULL, media_height = NULL,
               video_meta = '{}'::jsonb, error = NULL, retry_at = NOW(), upload_progress = 0, upload_stage = '',
               generation_attempts = 0, updated_at = NOW()
           WHERE id = $1 AND status <> 'sent'`,
          [post.id]
        );
      }
    }
    await pool.query('DELETE FROM content_video_queue WHERE id = $1', [videoId]);
    if (item.media_path && storage) {
      await storage.removeFile(item.media_path).catch(() => {});
    }
    await enqueueVideoRefill(heavyQueue, channelId);
    await logAction(authInfo, 'content.video.rejected', 'content_video_queue', videoId, {
      channelId,
      postId: item.post_id || null,
      title: item.title || '',
    });
    return { ok: true, refillQueued: Boolean(heavyQueue) };
  });

  app.get('/api/admin/content/video/status', async (request) => {
    await admin(request);
    const channelId = Number(request.query?.channelId);
    if (!Number.isInteger(channelId) || channelId <= 0) {
      throw appErrors.validationField('channelId', 'channelId is required');
    }
    const channel = await loadChannel(pool, channelId);
    if (!channel) throw appErrors.contentChannelNotFound();
    await pool.query(
      `DELETE FROM content_video_queue q
       USING content_posts p
       WHERE q.post_id = p.id AND p.status = 'sent' AND q.channel_id = $1`,
      [channelId]
    );
    const [queueResult, postsResult] = await Promise.all([
      pool.query(
        `SELECT q.id, q.status, q.post_id, q.source_site, q.source_url, q.title, q.duration_seconds,
                q.media_path, q.media_mime, q.video_meta, q.error, q.updated_at,
                p.topic AS post_topic, p.publish_at AS post_publish_at, p.status AS post_status
         FROM content_video_queue q
         LEFT JOIN content_posts p ON p.id = q.post_id
         WHERE q.channel_id = $1
         ORDER BY q.id DESC
         LIMIT 50`,
        [channelId]
      ),
      pool.query(
        `SELECT id, status, topic, title, publish_at, media_path, media_mime,
                error, retry_at, video_meta, upload_progress, upload_stage
         FROM content_posts
         WHERE channel_id = $1 AND ctype = 'video'
           AND status IN ('planned', 'ready', 'generating', 'sending')
         ORDER BY publish_at ASC NULLS LAST, id ASC
         LIMIT 40`,
        [channelId]
      ),
    ]);
    const queue = queueResult.rows.map((row) => {
      const id = Number(row.id);
      const preview = row.media_path
        ? createVideoPreviewToken(id, { secret: config.adminToken })
        : null;
      return {
        id,
        status: row.status,
        postId: row.post_id ? Number(row.post_id) : null,
        post: row.post_id
          ? {
              id: Number(row.post_id),
              topic: row.post_topic || '',
              publishAt: row.post_publish_at || null,
              status: row.post_status || '',
            }
          : null,
        slot: null,
        sourceSite: row.source_site || '',
        sourceUrl: row.source_url || '',
        title: row.title || '',
        durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
        mediaMime: row.media_mime || null,
        compression: row.video_meta?.compression || null,
        error: row.error || null,
        previewUrl: preview
          ? `/api/media/video/${id}?token=${encodeURIComponent(preview.token)}`
          : null,
        previewExpiresAt: preview?.expiresAt || null,
        updatedAt: row.updated_at,
      };
    });
    const assignedPostIds = new Set(
      queue.filter((item) => item.status === 'assigned' && item.postId).map((item) => item.postId)
    );
    const plannedSlots = postsResult.rows
      .filter((row) => row.status === 'planned' && !assignedPostIds.has(Number(row.id)))
      .map((row) => ({ id: Number(row.id), topic: row.topic || '', publishAt: row.publish_at || null }));
    queue
      .filter((item) => item.status === 'ready')
      .sort((a, b) => a.id - b.id)
      .forEach((item, index) => {
        item.slot = plannedSlots[index] || null;
      });
    const counts = {
      ready: queue.filter((item) => item.status === 'ready').length,
      assigned: queue.filter((item) => item.status === 'assigned').length,
      failed: queue.filter((item) => item.status === 'failed').length,
      missing: queue.filter((item) => item.status === 'missing').length,
    };
    const target = Number(process.env.VIDEO_QUEUE_TARGET) || Math.max(3, Number(channel.video_posts_per_day) || 1);
    const posts = postsResult.rows.map((row) => ({
      id: Number(row.id),
      status: row.status,
      topic: row.topic || '',
      title: row.title || '',
      publishAt: row.publish_at,
      hasVideo: String(row.media_mime || '').startsWith('video/'),
      hasMedia: Boolean(row.media_path),
      mediaMime: row.media_mime || null,
      fallback: Boolean(row.video_meta?.fallback),
      fallbackReason: row.video_meta?.reason || null,
      error: row.error || null,
      retryAt: row.retry_at || null,
      uploadProgress: Number(row.upload_progress || 0),
      uploadStage: row.upload_stage || '',
    }));
    return {
      channelId,
      settings: {
        videoPostsPerDay: Number(channel.video_posts_per_day ?? 1),
        videoDownloadMode: channel.video_download_mode || 'clip',
        videoMaxSeconds: Number(channel.video_max_seconds ?? 600),
        videoTranscribeSeconds: Number(channel.video_transcribe_seconds ?? 40),
        videoMaxHeight: Number(process.env.VIDEO_MAX_HEIGHT) || 360,
        videoQueueTarget: target,
      },
      counts: { ...counts, target },
      queue: queue.filter(
        (item) =>
          item.status === 'ready' ||
          item.status === 'assigned' ||
          item.status === 'failed' ||
          item.status === 'missing'
      ),
      posts,
    };
  });

  app.get('/api/admin/content/news', async (request) => {
    await admin(request);
    const limit = Math.min(50, Math.max(1, Number(request.query?.limit) || 20));
    const items = await fetchNewsItems({ limit });
    return { feeds: newsFeeds(), items };
  });

  app.get('/api/admin/content/torrents/search', async (request) => {
    await admin(request);
    const query = String(request.query?.q || request.query?.query || '').trim();
    if (!query) throw appErrors.validationField('query', 'query is required');
    if (query.length > 200) throw appErrors.validationField('query', 'query is too long');
    const limit = Math.min(50, Math.max(1, Number(request.query?.limit) || 20));
    return searchTorrents(query, { limit, env: process.env });
  });

  app.post('/api/admin/content/torrents/download', async (request) => {
    const authInfo = await admin(request);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    try {
      const result = await downloadTorrent(body, process.env);
      await logAction(authInfo, 'content.torrent.download', 'torrent', result.hash || result.id || null, {
        source: result.source,
        provider: result.provider,
        title: result.title,
      });
      return result;
    } catch (error) {
      throw fail('content.torrent_download_failed', 502, String(error?.message || error));
    }
  });

  app.post('/api/admin/content/channels/:id/check-provider', async (request) => {
    await admin(request);
    const channelId = Number(request.params.id);
    const channel = await loadChannel(pool, channelId);
    if (!channel) throw appErrors.contentChannelNotFound();
    const client = providerClient(ctx);
    if (!client.configured) {
      return { ok: false, code: 'content.provider_not_configured' };
    }
    try {
      const balance = await client.getBalance();
      return { ok: true, balance: balance.balance, raw: balance.raw };
    } catch (error) {
      return { ok: false, code: error?.code || 'content.provider_error', status: error?.status || 502 };
    }
  });

  app.get('/api/admin/content/posts', async (request) => {
    await admin(request);
    const channelId = Number(request.query?.channelId);
    if (!Number.isInteger(channelId) || channelId <= 0) {
      throw appErrors.validationField('channelId', 'channelId is required');
    }
    const month = typeof request.query?.month === 'string' ? request.query.month : '';
    const result = await pool.query(
      `SELECT * FROM content_posts
       WHERE channel_id = $1 AND ($2 = '' OR month = $2)
       ORDER BY publish_at ASC
       LIMIT 500`,
      [channelId, month]
    );
    return { posts: result.rows.map(postListResponse), month };
  });

  app.get('/api/admin/content/posts/:id', async (request) => {
    await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPost(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    const versions = await pool.query(
      'SELECT * FROM content_post_versions WHERE post_id = $1 ORDER BY version DESC LIMIT 20',
      [postId]
    );
    return { post: postDetailResponse(post, versions.rows) };
  });

  app.patch(
    '/api/admin/content/posts/:id',
    { schema: { body: contentPostPatchSchema } },
    async (request) => {
      const authInfo = await admin(request);
      const postId = Number(request.params.id);
      const body = request.body;
      const updated = await withTransaction(pool, async (db) => {
        const currentResult = await db.query('SELECT * FROM content_posts WHERE id = $1 FOR UPDATE', [postId]);
        const current = currentResult.rows[0];
        if (!current) throw appErrors.contentPostNotFound();
        if (current.status === 'generating' || current.status === 'sending') {
          throw appErrors.contentPostBusy();
        }
        const next = {
          topic: body.topic !== undefined ? String(body.topic).trim() : current.topic,
          title: body.title !== undefined ? String(body.title).trim() : current.title,
          text: body.text !== undefined ? String(body.text).trim() : current.text,
          ctype: body.ctype !== undefined ? body.ctype : current.ctype,
        };
        const contentChanged =
          next.topic !== current.topic ||
          next.title !== current.title ||
          next.text !== current.text ||
          next.ctype !== current.ctype;
        if (!contentChanged) {
          return { post: current, republish: false };
        }
        const hadContent = Boolean(String(current.text || '').trim() || current.media_path);
        if (hadContent) {
          await db.query(
            `INSERT INTO content_post_versions (post_id, version, topic, title, text, media_path)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (post_id, version) DO NOTHING`,
            [postId, Number(current.version) || 1, current.topic, current.title, current.text, current.media_path]
          );
        }
        const nextVersion = hadContent ? (Number(current.version) || 1) + 1 : 1;
        let nextStatus = current.status;
        let retryAt = current.retry_at;
        if (body.ctype !== undefined && body.ctype !== current.ctype) {
          nextStatus = 'planned';
          retryAt = null;
        } else if (body.text !== undefined && body.text !== current.text) {
          if (['planned', 'failed'].includes(current.status) && next.text) {
            nextStatus = 'ready';
            retryAt = null;
          }
        }
        const result = await db.query(
          `UPDATE content_posts
           SET topic = $2::text, title = $3::text, text = $4::text, ctype = $5::text, version = $6::int,
               status = $7::text, retry_at = $8::timestamptz,
               send_attempts = CASE WHEN $7::text = 'ready' AND $2::text IS NOT NULL THEN 0 ELSE send_attempts END,
               generation_attempts = CASE WHEN $7::text = 'planned' THEN 0 ELSE generation_attempts END,
               error = NULL, updated_at = NOW()
           WHERE id = $1
           RETURNING *`,
          [postId, next.topic, next.title, next.text, next.ctype, nextVersion, nextStatus, retryAt]
        );
        const saved = result.rows[0];
        await db.query(
          `INSERT INTO content_post_versions (post_id, version, topic, title, text, media_path)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (post_id, version) DO NOTHING`,
          [postId, saved.version, saved.topic, saved.title, saved.text, saved.media_path]
        );
        return { post: saved, republish: current.status === 'sent' };
      });
      await logAction(authInfo, 'content.post.updated', 'content_post', postId, {
        fields: Object.keys(body),
      });
      if (updated.republish && queue) {
        await enqueueContentPublish(queue, { postId, republish: true }).catch(() => {});
      }
      return { post: postListResponse(updated.post), republishQueued: updated.republish };
    }
  );

  app.post('/api/admin/content/posts/:id/assign-video', async (request, reply) => {
    const authInfo = await admin(request);
    const postId = Number(request.params.id);
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const videoQueueId = Number(body.videoQueueId || body.queueId);
    if (!Number.isInteger(videoQueueId) || videoQueueId <= 0) {
      throw appErrors.validationField('videoQueueId', 'videoQueueId is required');
    }
    const post = await loadPostWithChannel(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    if (post.status === 'generating' || post.status === 'sending') throw appErrors.contentPostBusy();
    if (post.status === 'cancelled') {
      return reply.code(409).send({ code: 'content.post_cancelled', message: 'Post is cancelled' });
    }
    if (!config.plusvibeApiKey) throw appErrors.contentProviderNotConfigured();
    const db = await pool.connect();
    let assigned;
    try {
      await db.query('BEGIN');
      const queueItem = await db.query(
        `SELECT * FROM content_video_queue
         WHERE id = $1 AND channel_id = $2 AND status = 'ready'
         FOR UPDATE`,
        [videoQueueId, post.channel_id]
      );
      if (!queueItem.rows[0]) {
        throw fail('content.video_not_ready', 409, 'Video is not available in ready queue');
      }
      assigned = queueItem.rows[0];
      await db.query(
        `UPDATE content_video_queue SET status = 'ready', post_id = NULL, updated_at = NOW()
         WHERE post_id = $1 AND id <> $2 AND status = 'assigned'`,
        [postId, videoQueueId]
      );
      await db.query(
        `UPDATE content_video_queue SET status = 'assigned', post_id = $2, updated_at = NOW()
         WHERE id = $1`,
        [videoQueueId, postId]
      );
      await db.query(
        `UPDATE content_posts
         SET ctype = 'video', media_path = $2, media_mime = $3, media_width = $4, media_height = $5,
             video_meta = $6::jsonb, status = 'planned', error = NULL, retry_at = NULL,
             upload_progress = 0, upload_stage = '', updated_at = NOW()
         WHERE id = $1`,
        [
          postId,
          assigned.media_path,
          assigned.media_mime || 'video/mp4',
          assigned.media_width || null,
          assigned.media_height || null,
          JSON.stringify(assigned.video_meta || {}),
        ]
      );
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
    await enqueueContentGenerate(queue, { postId });
    await logAction(authInfo, 'content.post.assign_video', 'content_post', postId, {
      videoQueueId,
      videoTitle: assigned.title || '',
    });
    return reply.code(202).send({ queued: true, videoQueueId, title: assigned.title || '' });
  });

  app.post('/api/admin/content/posts/:id/regenerate', async (request, reply) => {
    const authInfo = await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPost(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    if (post.status === 'generating' || post.status === 'sending') throw appErrors.contentPostBusy();
    if (post.status === 'cancelled') {
      return reply.code(409).send({ code: 'content.post_cancelled', message: 'Post is cancelled' });
    }
    if (!config.plusvibeApiKey) throw appErrors.contentProviderNotConfigured();
    const republish = post.status === 'sent';
    await enqueueContentGenerate(queue, { postId, republish });
    await logAction(authInfo, 'content.post.regenerate', 'content_post', postId, { republish });
    return reply.code(202).send({ queued: true, republish });
  });

  app.post('/api/admin/content/posts/:id/regenerate-image', async (request, reply) => {
    const authInfo = await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPost(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    const canGenerateImage =
      post.ctype === 'post' || (post.ctype === 'screenshot' && !post.media_path);
    if (!canGenerateImage) {
      return reply.code(409).send({ code: 'content.image_not_supported', message: 'Image regenerate is only for post type' });
    }
    if (post.status === 'generating' || post.status === 'sending') throw appErrors.contentPostBusy();
    if (!String(post.text || '').trim()) throw appErrors.contentPostNotReady();
    if (!config.plusvibeApiKey) throw appErrors.contentProviderNotConfigured();
    if (!queue) throw appErrors.serviceUnavailable();
    await enqueueContentRegenerateImage(queue, { postId });
    await logAction(authInfo, 'content.post.regenerate_image', 'content_post', postId);
    return reply.code(202).send({ queued: true });
  });

  app.post('/api/admin/content/posts/:id/publish', async (request, reply) => {
    const authInfo = await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPost(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    if (post.status === 'generating' || post.status === 'sending') throw appErrors.contentPostBusy();
    if (post.status === 'sent') {
      await enqueueContentPublish(queue, { postId, republish: true });
      await logAction(authInfo, 'content.post.republish', 'content_post', postId);
      return reply.code(202).send({ queued: true, republish: true });
    }
    if (!String(post.text || '').trim()) throw appErrors.contentPostNotReady();
    await pool.query(
      `UPDATE content_posts
       SET status = 'ready', publish_at = LEAST(publish_at, NOW()), retry_at = NULL,
           send_attempts = 0, error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [postId]
    );
    await enqueueContentPublish(queue, { postId });
    await logAction(authInfo, 'content.post.publish_now', 'content_post', postId);
    return reply.code(202).send({ queued: true });
  });

  app.delete('/api/admin/content/posts/:id', async (request) => {
    const authInfo = await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPostWithChannel(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    if (post.max_message_id) {
      try {
        await deleteMaxMessage(post.max_message_id, config.botToken, config.messagesUrl);
      } catch (error) {
        if (error?.status !== 404) {
          throw fail('content.max_delete_failed', 502, String(error?.message || error));
        }
      }
    }
    if (post.pinned) {
      await unpinMaxMessage(post.max_chat_id, config.botToken, config.messagesUrl).catch(() => {});
    }
    await pool.query('DELETE FROM content_posts WHERE id = $1', [postId]);
    if (post.media_path && storage) {
      await storage.removeFile(post.media_path).catch(() => {});
    }
    await logAction(authInfo, 'content.post.deleted', 'content_post', postId, { topic: post.topic });
    return { ok: true };
  });

  app.post('/api/admin/content/posts/:id/screenshot', async (request, reply) => {
    const authInfo = await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPost(pool, postId);
    if (!post) throw appErrors.contentPostNotFound();
    if (post.status === 'generating' || post.status === 'sending') throw appErrors.contentPostBusy();
    const file = await request.file();
    if (!file || !file.file) {
      return reply.code(400).send({ code: 'validation.screenshot', message: 'Screenshot file is required' });
    }
    const processed = await storage.processImage(file.file);
    if (!validateScreenshotMedia(processed)) {
      await storage.removeFile(processed.filePath).catch(() => {});
      return reply
        .code(400)
        .send({ code: 'validation.screenshot', message: 'Screenshot is too small (min 720px short side)' });
    }
    const oldMediaPath = post.media_path;
    const updated = await withTransaction(pool, async (db) => {
      const currentResult = await db.query('SELECT * FROM content_posts WHERE id = $1 FOR UPDATE', [postId]);
      const current = currentResult.rows[0];
      if (!current) throw appErrors.contentPostNotFound();
      const hadContent = Boolean(String(current.text || '').trim() || current.media_path);
      if (hadContent) {
        await db.query(
          `INSERT INTO content_post_versions (post_id, version, topic, title, text, media_path)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (post_id, version) DO NOTHING`,
          [postId, Number(current.version) || 1, current.topic, current.title, current.text, current.media_path]
        );
      }
      const nextVersion = hadContent ? (Number(current.version) || 1) + 1 : 1;
      const nextStatus =
        ['planned', 'failed'].includes(current.status) && String(current.text || '').trim()
          ? 'ready'
          : current.status;
      const result = await db.query(
        `UPDATE content_posts
         SET media_path = $2, media_mime = $3, media_width = $4, media_height = $5,
             version = $6, status = $7, retry_at = NULL, error = NULL, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [postId, processed.filePath, processed.mimeType, processed.width, processed.height, nextVersion, nextStatus]
      );
      const saved = result.rows[0];
      await db.query(
        `INSERT INTO content_post_versions (post_id, version, topic, title, text, media_path)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (post_id, version) DO NOTHING`,
        [postId, saved.version, saved.topic, saved.title, saved.text, saved.media_path]
      );
      return { post: saved, republish: current.status === 'sent' };
    });
    if (oldMediaPath && oldMediaPath !== processed.filePath) {
      await storage.removeFile(oldMediaPath).catch(() => {});
    }
    await logAction(authInfo, 'content.post.screenshot', 'content_post', postId);
    if (updated.republish && queue) {
      await enqueueContentPublish(queue, { postId, republish: true }).catch(() => {});
    }
    return { post: postListResponse(updated.post), republishQueued: updated.republish };
  });

  app.get('/api/admin/content/posts/:id/media', async (request, reply) => {
    await admin(request);
    const postId = Number(request.params.id);
    const post = await loadPost(pool, postId);
    if (!post || !post.media_path) throw appErrors.mediaMissing();
    if (!isPathInside(config.mediaDirectory, post.media_path)) throw appErrors.mediaMissing();
    try {
      await fs.promises.access(post.media_path);
    } catch {
      throw appErrors.mediaMissing();
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=0, no-store');
    reply.type(post.media_mime || 'image/jpeg');
    return reply.send(fs.createReadStream(post.media_path));
  });

  app.get('/api/admin/content/notifications', async (request) => {
    await admin(request);
    const channelId = request.query?.channelId ? Number(request.query.channelId) : null;
    const unreadOnly = request.query?.unreadOnly === '1' || request.query?.unreadOnly === 'true';
    const result = await pool.query(
      `SELECT * FROM content_notifications
       WHERE ($1::bigint IS NULL OR channel_id = $1)
         AND ($2::boolean = FALSE OR read_at IS NULL)
       ORDER BY created_at DESC
       LIMIT 100`,
      [channelId, unreadOnly]
    );
    const unread = await pool.query(
      `SELECT COUNT(*)::int AS count FROM content_notifications
       WHERE read_at IS NULL AND ($1::bigint IS NULL OR channel_id = $1)`,
      [channelId]
    );
    return {
      notifications: result.rows.map(notificationResponse),
      unreadCount: Number(unread.rows[0]?.count || 0),
    };
  });

  app.post(
    '/api/admin/content/notifications/read',
    { schema: { body: contentNotificationReadSchema } },
    async (request) => {
      await admin(request);
      const body = request.body || {};
      const channelId = body.channelId ? Number(body.channelId) : null;
      if (body.all) {
        await pool.query(
          `UPDATE content_notifications SET read_at = NOW()
           WHERE read_at IS NULL AND ($1::bigint IS NULL OR channel_id = $1)`,
          [channelId]
        );
      } else if (Array.isArray(body.ids) && body.ids.length) {
        await pool.query(
          `UPDATE content_notifications SET read_at = NOW()
           WHERE read_at IS NULL AND id = ANY($1::bigint[])`,
          [body.ids]
        );
      }
      return { ok: true };
    }
  );

  app.post('/api/admin/content/plan', { schema: { body: contentPlanBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const { channelId, month } = request.body;
    const channel = await loadChannel(pool, channelId);
    if (!channel) throw appErrors.contentChannelNotFound();
    if (!channel.enabled) {
      return reply.code(409).send({ code: 'content.channel_disabled', message: 'Channel is disabled' });
    }
    if (!config.plusvibeApiKey) throw appErrors.contentProviderNotConfigured();
    const existing = await pool.query(
      'SELECT COUNT(*)::int AS count FROM content_posts WHERE channel_id = $1 AND month = $2',
      [channelId, month]
    );
    if (Number(existing.rows[0]?.count) > 0) throw appErrors.contentPlanExists();
    await enqueueContentPlan(queue, { channelId, month });
    await logAction(authInfo, 'content.plan.create', 'content_channel', channelId, { month });
    await notify(pool, {
      channelId,
      level: 'info',
      code: 'plan_started',
      params: { channelId, month },
    });
    return reply.code(202).send({ queued: true, channelId, month });
  });

  // Recurring scheduled posts (e.g. weekly promo)
  app.get('/api/admin/content/recurring', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM recurring_posts ORDER BY id DESC');
    return { posts: result.rows.map(recurringResponse) };
  });

  app.post(
    '/api/admin/content/recurring',
    { schema: { body: recurringPostBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      if (body.timezone !== undefined && !isValidTimezone(body.timezone)) {
        throw appErrors.validationField('timezone', 'Invalid timezone');
      }
      const result = await pool.query(
        `INSERT INTO recurring_posts (title, text, source_url, max_chat_id, timezone, slots, enabled)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         RETURNING *`,
        [
          body.title || '',
          body.text || '',
          String(body.sourceUrl || '').trim(),
          body.maxChatId,
          body.timezone || 'Asia/Krasnoyarsk',
          JSON.stringify(normalizeSlots(body.slots)),
          body.enabled ?? true,
        ]
      );
      let saved = result.rows[0];
      if (saved.source_url) {
        saved = await refreshRecurringLink(ctx, saved);
      }
      await logAction(authInfo, 'recurring.created', 'recurring_post', saved.id, {
        maxChatId: body.maxChatId,
        sourceUrl: saved.source_url || '',
      });
      return reply.code(201).send({ post: recurringResponse(saved) });
    }
  );

  app.patch(
    '/api/admin/content/recurring/:id',
    { schema: { body: recurringPostPatchSchema } },
    async (request) => {
      const authInfo = await admin(request);
      const id = Number(request.params.id);
      const body = request.body;
      if (body.timezone !== undefined && !isValidTimezone(body.timezone)) {
        throw appErrors.validationField('timezone', 'Invalid timezone');
      }
      const currentResult = await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id]);
      const current = currentResult.rows[0];
      if (!current) throw fail('recurring.not_found', 404, 'Recurring post not found');
      const fields = [];
      const values = [];
      const add = (column, value) => {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      };
      if (body.title !== undefined) add('title', body.title);
      if (body.text !== undefined) add('text', body.text);
      if (body.maxChatId !== undefined) add('max_chat_id', body.maxChatId);
      if (body.sourceUrl !== undefined) {
        const nextSource = String(body.sourceUrl || '').trim();
        add('source_url', nextSource);
        if (nextSource !== (current.source_url || '')) add('media_locked', false);
      }
      if (body.timezone !== undefined) add('timezone', body.timezone);
      if (body.slots !== undefined) add('slots', JSON.stringify(normalizeSlots(body.slots)));
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (!fields.length) throw appErrors.validation();
      fields.push('updated_at = NOW()');
      values.push(id);
      const result = await pool.query(
        `UPDATE recurring_posts SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) throw fail('recurring.not_found', 404, 'Recurring post not found');
      let saved = result.rows[0];
      const sourceChanged = body.sourceUrl !== undefined && (current.source_url || '') !== (saved.source_url || '');
      if (saved.source_url && (sourceChanged || body.sourceUrl !== undefined || (!saved.link_fetched_at && !saved.link_error))) {
        saved = await refreshRecurringLink(ctx, saved);
      }
      await logAction(authInfo, 'recurring.updated', 'recurring_post', id, {
        fields: Object.keys(body),
      });
      return { post: recurringResponse(saved) };
    }
  );

  app.delete('/api/admin/content/recurring/:id', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const existing = await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('recurring.not_found', 404, 'Recurring post not found');
    await pool.query('DELETE FROM recurring_posts WHERE id = $1', [id]);
    if (existing.rows[0].media_path && storage) {
      await storage.removeFile(existing.rows[0].media_path).catch(() => {});
    }
    await logAction(authInfo, 'recurring.deleted', 'recurring_post', id);
    return { ok: true };
  });

  app.post('/api/admin/content/recurring/:id/run', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    try {
      const result = await publishRecurringNow(ctx, id);
      if (!result) throw fail('recurring.not_found', 404, 'Recurring post not found');
      await logAction(authInfo, 'recurring.run', 'recurring_post', id);
      return { ok: true, mid: result.mid };
    } catch (error) {
      if (error?.code === 'recurring.not_found') throw error;
      throw fail('recurring.run_failed', 502, String(error?.message || error));
    }
  });

  app.post('/api/admin/content/recurring/:id/media', async (request, reply) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const existing = await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('recurring.not_found', 404, 'Recurring post not found');
    const file = await request.file();
    if (!file || !file.file) {
      return reply.code(400).send({ code: 'validation.screenshot', message: 'Image file is required' });
    }
    const processed = await storage.processImage(file.file);
    const oldPath = existing.rows[0].media_path;
    const result = await pool.query(
      `UPDATE recurring_posts
       SET media_path = $2, media_mime = $3, media_locked = TRUE, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, processed.filePath, processed.mimeType]
    );
    if (oldPath && oldPath !== processed.filePath) {
      await storage.removeFile(oldPath).catch(() => {});
    }
    await logAction(authInfo, 'recurring.media', 'recurring_post', id);
    return { post: recurringResponse(result.rows[0]) };
  });

  app.post('/api/admin/content/recurring/:id/refresh', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const result = await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id]);
    const post = result.rows[0];
    if (!post) throw fail('recurring.not_found', 404, 'Recurring post not found');
    const refreshed = post.source_url ? await refreshRecurringLink(ctx, post) : post;
    await logAction(authInfo, 'recurring.refresh', 'recurring_post', id, {
      linkError: refreshed.link_error || null,
    });
    return { post: recurringResponse(refreshed) };
  });

  app.get('/api/admin/content/recurring/:id/media', async (request, reply) => {
    await admin(request);
    const id = Number(request.params.id);
    const result = await pool.query('SELECT media_path, media_mime FROM recurring_posts WHERE id = $1', [id]);
    const row = result.rows[0];
    if (!row || !row.media_path || !isPathInside(config.mediaDirectory, row.media_path)) {
      throw appErrors.mediaMissing();
    }
    try {
      await fs.promises.access(row.media_path);
    } catch {
      throw appErrors.mediaMissing();
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=0, no-store');
    reply.type(row.media_mime || 'image/jpeg');
    return reply.send(fs.createReadStream(row.media_path));
  });
}
