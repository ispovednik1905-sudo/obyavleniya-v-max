import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { uploadImage, uploadVideo, publishMaxMessage, deleteMaxMessage, pinMaxMessage } from '../max.js';
import { createPlusVibeClient, PlusVibeError } from './plusvibe.js';
import { appendVideoAttribution, videoSettingsFromChannel } from './video.js';
import {
  buildSearchQueries,
  cleanSearchQuery,
  composePhotoCover,
  downloadPhotoCandidate,
  rankPhotoCandidates,
  searchPhotoCandidates,
} from './image-search.js';
import { consumeQueuedVideo, ensureQueuedVideoUsable, searchQueueVideo } from './video-first.js';
import { computeMonthSlots, formatDateInTimeZone } from './scheduling.js';
import { fetchNewsItems } from './news.js';
import {
  autoFormatContentText,
  hasContentHtml,
  hasForeignScript,
  normalizeCtype,
  normalizeGeneratedPost,
  normalizeTopic,
  parseRetryDelays,
  renderTemplate,
  sanitizeContentHtml,
  scriptCheck,
} from './script.js';
import { renderSchemePng } from './scheme.js';
import { isPathInside } from '../upload.js';
import { enqueueContentGenerate, enqueueContentPublish } from '../queue.js';

const ADMIN_THRESHOLD_SHORT_SIDE = 720;
const GENERATION_RETRY_BASE_MS = 5 * 60 * 1000;
const PLAN_BATCH_SIZE = 12;
const IMAGE_ATTEMPTS = 3;
const COLOR_SIMILARITY_THRESHOLD = 45;
const RESEARCH_TTL_DAYS = 7;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeMaxHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatContentPostMessage(post) {
  const title = String(post?.title || '').trim();
  const text = String(post?.text || '').trim();
  if (!text) return { text: '', format: '' };
  const bodyHtml = hasContentHtml(text)
    ? sanitizeContentHtml(text)
    : autoFormatContentText(text, { title });
  const titleHtml = title ? `📌 <b>${escapeMaxHtml(title)}</b>\n\n` : '';
  return {
    text: `${titleHtml}${bodyHtml}`,
    format: titleHtml || hasContentHtml(bodyHtml) ? 'html' : '',
  };
}
const FEWSHOT_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fewshot');
const FEWSHOT_FILES = [
  'context_window.jpg',
  'model_choice.jpg',
  'prod_first_day.jpg',
  'routine_poll.jpg',
];
let fewshotCache = null;

async function loadFewshotReferences() {
  if (!fewshotCache) {
    fewshotCache = Promise.all(
      FEWSHOT_FILES.map(async (name) => ({
        buffer: await fs.readFile(path.join(FEWSHOT_DIRECTORY, name)),
        mimeType: 'image/jpeg',
      }))
    ).catch((error) => {
      fewshotCache = null;
      console.error(`content fewshot references unavailable: ${error?.message || error}`);
      return [];
    });
  }
  return fewshotCache;
}

export function providerClient(ctx) {
  if (!ctx.plusvibe) {
    ctx.plusvibe = createPlusVibeClient({ config: ctx.config });
  }
  return ctx.plusvibe;
}

export async function notify(pool, { channelId = null, postId = null, level = 'info', code, params = {} }) {
  await pool
    .query(
      `INSERT INTO content_notifications (channel_id, post_id, level, code, params)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [channelId, postId, level, code, JSON.stringify(params)]
    )
    .catch(() => {});
}

export async function recordUsage(pool, { channelId = null, postId = null, kind, model, usage = {}, costRub = null }) {
  await pool
    .query(
      `INSERT INTO content_usage (channel_id, post_id, kind, model, prompt_tokens, completion_tokens, cost_rub)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        channelId,
        postId,
        kind,
        String(model || ''),
        Number(usage.prompt_tokens) || 0,
        Number(usage.completion_tokens) || 0,
        costRub === null || costRub === undefined ? null : costRub,
      ]
    )
    .catch(() => {});
}

export async function listChannels(pool) {
  const result = await pool.query('SELECT * FROM content_channels ORDER BY id ASC');
  return result.rows;
}

export async function loadChannel(pool, channelId) {
  const result = await pool.query('SELECT * FROM content_channels WHERE id = $1', [channelId]);
  return result.rows[0] || null;
}

export async function loadPost(pool, postId) {
  const result = await pool.query('SELECT * FROM content_posts WHERE id = $1', [postId]);
  return result.rows[0] || null;
}

export async function loadPostWithChannel(pool, postId) {
  const result = await pool.query(
    `SELECT p.*, c.max_chat_id, c.title AS channel_title, c.enabled AS channel_enabled,
            c.timezone, c.image_size, c.plan_model, c.text_model, c.image_model,
            c.post_system_prompt, c.post_user_template, c.manifest_note,
            c.image_style_prompt, c.image_prompt_template, c.stop_phrases, c.scheme_labels,
            c.retry_delays, c.max_attempts, c.stale_after_minutes, c.use_fewshot,
            c.audience_profile, c.web_analysis_enabled, c.vision_model,
            c.search_query_template, c.art_director_system_prompt, c.art_director_user_template,
            c.image_prompt_suffix, c.image_text_template, c.image_no_text_template,
            c.vision_check_prompt, c.image_correction_template, c.palette_correction_prompt,
            c.video_posts_per_day, c.video_slots, c.video_search_mode, c.video_sites,
            c.video_search_results, c.video_max_attempts, c.video_min_seconds, c.video_max_seconds,
            c.video_process_mode, c.video_attribution_mode, c.video_whitelist_only,
            c.video_whitelist_sources, c.video_fallback_cover
     FROM content_posts p
     JOIN content_channels c ON c.id = p.channel_id
     WHERE p.id = $1`,
    [postId]
  );
  return result.rows[0] || null;
}

function effectiveModel(channel, column, fallback) {
  const value = String(channel?.[column] || '').trim();
  return value || fallback;
}

async function snapshotVersion(db, post) {
  if (!post) return;
  await db.query(
    `INSERT INTO content_post_versions (post_id, version, topic, title, text, media_path)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (post_id, version) DO NOTHING`,
    [
      post.id,
      Number(post.version) || 1,
      String(post.topic || ''),
      String(post.title || ''),
      String(post.text || ''),
      post.media_path || null,
    ]
  );
}

async function saveGeneratedPost(db, post, generated, media, version) {
  await db.query(
    `UPDATE content_posts
     SET title = $2, text = $3, media_path = $4, media_mime = $5,
         media_width = $6, media_height = $7, version = $8, status = 'ready',
         image_prompt = $9, image_text = $10, image_meta = $11::jsonb,
         video_meta = $12::jsonb,
         error = NULL, retry_at = NULL, generation_attempts = 0,
         generated_at = NOW(), updated_at = NOW()
     WHERE id = $1`,
    [
      post.id,
      generated.title,
      generated.text,
      media?.path || null,
      media?.mimeType || null,
      media?.width || null,
      media?.height || null,
      version,
      generated.imagePrompt || '',
      generated.imageText || '',
      JSON.stringify(generated.imageMeta || {}),
      JSON.stringify(generated.videoMeta || {}),
    ]
  );
  const saved = await db.query('SELECT * FROM content_posts WHERE id = $1', [post.id]);
  if (saved.rows[0]) await snapshotVersion(db, saved.rows[0]);
  return saved.rows[0];
}

