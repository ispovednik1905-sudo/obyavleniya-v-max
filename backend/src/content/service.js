import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { uploadImage, publishMaxMessage, deleteMaxMessage, pinMaxMessage } from '../max.js';
import { createPlusVibeClient, PlusVibeError } from './plusvibe.js';
import { computeMonthSlots, formatDateInTimeZone } from './scheduling.js';
import {
  normalizeCtype,
  normalizeGeneratedPost,
  normalizeTopic,
  parseRetryDelays,
  renderTemplate,
  scriptCheck,
} from './script.js';
import { renderSchemePng } from './scheme.js';
import { isPathInside } from '../upload.js';
import { enqueueContentGenerate, enqueueContentPublish } from '../queue.js';

const ADMIN_THRESHOLD_SHORT_SIDE = 720;
const GENERATION_RETRY_BASE_MS = 5 * 60 * 1000;
const PLAN_BATCH_SIZE = 12;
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
            c.retry_delays, c.max_attempts, c.stale_after_minutes, c.use_fewshot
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
         image_prompt = $9, error = NULL, retry_at = NULL, generation_attempts = 0,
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
  const avoid = [];
  const usages = [];
  let attempts = 0;
  const maxAttempts = Math.ceil(count / PLAN_BATCH_SIZE) + 4;
  while (topics.length < count && attempts < maxAttempts) {
    attempts += 1;
    const remaining = count - topics.length;
    const batchCount = Math.min(PLAN_BATCH_SIZE, remaining);
    const userText = renderTemplate(channel.plan_user_template, {
      month,
      count: batchCount,
      avoid: avoid.length ? avoid.slice(-40).join('; ') : '-',
    });
    const result = await client.chatJson({
      model,
      messages: [
        { role: 'system', content: channel.plan_system_prompt },
        { role: 'user', content: userText },
      ],
      maxTokens: 2000,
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
          isManifest ? 'post' : normalizeCtype(topic.ctype),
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

async function generateMediaForPost(ctx, { channel, post, generated }) {
  if (post.ctype === 'screenshot') {
    if (post.media_path) {
      return {
        path: post.media_path,
        mimeType: post.media_mime,
        width: post.media_width,
        height: post.media_height,
        kept: true,
      };
    }
    return null;
  }
  const storage = ctx.storage;
  if (!storage) throw new PlusVibeError('content.storage_missing', 500);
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
  } else {
    const client = providerClient(ctx);
    const model = effectiveModel(channel, 'image_model', ctx.config.plusvibeImageModel);
    const prompt = renderTemplate(channel.image_prompt_template, {
      style: channel.image_style_prompt,
      topic: post.topic,
      image_prompt: generated.imagePrompt || post.topic,
    });
    try {
      const referenceImages = channel.use_fewshot ? await loadFewshotReferences() : [];
      const image = await client.generateImage({
        model,
        prompt,
        size: channel.image_size || '1024x1536',
        referenceImages,
      });
      buffer = image.buffer;
      await recordUsage(ctx.pool, {
        channelId: post.channel_id,
        postId: post.id,
        kind: 'image',
        model,
        costRub: image.costRub,
      });
    } catch (error) {
      if (error instanceof PlusVibeError) throw error;
      throw new PlusVibeError('content.image_failed', 502, String(error?.message || error));
    }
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

export async function publishPostNow(ctx, postId, { republish = false, force = false } = {}) {
  const { pool, config } = ctx;
  const post = await loadPostWithChannel(pool, postId);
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
  await pool.query(
    `UPDATE content_posts
     SET status = 'sending', error = NULL, updated_at = NOW(),
         send_attempts = CASE WHEN $2::boolean THEN 0 ELSE send_attempts END
     WHERE id = $1`,
    [postId, force ? true : false]
  );
  try {
    const attachments = [];
    if (post.media_path) {
      if (!isPathInside(config.mediaDirectory, post.media_path)) {
        throw new Error('content.media_outside_storage');
      }
      const buffer = await fs.readFile(post.media_path);
      const filename = path.basename(post.media_path);
      const token = await uploadImage(
        buffer,
        filename,
        post.media_mime || 'image/jpeg',
        config.botToken,
        config.uploadUrl
      );
      attachments.push({ type: 'image', payload: { token } });
    }
    const published = await publishMaxMessage(
      {
        chatId: post.max_chat_id,
        text: post.text,
        attachments,
        format: '',
      },
      config.botToken,
      config.messagesUrl
    );
    const mid = published.mid;
    if (!mid) throw new Error('content.max_message_id_missing');
    await pool.query(
      `UPDATE content_posts
       SET status = 'sent', max_message_id = $2, sent_at = NOW(), send_attempts = 0,
           retry_at = NULL, error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [postId, mid]
    );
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
  await pool.query(
    `UPDATE content_posts SET status = 'generating', error = NULL, updated_at = NOW() WHERE id = $1`,
    [postId]
  );
  try {
    const client = providerClient(ctx);
    const model = effectiveModel(post, 'text_model', ctx.config.plusvibeTextModel);
    const userText = renderTemplate(post.post_user_template, {
      topic: post.topic,
      ctype: post.ctype,
      manifest_note: post.is_manifest ? post.manifest_note : '',
    });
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
    const check = scriptCheck(generated.text, post.stop_phrases);
    if (!check.ok) throw new PlusVibeError('content.script_failed', 422, check.reason);
    const media = await generateMediaForPost(ctx, {
      channel: post,
      post,
      generated,
    });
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
  if (post.ctype !== 'post') throw new PlusVibeError('content.image_not_supported', 409);
  if (post.status === 'generating' || post.status === 'sending') return { skipped: 'busy' };
  if (!String(post.text || '').trim()) throw new PlusVibeError('content.post_not_ready', 409);
  const previousStatus = post.status;
  await pool.query(
    `UPDATE content_posts SET status = 'generating', error = NULL, updated_at = NOW() WHERE id = $1`,
    [postId]
  );
  try {
    const generated = { imagePrompt: post.image_prompt || post.title || post.topic };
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
             version = $6, status = 'ready', error = NULL, retry_at = NULL, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [postId, media.path, media.mimeType, media.width, media.height, nextVersion]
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