async function generateTopicsForSlots(ctx, { channel, month, count, firstIsManifest }) {
  const client = providerClient(ctx);
  const model = effectiveModel(channel, 'plan_model', ctx.config.plusvibePlanModel);
  const topics = [];
  const existingTopics = await ctx.pool
    .query(
      `SELECT topic FROM content_posts
       WHERE channel_id = $1 AND month <> $2 AND btrim(coalesce(topic, '')) <> ''
       ORDER BY id DESC LIMIT 40`,
      [channel.id, month]
    )
    .catch(() => ({ rows: [] }));
  const avoid = [
    ...new Set(
      existingTopics.rows.map((row) => String(row.topic || '').trim().toLowerCase()).filter(Boolean)
    ),
  ];
  const usages = [];
  let attempts = 0;
  const maxAttempts = Math.ceil(count / PLAN_BATCH_SIZE) + 4;
  while (topics.length < count && attempts < maxAttempts) {
    attempts += 1;
    const remaining = count - topics.length;
    const batchCount = Math.min(PLAN_BATCH_SIZE, remaining);
    const baseUserText = renderTemplate(channel.plan_user_template, {
      month,
      count: batchCount,
      avoid: avoid.length ? avoid.slice(-40).join('; ') : '-',
    });
    let newsContext = '';
    if (attempts === 1) {
      try {
        const newsItems = await fetchNewsItems({ limit: 10 });
        if (newsItems.length) {
          newsContext =
            '\n\nСвежие новости из RSS (кандидаты для рубрики «Новости и анонсы»; используй как поводы, не выдумывай детали):\n' +
            newsItems
              .map((item) => `- [${item.source}] ${item.title}${item.link ? ` (${item.link})` : ''}`)
              .join('\n');
        }
      } catch {
        newsContext = '';
      }
    }
    const userText = `${baseUserText}${newsContext}`;
    const result = await client.chatJson({
      model,
      messages: [
        { role: 'system', content: channel.plan_system_prompt },
        { role: 'user', content: userText },
      ],
      maxTokens: 5000,
      temperature: 0.8,
    });
    usages.push({ model, usage: result.usage, costRub: result.costRub });
    const incoming = Array.isArray(result.obj?.topics) ? result.obj.topics : [];
    let added = 0;
    for (const item of incoming) {
      if (topics.length >= count) break;
      const topic = normalizeTopic(typeof item === 'string' ? item : item?.topic);
      if (!topic) continue;
      const key = topic.toLowerCase();
      if (avoid.includes(key)) continue;
      avoid.push(key);
      let ctype = normalizeCtype(typeof item === 'string' ? 'post' : item?.ctype);
      if (topics.length === 0 && firstIsManifest) ctype = 'post';
      topics.push({ topic, ctype });
      added += 1;
    }
    if (!added && incoming.length === 0) {
      throw new PlusVibeError('content.topics_failed', 502);
    }
  }
  if (topics.length < count) throw new PlusVibeError('content.topics_failed', 502);
  return { topics: topics.slice(0, count), usages };
}

function localSlotParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Asia/Krasnoyarsk',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const part of formatter.formatToParts(new Date(date))) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return { dateKey: `${parts.year}-${parts.month}-${parts.day}`, time: `${hour}:${parts.minute}` };
}

function computeVideoSlotIndexes(channel, slots) {
  const settings = videoSettingsFromChannel(channel);
  const result = new Set();
  if (settings.postsPerDay <= 0) return result;
  const groups = new Map();
  slots.forEach((slot, index) => {
    const parts = localSlotParts(slot.publishAt, channel.timezone);
    const list = groups.get(parts.dateKey) || [];
    list.push({ index, time: parts.time });
    groups.set(parts.dateKey, list);
  });
  for (const group of groups.values()) {
    const candidates = group.filter((item) => item.index > 0);
    if (!candidates.length) continue;
    let targets = settings.slots.length
      ? candidates.filter((item) => settings.slots.includes(item.time))
      : [];
    if (!targets.length) {
      targets = [];
      const count = Math.min(settings.postsPerDay, candidates.length);
      for (let k = 1; k <= count; k += 1) {
        const position = Math.min(candidates.length - 1, Math.floor((k * candidates.length) / (count + 1)));
        const candidate = candidates[position];
        if (candidate && !targets.includes(candidate)) targets.push(candidate);
      }
    } else {
      targets = targets.slice(0, settings.postsPerDay);
    }
    for (const target of targets) result.add(target.index);
  }
  return result;
}

export async function runContentPlan(ctx, { channelId, month }) {
  const { pool } = ctx;
  const channel = await loadChannel(pool, channelId);
  if (!channel) throw new PlusVibeError('content.channel_not_found', 404);
  if (!channel.enabled) throw new PlusVibeError('content.channel_disabled', 409);
  const existing = await pool.query(
    'SELECT COUNT(*)::int AS count FROM content_posts WHERE channel_id = $1 AND month = $2',
    [channelId, month]
  );
  if (Number(existing.rows[0]?.count) > 0) {
    await notify(pool, {
      channelId,
      level: 'warning',
      code: 'plan_failed',
      params: { channelId, month, reason: 'plan_exists' },
    });
    throw new PlusVibeError('content.plan_exists', 409);
  }
  let slots;
  try {
    slots = computeMonthSlots(channel, month, new Date());
  } catch (error) {
    await notify(pool, {
      channelId,
      level: 'error',
      code: 'plan_failed',
      params: { channelId, month, reason: String(error?.message || error) },
    });
    throw new PlusVibeError(String(error?.message || 'content.invalid_month'), 400);
  }
  if (!slots.length) {
    await notify(pool, {
      channelId,
      level: 'warning',
      code: 'plan_failed',
      params: { channelId, month, reason: 'no_slots' },
    });
    throw new PlusVibeError('content.no_slots', 400);
  }
  const { topics, usages } = await generateTopicsForSlots(ctx, {
    channel,
    month,
    count: slots.length,
    firstIsManifest: true,
  });
  const videoIndexes = computeVideoSlotIndexes(channel, slots);
  const db = await pool.connect();
  let created = 0;
  try {
    await db.query('BEGIN');
    const check = await db.query(
      'SELECT COUNT(*)::int AS count FROM content_posts WHERE channel_id = $1 AND month = $2',
      [channelId, month]
    );
    if (Number(check.rows[0]?.count) > 0) throw new PlusVibeError('content.plan_exists', 409);
    for (let index = 0; index < slots.length; index += 1) {
      const topic = topics[index];
      const isManifest = index === 0;
      await db.query(
        `INSERT INTO content_posts (channel_id, month, publish_at, topic, ctype, is_manifest, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'planned')`,
        [
          channelId,
          month,
          slots[index].publishAt,
          topic.topic,
          isManifest ? 'post' : videoIndexes.has(index) ? 'video' : normalizeCtype(topic.ctype),
          isManifest,
        ]
      );
      created += 1;
    }
    for (const entry of usages) {
      await db.query(
        `INSERT INTO content_usage (channel_id, kind, model, prompt_tokens, completion_tokens, cost_rub)
         VALUES ($1, 'plan', $2, $3, $4, $5)`,
        [
          channelId,
          entry.model,
          entry.usage?.prompt_tokens || 0,
          entry.usage?.completion_tokens || 0,
          entry.costRub ?? null,
        ]
      );
    }
    await db.query(
      `INSERT INTO content_notifications (channel_id, level, code, params)
       VALUES ($1, 'info', 'plan_created', $2::jsonb)`,
      [channelId, JSON.stringify({ channelId, month, count: created })]
    );
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    if (error instanceof PlusVibeError) {
      await notify(pool, {
        channelId,
        level: 'error',
        code: 'plan_failed',
        params: { channelId, month, reason: error.code },
      });
    }
    throw error;
  } finally {
    db.release();
  }
  return { created, month, channelId };
}

async function loadImageHistory(ctx, channelId, excludePostId) {
  const result = await ctx.pool.query(
    `SELECT id, topic, image_meta
     FROM content_posts
     WHERE channel_id = $1 AND id <> $2 AND ctype = 'post'
       AND status IN ('ready', 'sent') AND image_meta <> '{}'::jsonb
     ORDER BY generated_at DESC NULLS LAST, id DESC
     LIMIT 6`,
    [channelId, excludePostId]
  );
  return result.rows;
}

function historyForPrompt(rows) {
  const compact = rows.map((row) => {
    const meta = row.image_meta && typeof row.image_meta === 'object' ? row.image_meta : {};
    const art = meta.art && typeof meta.art === 'object' ? meta.art : {};
    return {
      topic: row.topic,
      people_count: art.peopleCount ?? null,
      people: Array.isArray(art.people) ? art.people : [],
      scene: art.scene || '',
      palette: art.palette || '',
      dominant_colors: Array.isArray(art.dominantColors) ? art.dominantColors : [],
      text_on_image: art.textOnImage || '',
      color_mean: Array.isArray(meta.colorMean) ? meta.colorMean : null,
    };
  });
  return JSON.stringify(compact).slice(0, 2500);
}

function previousPalettes(rows) {
  return rows
    .map((row) => {
      const art = row.image_meta?.art || {};
      return art.palette || (Array.isArray(art.dominantColors) ? art.dominantColors.join(', ') : '');
    })
    .filter(Boolean)
    .slice(0, 5);
}

function previousColors(rows) {
  return rows
    .map((row) => row.image_meta?.colorMean)
    .filter((value) => Array.isArray(value) && value.length === 3)
    .slice(0, 5);
}

async function computeColorMean(buffer) {
  const stats = await sharp(buffer).stats();
  return stats.channels.slice(0, 3).map((channel) => Math.round(channel.mean));
}

function colorDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3 || b.length < 3) return Infinity;
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

async function getWebResearch(ctx, { channel, post, generated }) {
  if (!channel.web_analysis_enabled) return '';
  const client = providerClient(ctx);
  if (!client.configured || !client.searchWeb) return '';
  const query =
    renderTemplate(channel.search_query_template, {
      topic: post.topic,
      title: generated.title || post.title || '',
      audience: String(channel.audience_profile || '').slice(0, 200),
    })
      .trim()
      .slice(0, 1000) || post.topic;
  const cacheKey = crypto.createHash('sha256').update(query.toLowerCase()).digest('hex');
  try {
    const cached = await ctx.pool.query(
      `SELECT summary FROM content_research
       WHERE channel_id = $1 AND cache_key = $2
         AND created_at > NOW() - ($3::double precision * INTERVAL '1 day')`,
      [post.channel_id, cacheKey, RESEARCH_TTL_DAYS]
    );
    if (cached.rows[0]) return cached.rows[0].summary || '';
    const search = await client.searchWeb(query, { num: 5, region: 'ru' });
    const results = Array.isArray(search.results) ? search.results : [];
    const summary = results
      .map((item, index) => `${index + 1}. ${item.title}: ${item.snippet}`)
      .join('\n')
      .slice(0, 2000);
    await ctx.pool.query(
      `INSERT INTO content_research (channel_id, cache_key, query, results, summary, cost_rub)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (channel_id, cache_key) DO UPDATE
         SET query = EXCLUDED.query, results = EXCLUDED.results, summary = EXCLUDED.summary,
             cost_rub = EXCLUDED.cost_rub, created_at = NOW()`,
      [post.channel_id, cacheKey, query, JSON.stringify(results), summary, search.costRub ?? null]
    );
    await recordUsage(ctx.pool, {
      channelId: post.channel_id,
      postId: post.id,
      kind: 'search',
      model: 'plusvibe-search-turbo',
      costRub: search.costRub,
    });
    return summary;
  } catch (error) {
    console.error(`content web research failed: ${error?.message || error}`);
    return '';
  }
}

function normalizeArtSpec(obj, fallbackPrompt) {
  const source = obj && typeof obj === 'object' ? obj : {};
  const peopleCount = Math.max(0, Math.min(4, Math.trunc(Number(source.people_count) || 0)));
  let people = Array.isArray(source.people)
    ? source.people.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 4)
    : [];
  if (peopleCount === 0) people = [];
  if (peopleCount > 0 && !people.length) people = ['человек из описания поста'];
  let textOnImage = String(source.text_on_image ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["«»'`]+|["«»'`]+$/g, '')
    .trim();
  if (textOnImage && hasForeignScript(textOnImage)) textOnImage = '';
  if (textOnImage) {
    const words = textOnImage.split(/\s+/).filter(Boolean);
    if (words.length > 6) textOnImage = words.slice(0, 6).join(' ');
    textOnImage = textOnImage.slice(0, 64);
  }
  return {
    subject: String(source.subject || '').trim(),
    peopleCount,
    people,
    scene: String(source.scene || '').trim(),
    palette: String(source.palette || '').trim(),
    dominantColors: Array.isArray(source.dominant_colors)
      ? source.dominant_colors.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 4)
      : [],
    textOnImage,
    prompt: String(source.prompt || '').trim() || fallbackPrompt,
  };
}

function fallbackImagePrompt(channel, post, generated) {
  return renderTemplate(channel.image_prompt_template, {
    style: channel.image_style_prompt,
    topic: post.topic,
    image_prompt: generated.imagePrompt || post.topic,
  });
}

async function buildArtDirection(ctx, { channel, post, generated, history }) {
  const client = providerClient(ctx);
  const model = effectiveModel(channel, 'text_model', ctx.config.plusvibeTextModel);
  const webResearch = await getWebResearch(ctx, { channel, post, generated });
  const fallbackPrompt = fallbackImagePrompt(channel, post, generated);
  if (!client.configured || !channel.art_director_system_prompt) {
    return { spec: normalizeArtSpec({}, fallbackPrompt), webResearch };
  }
  const userText = renderTemplate(channel.art_director_user_template, {
    topic: post.topic,
    title: generated.title || post.title || '',
    text: String(generated.text || post.text || '').slice(0, 1200),
    audience_profile: channel.audience_profile || '',
    web_research: webResearch || '-',
    history: historyForPrompt(history) || '[]',
    image_size: channel.image_size || '1792x1024',
    image_hint: generated.imagePrompt || post.image_prompt || post.topic,
  });
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await client.chatJson({
        model,
        messages: [
          { role: 'system', content: channel.art_director_system_prompt },
          { role: 'user', content: userText },
        ],
        maxTokens: 3200,
        temperature: attempt === 1 ? 0.9 : 0.7,
      });
      const spec = normalizeArtSpec(result.obj, '');
      if (!spec.prompt) throw new PlusVibeError('content.provider_invalid_json', 502);
      await recordUsage(ctx.pool, {
        channelId: post.channel_id,
        postId: post.id,
        kind: 'text',
        model,
        usage: result.usage,
        costRub: result.costRub,
      });
      return { spec: normalizeArtSpec(result.obj, fallbackPrompt), webResearch };
    } catch (error) {
      lastError = error;
      if (attempt < 2) await sleep(1500);
    }
  }
  console.error(`content art direction failed: ${lastError?.message || lastError}`);
  return { spec: normalizeArtSpec({}, fallbackPrompt), webResearch };
}

function composeImagePrompt(channel, spec) {
  const suffix = renderTemplate(channel.image_prompt_suffix, {
    style: channel.image_style_prompt,
  });
  const textBlock = spec.textOnImage
    ? renderTemplate(channel.image_text_template, { text: spec.textOnImage })
    : channel.image_no_text_template;
  return `${spec.prompt}${suffix}${textBlock ? `\n${textBlock}` : ''}`;
}

async function runVisionCheck(ctx, { channel, post, spec, image, history }) {
  const client = providerClient(ctx);
  if (!client.configured || !client.visionJson || !channel.vision_check_prompt) return null;
  const model = effectiveModel(channel, 'vision_model', ctx.config.plusvibeVisionModel);
  const expected = {
    people_count: spec.peopleCount,
    people: spec.people,
    subject: spec.subject,
    scene: spec.scene,
    palette: spec.palette,
    dominant_colors: spec.dominantColors,
    text_on_image: spec.textOnImage,
    previous_palettes: previousPalettes(history),
  };
  try {
    const prompt = renderTemplate(channel.vision_check_prompt, {
      expected: JSON.stringify(expected),
    });
    const result = await client.visionJson({
      model,
      prompt,
      image: { buffer: image.buffer, mimeType: image.mimeType || 'image/jpeg' },
      maxTokens: 700,
    });
    await recordUsage(ctx.pool, {
      channelId: post.channel_id,
      postId: post.id,
      kind: 'vision',
      model,
      usage: result.usage,
      costRub: result.costRub,
    });
    const obj = result.obj && typeof result.obj === 'object' ? result.obj : {};
    const issues = Array.isArray(obj.issues)
      ? obj.issues.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    return { matches: obj.matches !== false, issues, raw: obj };
  } catch (error) {
    console.error(`content vision check failed: ${error?.message || error}`);
    return null;
  }
}

function targetCoverSize(channel) {
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(String(channel?.image_size || '').trim());
  if (!match) return { width: 1792, height: 1024 };
  return {
    width: Math.min(2048, Math.max(512, Number(match[1]))),
    height: Math.min(2048, Math.max(512, Number(match[2]))),
  };
}

async function runPhotoVisionCheck(ctx, { channel, post, generated, candidate }) {
  const client = providerClient(ctx);
  if (!client.configured || !client.visionJson) return { matches: true, raw: null, issues: [] };
  const model = effectiveModel(channel, 'vision_model', ctx.config.plusvibeVisionModel);
  const mimeType =
    candidate.format === 'png'
      ? 'image/png'
      : candidate.format === 'webp'
        ? 'image/webp'
        : candidate.format === 'avif'
          ? 'image/avif'
          : 'image/jpeg';
  const prompt = `Ты — редактор канала «${channel.title || ''}». Проверь фото-иллюстрацию к посту.
Тема поста: ${post.topic || ''}
Заголовок: ${generated.title || post.title || ''}
Текст (фрагмент): ${String(generated.text || post.text || '').replace(/<[^>]*>/g, ' ').slice(0, 500)}
Фото подходит, если его можно использовать как тематическую иллюстрацию к посту — допускаются обобщённые, стоковые и символические кадры, точное совпадение с текстом не требуется. Ставь matches=false только если фото явно не по теме, unsafe или содержит водяной знак стока. Мелкие логотипы и технические надписи допустимы: отмечай их в brands/text, но не отклоняй из-за них. relevance: 0.6-0.9 для тематически подходящих, 0.3-0.5 для слабо связанных, 0-0.2 для посторонних.
Верни строго JSON: {"matches":true/false,"relevance":0..1,"watermark":true/false,"brands":true/false,"text":true/false,"unsafe":true/false,"description":"кратко что на фото","issues":["..."]}`;
  try {
    const result = await client.visionJson({
      model,
      prompt,
      image: { buffer: candidate.buffer, mimeType },
      maxTokens: 350,
    });
    await recordUsage(ctx.pool, {
      channelId: post.channel_id,
      postId: post.id,
      kind: 'vision',
      model,
      usage: result.usage,
      costRub: result.costRub,
    });
    const obj = result?.obj && typeof result.obj === 'object' ? result.obj : {};
    const issues = Array.isArray(obj.issues)
      ? obj.issues.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    const relevance = Math.max(0, Math.min(1, Number(obj.relevance) || 0));
    const matches =
      obj.matches !== false &&
      relevance >= 0.2 &&
      obj.watermark !== true &&
      obj.unsafe !== true;
    return { matches, raw: obj, issues };
  } catch (error) {
    console.warn(`photo vision check failed: ${error?.message || error}`);
    return { matches: true, raw: null, issues: [] };
  }
}

async function generatePhotoQueries(ctx, { channel, post, generated }) {
  const fallback = buildSearchQueries(post, generated);
  try {
    const client = providerClient(ctx);
    if (!client.configured) return fallback;
    const model = effectiveModel(channel, 'text_model', ctx.config.plusvibeTextModel);
    const result = await client.chatJson({
      model,
      messages: [
        {
          role: 'system',
          content:
            'Ты подбираешь English-запросы для поиска РЕАЛЬНЫХ ФОТО (не схем, не графиков, без текста и логотипов) для иллюстрации к посту русскоязычного канала про ИИ и бизнес. Верни строго JSON {"queries":["...","..."]}: 2 коротких запроса по 2-5 слов на английском, описывающих визуальную сцену, предметы или людей по смыслу поста.',
        },
        {
          role: 'user',
          content: `Тема: ${post.topic || ''}\nЗаголовок: ${generated.title || post.title || ''}\nТекст: ${String(generated.text || post.text || '')
            .replace(/<[^>]*>/g, ' ')
            .slice(0, 700)}`,
        },
      ],
      maxTokens: 1200,
      temperature: 0.4,
    });
    await recordUsage(ctx.pool, {
      channelId: post.channel_id,
      postId: post.id,
      kind: 'text',
      model,
      usage: result.usage,
      costRub: result.costRub,
    });
    const list = Array.isArray(result?.obj?.queries)
      ? result.obj.queries
          .map((item) => cleanSearchQuery(item, 80))
          .filter(Boolean)
          .slice(0, 2)
      : [];
    if (list.length) return list;
  } catch (error) {
    console.warn(`photo queries generation failed: ${error?.message || error}`);
  }
  return fallback;
}

export async function findPhotoCover(ctx, { channel, post, generated, history }) {
  const storage = ctx.storage;
  if (!storage) return null;
  if (String(process.env.IMAGE_SEARCH_ENABLED ?? '1') === '0') return null;
  if (process.env.NODE_ENV === 'test' && String(process.env.IMAGE_SEARCH_ENABLED) !== '1') return null;
  const queries = await generatePhotoQueries(ctx, { channel, post, generated });
  if (!queries.length) return null;
  const candidates = await searchPhotoCandidates(queries, { limit: 18 });
  if (!candidates.length) return null;
  const downloaded = (
    await Promise.all(
      candidates.slice(0, 10).map((candidate) => downloadPhotoCandidate(candidate).catch(() => null))
    )
  ).filter(Boolean);
  if (!downloaded.length) return null;
  const prevColors = previousColors(history);
  const fresh = downloaded.filter(
    (item) =>
      !item.colorMean ||
      !prevColors.some((previous) => colorDistance(item.colorMean, previous) < 32)
  );
  const pool = fresh.length ? fresh : downloaded;
  const target = targetCoverSize(channel);
  const ranked = rankPhotoCandidates(pool.slice(0, 8), {
    targetRatio: target.width / target.height,
  });
  let best = null;
  let qa = null;
  for (const candidate of ranked.slice(0, 3)) {
    const result = await runPhotoVisionCheck(ctx, { channel, post, generated, candidate });
    if (result.matches) {
      best = candidate;
      qa = result;
      break;
    }
    console.warn(
      `photo candidate rejected: ${candidate.provider} ${candidate.sourceSite} relevance=${result.raw?.relevance ?? 'n/a'} issues=${(result.issues || []).join('; ').slice(0, 120)}`
    );
  }
  if (!best || !qa) return null;
  const overlayTitle = String(generated.title || post.title || post.topic || '').trim();
  const composed = await composePhotoCover(best, {
    width: target.width,
    height: target.height,
    title: overlayTitle,
  });
  const processed = await storage.processImage(Readable.from(composed.buffer));
  const colorMean = await computeColorMean(composed.buffer).catch(() => null);
  const attributionText = best.attributionRequired
    ? `Фото: ${best.author || best.sourceSite || 'источник'}${best.license ? ` · ${best.license}` : ''}`
    : '';
  const imageMeta = {
    source: 'search',
    search: {
      provider: best.provider,
      query: best.query,
      title: best.title,
      sourceUrl: best.sourceUrl,
      imageUrl: best.imageUrl,
      sourceSite: best.sourceSite,
      author: best.author,
      license: best.license,
      attributionRequired: best.attributionRequired,
      attributionText,
      originalWidth: best.width,
      originalHeight: best.height,
      relevance: qa.raw?.relevance ?? null,
      vision: qa.raw || null,
      issues: qa.issues || [],
    },
    colorMean,
    attempts: 1,
    qaPassed: true,
    issues: [],
    art: {
      prompt: generated.imagePrompt || post.topic || '',
      subject: overlayTitle,
      scene: best.title || '',
      textOnImage: composed.titleText,
      palette: '',
      peopleCount: 0,
      people: [],
      dominantColors: [],
    },
  };
  return {
    path: processed.filePath,
    mimeType: processed.mimeType,
    width: processed.width,
    height: processed.height,
    bytes: processed.bytes,
    imageText: composed.titleText,
    finalPrompt: `photo-search:${best.provider}:${best.sourceUrl}`,
    imageMeta,
  };
}

async function generatePostCover(ctx, { channel, post, generated, history }) {
  const photoCover = await findPhotoCover(ctx, { channel, post, generated, history }).catch((error) => {
    console.warn(`photo cover search failed: ${error?.message || error}`);
    return null;
  });
  if (photoCover) return photoCover;
  const storage = ctx.storage;
  const client = providerClient(ctx);
  const model = effectiveModel(channel, 'image_model', ctx.config.plusvibeImageModel);
  const referenceImages = channel.use_fewshot ? await loadFewshotReferences() : [];
  const size = channel.image_size || '1792x1024';
  const { spec, webResearch } = await buildArtDirection(ctx, { channel, post, generated, history });
  const basePrompt = composeImagePrompt(channel, spec);
  const prevColors = previousColors(history);
  let correctionNotes = [];
  let lastError = null;
  for (let attempt = 1; attempt <= IMAGE_ATTEMPTS; attempt += 1) {
    let prompt = basePrompt;
    if (correctionNotes.length) {
      prompt = `${basePrompt}\n\n${renderTemplate(channel.image_correction_template, {
        issues: correctionNotes.join('; '),
      })}`;
    }
    let image;
    try {
      image = await client.generateImage({ model, prompt, size, referenceImages });
    } catch (error) {
      lastError = error;
      if (attempt < IMAGE_ATTEMPTS) {
        await sleep(2000 * attempt);
        continue;
      }
      throw error instanceof PlusVibeError
        ? error
        : new PlusVibeError('content.image_failed', 502, String(error?.message || error));
    }
    await recordUsage(ctx.pool, {
      channelId: post.channel_id,
      postId: post.id,
      kind: 'image',
      model,
      costRub: image.costRub,
    });
    let metadata = null;
    try {
      metadata = await sharp(image.buffer).metadata();
    } catch {
      // metadata stays null for unreadable images
    }
    const shortSide = Math.min(Number(metadata?.width) || 0, Number(metadata?.height) || 0);
    if (shortSide < ADMIN_THRESHOLD_SHORT_SIDE) {
      correctionNotes = ['image_too_small'];
      if (attempt < IMAGE_ATTEMPTS) continue;
      throw new PlusVibeError('content.image_failed', 502);
    }
    const colorMean = await computeColorMean(image.buffer).catch(() => null);
    const tooSimilar =
      colorMean && prevColors.some((previous) => colorDistance(colorMean, previous) < COLOR_SIMILARITY_THRESHOLD);
    const qa = await runVisionCheck(ctx, { channel, post, spec, image, history });
    const issues = qa ? [...qa.issues] : [];
    let matches = qa ? qa.matches : true;
    if (tooSimilar) {
      matches = false;
      const paletteNote = channel.palette_correction_prompt || 'palette_too_similar';
      issues.push(paletteNote);
      correctionNotes = issues;
    }
    if (!matches && !tooSimilar) correctionNotes = issues;
    if (!matches && attempt < IMAGE_ATTEMPTS) continue;
    try {
      const processed = await storage.processImage(Readable.from(image.buffer));
      const imageMeta = {
        art: spec,
        vision: qa?.raw || null,
        colorMean,
        attempts: attempt,
        webResearchUsed: Boolean(webResearch),
        issues: matches ? [] : issues,
        qaPassed: matches,
      };
      if (!matches) {
        await notify(ctx.pool, {
          channelId: post.channel_id,
          postId: post.id,
          level: 'warning',
          code: 'image_quality_warning',
          params: {
            channelId: post.channel_id,
            postId: post.id,
            topic: post.topic,
            issues: issues.join('; ').slice(0, 300),
          },
        });
      }
      return {
        path: processed.filePath,
        mimeType: processed.mimeType,
        width: processed.width,
        height: processed.height,
        bytes: processed.bytes,
        imageText: spec.textOnImage,
        finalPrompt: basePrompt,
        imageMeta,
      };
    } catch (error) {
      lastError = error;
      if (attempt < IMAGE_ATTEMPTS) continue;
      throw new PlusVibeError('content.image_failed', 502, String(error?.message || error));
    }
  }
  throw lastError instanceof PlusVibeError
    ? lastError
    : new PlusVibeError('content.image_failed', 502, String(lastError?.message || 'image failed'));
}

async function generateMediaForPost(ctx, { channel, post, generated }) {
  if (post.ctype === 'screenshot' && post.media_path) {
    return {
      path: post.media_path,
      mimeType: post.media_mime,
      width: post.media_width,
      height: post.media_height,
      kept: true,
    };
  }
  const storage = ctx.storage;
  if (!storage) throw new PlusVibeError('content.storage_missing', 500);
  if (post.ctype === 'post' || post.ctype === 'screenshot') {
    const history = await loadImageHistory(ctx, post.channel_id, post.id);
    return generatePostCover(ctx, { channel, post, generated, history });
  }
  let buffer;
  if (post.ctype === 'scheme') {
    let width = 1024;
    let height = 1536;
    const sizeMatch = /^(\d{2,5})x(\d{2,5})$/.exec(String(channel.image_size || ''));
    if (sizeMatch) {
      width = Number(sizeMatch[1]);
      height = Number(sizeMatch[2]);
    }
    buffer = await renderSchemePng({
      title: post.topic,
      labels: Array.isArray(channel.scheme_labels) ? channel.scheme_labels : [],
      width,
      height,
    });
  }
  const processed = await storage.processImage(Readable.from(buffer));
  if (Math.min(Number(processed.width) || 0, Number(processed.height) || 0) < ADMIN_THRESHOLD_SHORT_SIDE) {
    await storage.removeFile(processed.filePath).catch(() => {});
    throw new PlusVibeError('content.image_failed', 502);
  }
  return {
    path: processed.filePath,
    mimeType: processed.mimeType,
    width: processed.width,
    height: processed.height,
    bytes: processed.bytes,
  };
}

async function deleteOldMaxPost(ctx, post, channel) {
  if (!post.max_message_id) return;
  try {
    await deleteMaxMessage(post.max_message_id, ctx.config.botToken, ctx.config.messagesUrl);
  } catch (error) {
    if (error?.status !== 404) throw error;
  }
  await ctx.pool.query(
    `UPDATE content_posts SET max_message_id = NULL, pinned = FALSE, updated_at = NOW() WHERE id = $1`,
    [post.id]
  );
  void channel;
}

async function mediaFileExists(filePath) {
  if (!filePath) return false;
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function restoreMissingVideoFile(ctx, postId) {
  const { pool } = ctx;
  const post = await loadPostWithChannel(pool, postId);
  if (!post) return { ok: false, error: 'missing' };
  const isVideoPost = String(post.media_mime || '').startsWith('video/') || post.ctype === 'video';
  if (!isVideoPost || (await mediaFileExists(post.media_path))) return { ok: true, post };
  if (post.status === 'sent') {
    const itemRes = await pool.query(
      `SELECT * FROM content_video_queue
       WHERE post_id = $1 AND status IN ('ready', 'assigned', 'missing')
       ORDER BY id DESC LIMIT 1`,
      [post.id]
    );
    const item = itemRes.rows[0];
    const restored = item ? await ensureQueuedVideoUsable(ctx, item) : null;
    if (!restored) return { ok: false, error: 'content.media_missing' };
    await pool.query(
      `UPDATE content_posts
       SET media_path = $2, media_mime = $3, media_width = $4, media_height = $5, updated_at = NOW()
       WHERE id = $1`,
      [
        post.id,
        restored.media_path,
        restored.media_mime || post.media_mime,
        restored.media_width ?? post.media_width,
        restored.media_height ?? post.media_height,
      ]
    );
    return { ok: true, post: (await loadPostWithChannel(pool, postId)) || post };
  }
  const regenerated = await runContentGenerate(ctx, { postId });
  const updated = await loadPostWithChannel(pool, postId);
  if (!regenerated.ok || !updated || !(await mediaFileExists(updated.media_path))) {
    return {
      ok: false,
      error: regenerated.error || regenerated.skipped || 'content.video_not_ready',
      post: updated || post,
    };
  }
  return { ok: true, post: updated };
}

export async function publishPostNow(ctx, postId, { republish = false, force = false } = {}) {
  const { pool, config } = ctx;
  let post = await loadPostWithChannel(pool, postId);
  if (!post) return { skipped: 'missing' };
  if (post.status === 'cancelled') return { skipped: 'cancelled' };
  if (post.channel_enabled === false) return { skipped: 'channel_disabled' };
  if (post.status === 'sending' && !force) return { skipped: 'busy' };
  if (republish) {
    try {
      await deleteOldMaxPost(ctx, post, post);
    } catch (error) {
      const message = String(error?.message || error).slice(0, 500);
      await pool.query('UPDATE content_posts SET error = $2, updated_at = NOW() WHERE id = $1', [
        postId,
        message,
      ]);
      await notify(pool, {
        channelId: post.channel_id,
        postId,
        level: 'error',
        code: 'publish_failed',
        params: { channelId: post.channel_id, postId, topic: post.topic, reason: message },
      });
      return { ok: false, error: message };
    }
  } else if (post.status !== 'ready' && !(force && post.text)) {
    return { skipped: 'not_ready' };
  }
  const restored = await restoreMissingVideoFile(ctx, postId);
  if (!restored.ok) {
    const message = String(restored.error || 'content.media_missing').slice(0, 500);
    await pool.query('UPDATE content_posts SET error = $2, updated_at = NOW() WHERE id = $1', [postId, message]);
    await notify(pool, {
      channelId: post.channel_id,
      postId,
      level: 'error',
      code: 'publish_failed',
      params: { channelId: post.channel_id, postId, topic: post.topic, reason: message },
    });
    return { ok: false, error: message };
  }
  post = restored.post;
  await pool.query(
    `UPDATE content_posts
     SET status = 'sending', error = NULL, updated_at = NOW(),
         send_attempts = CASE WHEN $2::boolean THEN 0 ELSE send_attempts END
     WHERE id = $1`,
    [postId, force ? true : false]
  );
  try {
    const attachments = [];
    const hasVideo = String(post.media_mime || '').startsWith('video/');
    await pool.query(
      `UPDATE content_posts SET upload_progress = 0, upload_stage = CASE WHEN $2 THEN 'uploading' ELSE '' END WHERE id = $1`,
      [postId, hasVideo]
    );
    if (post.media_path) {
      if (!isPathInside(config.mediaDirectory, post.media_path)) {
        throw new Error('content.media_outside_storage');
      }
      const buffer = await fs.readFile(post.media_path);
      const filename = path.basename(post.media_path);
      const isVideo = String(post.media_mime || '').startsWith('video/');
      let lastProgress = -1;
      const token = isVideo
        ? await uploadVideo(
            buffer,
            filename,
            post.media_mime || 'video/mp4',
            config.botToken,
            config.uploadUrl,
            {
              timeoutMs: 900_000,
              onProgress: async ({ percent }) => {
                const value = Math.max(0, Math.min(100, Number(percent) || 0));
                if (value === lastProgress) return;
                lastProgress = value;
                await pool
                  .query(
                    `UPDATE content_posts SET upload_progress = $2, upload_stage = 'uploading'
                     WHERE id = $1 AND status = 'sending'`,
                    [postId, value]
                  )
                  .catch(() => {});
              },
            }
          )
        : await uploadImage(
            buffer,
            filename,
            post.media_mime || 'image/jpeg',
            config.botToken,
            config.uploadUrl
          );
      if (isVideo) {
        await pool.query(
          `UPDATE content_posts SET upload_progress = 100, upload_stage = 'publishing'
           WHERE id = $1 AND status = 'sending'`,
          [postId]
        );
      }
      attachments.push({ type: isVideo ? 'video' : 'image', payload: { token } });
    }
    const message = formatContentPostMessage(post);
    const published = await publishMaxMessage(
      {
        chatId: post.max_chat_id,
        text: message.text,
        attachments,
        format: message.format,
      },
      config.botToken,
      config.messagesUrl,
      hasVideo
        ? { retryDelays: [10000, 20000, 30000, 60000, 60000, 90000, 90000, 120000, 120000, 120000] }
        : undefined
    );
    const mid = published.mid;
    if (!mid) throw new Error('content.max_message_id_missing');
    await pool.query(
      `UPDATE content_posts
       SET status = 'sent', max_message_id = $2, sent_at = NOW(), send_attempts = 0,
           retry_at = NULL, error = NULL, upload_progress = 100, upload_stage = 'sent', updated_at = NOW()
       WHERE id = $1`,
      [postId, mid]
    );
    await pool.query('DELETE FROM content_video_queue WHERE post_id = $1', [postId]);
    if (post.is_manifest) {
      try {
        await pinMaxMessage(
          { chatId: post.max_chat_id, messageId: mid, notify: false },
          config.botToken,
          config.messagesUrl
        );
        await pool.query(
          'UPDATE content_posts SET pinned = TRUE, updated_at = NOW() WHERE id = $1',
          [postId]
        );
        await notify(pool, {
          channelId: post.channel_id,
          postId,
          level: 'info',
          code: 'manifest_pinned',
          params: { channelId: post.channel_id, postId, topic: post.topic },
        });
      } catch (pinError) {
        await notify(pool, {
          channelId: post.channel_id,
          postId,
          level: 'warning',
          code: 'manifest_pin_failed',
          params: {
            channelId: post.channel_id,
            postId,
            topic: post.topic,
            reason: String(pinError?.message || pinError).slice(0, 300),
          },
        });
      }
    }
    return { ok: true, mid };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    const attempt = Number(post.send_attempts || 0) + 1;
    const delays = parseRetryDelays(post.retry_delays);
    if (attempt >= delays.length + 1) {
      await pool.query(
        `UPDATE content_posts
         SET status = 'failed', send_attempts = $2, retry_at = NULL, error = $3, updated_at = NOW()
         WHERE id = $1`,
        [postId, attempt, message]
      );
      await notify(pool, {
        channelId: post.channel_id,
        postId,
        level: 'error',
        code: 'publish_failed',
        params: { channelId: post.channel_id, postId, topic: post.topic, reason: message },
      });
    } else {
      const delaySeconds = delays[attempt - 1];
      const retryAt = new Date(Date.now() + delaySeconds * 1000);
      await pool.query(
        `UPDATE content_posts
         SET status = 'ready', send_attempts = $2, retry_at = $3, error = $4, updated_at = NOW()
         WHERE id = $1`,
        [postId, attempt, retryAt, message]
      );
    }
    return { ok: false, error: message };
  }
}

async function markGenerationFailed(ctx, post, channel, previousStatus, message) {
  const { pool } = ctx;
  if (previousStatus === 'sent') {
    await pool.query(
      `UPDATE content_posts SET status = 'sent', error = $2, updated_at = NOW() WHERE id = $1`,
      [post.id, message]
    );
    await notify(pool, {
      channelId: post.channel_id,
      postId: post.id,
      level: 'error',
      code: 'republish_failed',
      params: { channelId: post.channel_id, postId: post.id, topic: post.topic, reason: message },
    });
    return;
  }
  if (previousStatus === 'ready') {
    await pool.query(
      `UPDATE content_posts SET status = 'ready', error = $2, updated_at = NOW() WHERE id = $1`,
      [post.id, message]
    );
    await notify(pool, {
      channelId: post.channel_id,
      postId: post.id,
      level: 'warning',
      code: 'generation_failed',
      params: { channelId: post.channel_id, postId: post.id, topic: post.topic, reason: message },
    });
    return;
  }
  const attempts = Number(post.generation_attempts || 0) + 1;
  const maxAttempts = Number(channel.max_attempts) || 3;
  if (attempts >= maxAttempts) {
    await pool.query(
      `UPDATE content_posts
       SET status = 'failed', generation_attempts = $2, retry_at = NULL, error = $3, updated_at = NOW()
       WHERE id = $1`,
      [post.id, attempts, message]
    );
    await notify(pool, {
      channelId: post.channel_id,
      postId: post.id,
      level: 'error',
      code: 'generation_failed',
      params: { channelId: post.channel_id, postId: post.id, topic: post.topic, reason: message },
    });
  } else {
    const retryAt = new Date(Date.now() + GENERATION_RETRY_BASE_MS * attempts);
    await pool.query(
      `UPDATE content_posts
       SET status = 'planned', generation_attempts = $2, retry_at = $3, error = $4, updated_at = NOW()
       WHERE id = $1`,
      [post.id, attempts, retryAt, message]
    );
  }
}

export async function runContentGenerate(ctx, { postId, republish = false }) {
  const { pool } = ctx;
  const post = await loadPostWithChannel(pool, postId);
  if (!post) return { skipped: 'missing' };
  if (post.status === 'cancelled') return { skipped: 'cancelled' };
  if (post.channel_enabled === false) return { skipped: 'channel_disabled' };
  if (post.status === 'generating' || post.status === 'sending') return { skipped: 'busy' };
  if (post.status === 'sent' && !republish) return { skipped: 'already_sent' };
  const previousStatus = post.status;
  let queuedVideo = null;
  let videoFallbackToCover = false;
  if (post.ctype === 'video') {
    queuedVideo = await consumeQueuedVideo(ctx, post);
    if (!queuedVideo) {
      const channelRow = (await loadChannel(pool, post.channel_id)) || post;
      for (let attempt = 0; attempt < 2 && !queuedVideo; attempt += 1) {
        const searched = await searchQueueVideo(ctx, channelRow).catch(() => null);
        if (searched?.ok && searched.item) {
          queuedVideo = await consumeQueuedVideo(ctx, post);
        }
      }
    }
    if (!queuedVideo) {
      if (post.video_fallback_cover === false) {
        await pool.query(
          `UPDATE content_posts
           SET status = 'planned', error = 'content.video_not_ready',
               retry_at = NOW() + INTERVAL '15 minutes', updated_at = NOW()
           WHERE id = $1`,
          [postId]
        );
        await notify(pool, {
          channelId: post.channel_id,
          postId,
          level: 'warning',
          code: 'generation_failed',
          params: { channelId: post.channel_id, postId, topic: post.topic, reason: 'no_video_queued' },
        });
        return { ok: false, skipped: 'video_not_ready' };
      }
      videoFallbackToCover = true;
    }
  }
  await pool.query(
    `UPDATE content_posts SET status = 'generating', error = NULL, updated_at = NOW() WHERE id = $1`,
    [postId]
  );
  try {
    const client = providerClient(ctx);
    const model = effectiveModel(post, 'text_model', ctx.config.plusvibeTextModel);
    let userText = renderTemplate(post.post_user_template, {
      topic: queuedVideo ? queuedVideo.title || post.topic : post.topic,
      ctype: post.ctype,
      manifest_note: post.is_manifest ? post.manifest_note : '',
    });
    if (queuedVideo) {
      const videoText = String(queuedVideo.transcript_ru || queuedVideo.transcript || '').slice(0, 2400);
      userText += `\n\nМатериал для поста — видео.\nНазвание видео: ${queuedVideo.title || ''}\nСодержание/транскрипт: ${videoText}\nНапиши пост на основе этого видео: заголовок и текст должны точно соответствовать его содержанию, без выдуманных фактов.`;
    }
    const result = await client.chatJson({
      model,
      messages: [
        { role: 'system', content: post.post_system_prompt },
        { role: 'user', content: userText },
      ],
      maxTokens: 4000,
      temperature: 0.8,
    });
    await recordUsage(pool, {
      channelId: post.channel_id,
      postId: post.id,
      kind: 'text',
      model,
      usage: result.usage,
      costRub: result.costRub,
    });
    const generated = normalizeGeneratedPost(result.obj, post.topic, post.ctype);
    if (!generated) throw new PlusVibeError('content.provider_empty_response', 502);
    if (hasForeignScript(generated.title)) {
      throw new PlusVibeError('content.script_failed', 422, 'foreign_script_title');
    }
    if (hasContentHtml(generated.text)) {
      generated.text = sanitizeContentHtml(generated.text);
    }
    const check = scriptCheck(generated.text, post.stop_phrases);
    if (!check.ok) throw new PlusVibeError('content.script_failed', 422, check.reason);
    let media;
    if (queuedVideo) {
      media = {
        path: queuedVideo.media_path,
        mimeType: queuedVideo.media_mime || 'video/mp4',
        width: queuedVideo.media_width || null,
        height: queuedVideo.media_height || null,
      };
      generated.videoMeta = queuedVideo.video_meta && typeof queuedVideo.video_meta === 'object' ? queuedVideo.video_meta : {};
      if (generated.videoMeta.attributionText) {
        generated.text = appendVideoAttribution(generated.text, generated.videoMeta.attributionText);
      }
    } else if (videoFallbackToCover) {
      generated.videoMeta = { fallback: true, reason: 'no_video_queued' };
      const history = await loadImageHistory(ctx, post.channel_id, post.id);
      media = await generatePostCover(ctx, { channel: post, post, generated, history });
      if (media?.finalPrompt) generated.imagePrompt = media.finalPrompt;
      if (media?.imageText !== undefined) generated.imageText = media.imageText;
      if (media?.imageMeta) generated.imageMeta = media.imageMeta;
      if (media?.imageMeta?.attributionText) {
        generated.text = appendVideoAttribution(generated.text, media.imageMeta.attributionText);
      }
    } else {
      media = await generateMediaForPost(ctx, {
        channel: post,
        post,
        generated,
      });
      if (media?.finalPrompt) generated.imagePrompt = media.finalPrompt;
      if (media?.imageText !== undefined) generated.imageText = media.imageText;
      if (media?.imageMeta) generated.imageMeta = media.imageMeta;
      if (media?.imageMeta?.attributionText) {
        generated.text = appendVideoAttribution(generated.text, media.imageMeta.attributionText);
      }
    }
    const db = await pool.connect();
    let saved;
    try {
      await db.query('BEGIN');
      const old = await db.query('SELECT * FROM content_posts WHERE id = $1 FOR UPDATE', [postId]);
      const current = old.rows[0];
      if (!current) throw new PlusVibeError('content.post_not_found', 404);
      const hadContent = Boolean(String(current.text || '').trim() || current.media_path);
      if (hadContent) await snapshotVersion(db, current);
      const nextVersion = hadContent ? (Number(current.version) || 1) + 1 : 1;
      const mediaChanged =
        (media?.path || null) !== (current.media_path || null) && media && !media.kept;
      saved = await saveGeneratedPost(
        db,
        current,
        generated,
        media,
        nextVersion
      );
      await db.query('COMMIT');
      if (mediaChanged && current.media_path) {
        await ctx.storage?.removeFile?.(current.media_path).catch?.(() => {});
      }
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
    if (previousStatus === 'sent' && republish && post.max_message_id) {
      const deleted = await deleteOldMaxPost(ctx, saved, post);
      void deleted;
      const published = await publishPostNow(ctx, postId, { republish: false, force: true });
      if (!published.ok) return { ok: false, error: published.error };
    }
    return { ok: true, postId };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    await markGenerationFailed(ctx, post, post, previousStatus, message);
    return { ok: false, error: message };
  }
}

export async function runContentRegenerateImage(ctx, { postId } = {}) {
  const { pool } = ctx;
  const post = await loadPostWithChannel(pool, postId);
  if (!post) return { skipped: 'missing' };
  if (post.status === 'cancelled') return { skipped: 'cancelled' };
  if (post.channel_enabled === false) return { skipped: 'channel_disabled' };
  const canGenerateImage =
    post.ctype === 'post' || (post.ctype === 'screenshot' && !post.media_path);
  if (!canGenerateImage) throw new PlusVibeError('content.image_not_supported', 409);
  if (post.status === 'generating' || post.status === 'sending') return { skipped: 'busy' };
  if (!String(post.text || '').trim()) throw new PlusVibeError('content.post_not_ready', 409);
  const previousStatus = post.status;
  await pool.query(
    `UPDATE content_posts SET status = 'generating', error = NULL, updated_at = NOW() WHERE id = $1`,
    [postId]
  );
  try {
    const generated = {
      imagePrompt: post.image_prompt || post.title || post.topic,
      title: post.title || post.topic,
      text: post.text || '',
    };
    const media = await generateMediaForPost(ctx, { channel: post, post, generated });
    if (!media) throw new PlusVibeError('content.image_failed', 502);
    const db = await pool.connect();
    let saved;
    let previousMediaPath = null;
    try {
      await db.query('BEGIN');
      const old = await db.query('SELECT * FROM content_posts WHERE id = $1 FOR UPDATE', [postId]);
      const current = old.rows[0];
      if (!current) throw new PlusVibeError('content.post_not_found', 404);
      previousMediaPath = current.media_path;
      await snapshotVersion(db, current);
      const nextVersion = (Number(current.version) || 1) + 1;
      const updated = await db.query(
        `UPDATE content_posts
         SET media_path = $2, media_mime = $3, media_width = $4, media_height = $5,
             version = $6, status = 'ready', error = NULL, retry_at = NULL, updated_at = NOW(),
             image_prompt = $7, image_text = $8, image_meta = $9::jsonb
         WHERE id = $1
         RETURNING *`,
        [
          postId,
          media.path,
          media.mimeType,
          media.width,
          media.height,
          nextVersion,
          media.finalPrompt || post.image_prompt || '',
          media.imageText || '',
          JSON.stringify(media.imageMeta || {}),
        ]
      );
      saved = updated.rows[0];
      await snapshotVersion(db, saved);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      db.release();
    }
    if (previousMediaPath && previousMediaPath !== media.path) {
      await ctx.storage?.removeFile?.(previousMediaPath).catch?.(() => {});
    }
    if (previousStatus === 'sent' && post.max_message_id) {
      await deleteOldMaxPost(ctx, saved, post);
      const published = await publishPostNow(ctx, postId, { republish: false, force: true });
      if (!published.ok) return { ok: false, error: published.error };
    }
    return { ok: true, postId };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    if (previousStatus === 'sent') {
      await pool.query(
        `UPDATE content_posts SET status = 'sent', error = $2, updated_at = NOW() WHERE id = $1`,
        [postId, message]
      );
      await notify(pool, {
        channelId: post.channel_id,
        postId,
        level: 'error',
        code: 'republish_failed',
        params: { channelId: post.channel_id, postId, topic: post.topic, reason: message },
      });
    } else {
      await pool.query(
        `UPDATE content_posts SET status = $2, error = $3, updated_at = NOW() WHERE id = $1`,
        [postId, previousStatus, message]
      );
      await notify(pool, {
        channelId: post.channel_id,
        postId,
        level: 'warning',
        code: 'generation_failed',
        params: { channelId: post.channel_id, postId, topic: post.topic, reason: message },
      });
    }
    return { ok: false, error: message };
  }
}

export async function contentTick(ctx) {
  const { pool, queue } = ctx;
  const channels = await pool.query('SELECT * FROM content_channels WHERE enabled = TRUE');
  const summary = { channels: channels.rows.length, generated: 0, published: 0, recovered: 0 };
  for (const channel of channels.rows) {
    const recovered = await pool.query(
      `UPDATE content_posts
       SET status = 'failed', retry_at = NULL, error = 'content.stale_sending', updated_at = NOW()
       WHERE channel_id = $1 AND status = 'sending'
         AND updated_at < NOW() - ($2::double precision * INTERVAL '1 minute')
       RETURNING id, topic`,
      [channel.id, Number(channel.stale_after_minutes) || 120]
    );
    for (const row of recovered.rows) {
      summary.recovered += 1;
      await notify(pool, {
        channelId: channel.id,
        postId: row.id,
        level: 'error',
        code: 'publish_failed',
        params: { channelId: channel.id, postId: row.id, topic: row.topic, reason: 'stale' },
      });
    }
    const staleGeneratingMinutes = Math.min(Number(channel.stale_after_minutes) || 120, 30);
    const recoveredGenerating = await pool.query(
      `UPDATE content_posts
       SET status = 'planned', retry_at = NULL, error = 'content.stale_generating',
           generation_attempts = generation_attempts + 1, updated_at = NOW()
       WHERE channel_id = $1 AND status = 'generating'
         AND updated_at < NOW() - ($2::double precision * INTERVAL '1 minute')
       RETURNING id, topic`,
      [channel.id, staleGeneratingMinutes]
    );
    for (const row of recoveredGenerating.rows) {
      summary.recovered += 1;
      await notify(pool, {
        channelId: channel.id,
        postId: row.id,
        level: 'warning',
        code: 'generation_failed',
        params: { channelId: channel.id, postId: row.id, topic: row.topic, reason: 'stale_generating' },
      });
    }
    const dueGeneration = await pool.query(
      `SELECT id FROM content_posts
       WHERE channel_id = $1 AND status = 'planned'
         AND publish_at <= NOW() + ($2::double precision * INTERVAL '1 hour')
         AND (retry_at IS NULL OR retry_at <= NOW())
       ORDER BY publish_at ASC LIMIT 5`,
      [channel.id, Number(channel.generation_lead_hours) || 36]
    );
    for (const row of dueGeneration.rows) {
      if (queue) {
        await enqueueContentGenerate(queue, { postId: Number(row.id) }).catch(() => {});
      }
      summary.generated += 1;
    }
    const duePublish = await pool.query(
      `SELECT id FROM content_posts
       WHERE channel_id = $1 AND status = 'ready'
         AND publish_at <= NOW()
         AND (retry_at IS NULL OR retry_at <= NOW())
       ORDER BY publish_at ASC LIMIT 10`,
      [channel.id]
    );
    for (const row of duePublish.rows) {
      if (queue) {
        await enqueueContentPublish(queue, { postId: Number(row.id) }).catch(() => {});
      }
      summary.published += 1;
    }
  }
  return summary;
}

export async function validateScreenshotMedia(media) {
  if (!media) return false;
  const shortSide = Math.min(Number(media.width) || 0, Number(media.height) || 0);
  return shortSide >= ADMIN_THRESHOLD_SHORT_SIDE;
}

export function todayInChannel(channel, now = new Date()) {
  return formatDateInTimeZone(now, channel?.timezone || 'Asia/Krasnoyarsk');
}
