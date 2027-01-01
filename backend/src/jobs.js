import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { publishListingJob } from './publish.js';
import {
  deleteVkPost,
  resolveVkCredentials,
  safeError,
  sendSyncAlert,
  syncListingToVk,
  syncVkPostToMax,
} from './sync-platforms.js';
import {
  buildListingAttachments,
  buildListingText,
  deleteMaxMessage,
  editMaxMessage,
  getMaxMessage,
} from './max.js';
import { uploadListingImages } from './listing-media.js';
import { backendMessages } from './i18n/ru.js';
import { isPathInside } from './upload.js';
import {
  JOB_NAMES,
  enqueueMaxChannelToVk,
  enqueueMaxMessageSync,
  enqueueMaxToVk,
} from './queue.js';
import {
  extractMirroredMessage,
  formatMirroredChannelText,
  hashMirroredContent,
  normalizeMirrorText,
} from './channel-mirror.js';
import {
  getEffectivePublishChatId,
  getVkDailyLimitUntil,
  setVkDailyLimitUntil,
} from './settings.js';
import { fetchWithRetry } from './fetch-retry.js';
import {
  contentTick,
  publishPostNow,
  runContentGenerate,
  runContentPlan,
  runContentRegenerateImage,
} from './content/service.js';
import { recurringTick } from './recurring.js';
import { adTick } from './content/ads.js';

async function recordSyncLog(pool, entry) {
  await pool.query(
    `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, target_id, status, error_message)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.ruleId || null,
      entry.sourcePlatform,
      entry.sourceId || null,
      entry.targetPlatform,
      entry.targetId || null,
      entry.status,
      entry.errorMessage || null,
    ]
  );
}

async function completeWebhookEvent(pool, job, status) {
  if (!job.data?.eventId || !job.data?.groupId) return;
  await pool.query(
    `UPDATE processed_webhook_events
     SET completed_jobs = completed_jobs + 1,
         status = CASE
           WHEN status = 'failed' THEN 'failed'
           WHEN $3 = 'failed' THEN 'failed'
           WHEN completed_jobs + 1 >= expected_jobs THEN 'processed'
           ELSE 'queued'
         END,
         updated_at = NOW()
     WHERE provider = 'vk' AND group_id = $1 AND provider_event_id = $2`,
    [String(job.data.groupId), String(job.data.eventId), status]
  );
}

async function loadVkPostsForListing(pool, maxMessageId, maxChatId) {
  if (!maxMessageId) return [];
  const result = await pool.query(
    `SELECT r.id AS rule_id, sm.target_chat_id AS vk_group_id, sm.target_message_id AS post_id
     FROM synced_messages sm
     LEFT JOIN sync_rules r
       ON r.vk_group_id::text = sm.target_chat_id
      AND r.max_chat_id = sm.source_chat_id
     WHERE sm.source_platform = 'max'
       AND sm.source_message_id = $1
       AND sm.source_chat_id = $2
       AND sm.target_platform = 'vk'
     ORDER BY sm.target_chat_id`,
    [String(maxMessageId), String(maxChatId)]
  );
  return result.rows;
}

function vkDailyLimitDelayMs(error) {
  return Math.max(60_000, (Number(error?.retryAfter) || 3600) * 1000);
}

async function rememberVkDailyLimit(pool, error) {
  const until = Date.now() + vkDailyLimitDelayMs(error);
  await setVkDailyLimitUntil(pool, until).catch(() => {});
  return until;
}

async function handleMaxToVk(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const ruleResult = await pool.query('SELECT * FROM sync_rules WHERE id = $1 AND enabled = TRUE', [
    job.data.ruleId,
  ]);
  const rule = ruleResult.rows[0];
  if (!rule) return { skipped: 'rule_missing' };
  if (!['max_to_vk', 'both'].includes(rule.direction)) return { skipped: 'direction_disabled' };
  const dailyUntil = await getVkDailyLimitUntil(pool).catch(() => 0);
  if (dailyUntil > Date.now()) {
    const delay = dailyUntil - Date.now();
    if (ctx.queue) {
      await enqueueMaxToVk(
        ctx.queue,
        { listingId: job.data.listingId, ruleId: rule.id },
        { delay, suffix: `retry-${dailyUntil}` }
      ).catch(() => {});
    }
    return { skipped: 'vk_daily_limit', retryAfter: Math.ceil(delay / 1000) };
  }

  try {
    const result = await syncListingToVk(job.data.listingId, rule, { pool, config, secrets, vk });
    if (result.skipped) {
      await recordSyncLog(pool, {
        ruleId: rule.id,
        sourcePlatform: 'max',
        sourceId: String(job.data.listingId),
        targetPlatform: 'vk',
        status: 'skipped',
        errorMessage: result.skipped,
      });
      return result;
    }
    await recordSyncLog(pool, {
      ruleId: rule.id,
      sourcePlatform: 'max',
      sourceId: result.sourceId,
      targetPlatform: 'vk',
      targetId: result.targetId,
      status: 'success',
    });
    return result;
  } catch (error) {
    const message = safeError(error);
    if (error?.dailyLimit) {
      const until = await rememberVkDailyLimit(pool, error);
      const delay = until - Date.now();
      await recordSyncLog(pool, {
        ruleId: rule.id,
        sourcePlatform: 'max',
        sourceId: String(job.data.listingId),
        targetPlatform: 'vk',
        status: 'skipped',
        errorMessage: 'vk_daily_limit',
      }).catch(() => {});
      if (ctx.queue) {
        await enqueueMaxToVk(
          ctx.queue,
          { listingId: job.data.listingId, ruleId: rule.id },
          { delay, suffix: `retry-${until}` }
        ).catch(() => {});
      }
      return { skipped: 'vk_daily_limit', retryAfter: Math.ceil(delay / 1000) };
    }
    await recordSyncLog(pool, {
      ruleId: rule.id,
      sourcePlatform: 'max',
      sourceId: String(job.data.listingId),
      targetPlatform: 'vk',
      status: 'error',
      errorMessage: message,
    });
    if (error.status === 403 || error.status === 429) {
      await sendSyncAlert(`${error.status} for rule ${rule.id}: ${message}`, ctx).catch(() => {});
    }
    throw error;
  }
}

async function handleVkToMax(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const ruleResult = await pool.query('SELECT * FROM sync_rules WHERE id = $1 AND enabled = TRUE', [
    job.data.ruleId,
  ]);
  const rule = ruleResult.rows[0];
  if (!rule) {
    await completeWebhookEvent(pool, job, 'failed');
    return { skipped: 'rule_missing' };
  }
  if (!['vk_to_max', 'both'].includes(rule.direction)) {
    await recordSyncLog(pool, {
      ruleId: rule.id,
      sourcePlatform: 'vk',
      sourceId: String(job.data.post?.id || ''),
      targetPlatform: 'max',
      status: 'skipped',
      errorMessage: 'direction_disabled',
    });
    await completeWebhookEvent(pool, job, 'processed');
    return { skipped: 'direction_disabled' };
  }

  try {
    const result = await syncVkPostToMax(job.data.post, rule, { pool, config, secrets, vk });
    await recordSyncLog(pool, {
      ruleId: rule.id,
      sourcePlatform: 'vk',
      sourceId: String(job.data.post?.id || ''),
      targetPlatform: 'max',
      targetId: result.targetId,
      status: 'success',
    });
    await completeWebhookEvent(pool, job, 'processed');
    return result;
  } catch (error) {
    const message = safeError(error);
    await recordSyncLog(pool, {
      ruleId: rule.id,
      sourcePlatform: 'vk',
      sourceId: String(job.data.post?.id || ''),
      targetPlatform: 'max',
      status: 'error',
      errorMessage: message,
    });
    if (error.status === 403 || error.status === 429) {
      await sendSyncAlert(`${error.status} for rule ${rule.id}: ${message}`, ctx).catch(() => {});
    }
    await completeWebhookEvent(pool, job, 'failed');
    throw error;
  }
}

async function handleMarkSold(job, ctx) {
  const { pool, config } = ctx;
  const result = await pool.query(
    `SELECT l.*, u.username AS seller_username, u.first_name AS seller_first_name,
            c.label AS category_label, sc.label AS subcategory_label
     FROM listings l
     JOIN users u ON u.user_id = l.user_id
     LEFT JOIN categories c ON c.code = l.category_code
     LEFT JOIN categories sc ON sc.code = l.subcategory_code
     WHERE l.id = $1`,
    [job.data.listingId]
  );
  const listing = result.rows[0];
  if (!listing) return { skipped: 'missing' };
  if (!listing.max_message_id) return { skipped: 'not_published' };

  const listingView = {
    ...listing,
    category_label: listing.category_label || listing.category_code || '',
  };
  const publishChatId = await getEffectivePublishChatId(pool, config);
  const imageTokens = await uploadListingImages(pool, config, listing.id);
  const attachments = buildListingAttachments({
    imageTokens,
    botUsername: config.botUsername,
    sellerId: listing.user_id,
  });
  await editMaxMessage(
    {
      messageId: listing.max_message_id,
      text: backendMessages.post.soldText(buildListingText(listingView)),
      attachments,
      chatId: publishChatId,
    },
    config.botToken,
    config.messagesUrl
  );

  if (config.syncEnabled) {
    await handleMaxMessageSync(
      { data: { chatId: publishChatId, mid: listing.max_message_id } },
      ctx
    );
  }
  return { ok: true };
}

async function handleHideListing(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const result = await pool.query('SELECT * FROM listings WHERE id = $1', [job.data.listingId]);
  const listing = result.rows[0];
  if (!listing) return { skipped: 'missing' };

  if (listing.max_message_id) {
    await deleteMaxMessage(listing.max_message_id, config.botToken, config.messagesUrl).catch(
      async (error) => {
        await recordSyncLog(pool, {
          sourcePlatform: 'max',
          sourceId: listing.max_message_id,
          targetPlatform: 'max',
          status: 'error',
          errorMessage: `hide: ${safeError(error)}`,
        });
      }
    );

    const publishChatId = await getEffectivePublishChatId(pool, config);
    const posts = await loadVkPostsForListing(pool, listing.max_message_id, publishChatId);
    for (const post of posts) {
      try {
        await deleteVkPost({ pool, config, secrets, vk }, post.vk_group_id, post.post_id);
      } catch (error) {
        await recordSyncLog(pool, {
          ruleId: post.rule_id,
          sourcePlatform: 'max',
          sourceId: String(listing.max_message_id),
          targetPlatform: 'vk',
          targetId: post.post_id,
          status: 'error',
          errorMessage: `hide: ${safeError(error)}`,
        });
      }
    }
  }
  await pool.query("UPDATE listings SET status = 'blocked' WHERE id = $1", [listing.id]);
  return { ok: true };
}

async function handleDeleteListing(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const maxMessageId = String(job.data?.maxMessageId || '');
  if (!maxMessageId) return { skipped: 'no_message' };

  if (config.botToken) {
    await deleteMaxMessage(maxMessageId, config.botToken, config.messagesUrl).catch(async (error) => {
      await recordSyncLog(pool, {
        sourcePlatform: 'max',
        sourceId: maxMessageId,
        targetPlatform: 'max',
        status: 'error',
        errorMessage: `delete: ${safeError(error)}`,
      }).catch(() => {});
    });
  }

  const posts = await pool.query(
    `SELECT target_chat_id AS vk_group_id, target_message_id AS post_id
     FROM synced_messages
     WHERE source_platform = 'max' AND source_message_id = $1 AND target_platform = 'vk'`,
    [maxMessageId]
  );
  for (const post of posts.rows) {
    try {
      await deleteVkPost({ pool, config, secrets, vk }, post.vk_group_id, post.post_id);
    } catch (error) {
      await recordSyncLog(pool, {
        sourcePlatform: 'max',
        sourceId: maxMessageId,
        targetPlatform: 'vk',
        targetId: post.post_id,
        status: 'error',
        errorMessage: `delete: ${safeError(error)}`,
      }).catch(() => {});
    }
  }

  await pool
    .query(
      `DELETE FROM synced_messages
       WHERE (source_platform = 'max' AND source_message_id = $1)
          OR (target_platform = 'max' AND target_message_id = $1)`,
      [maxMessageId]
    )
    .catch(() => {});
  return { ok: true };
}

const MAX_IMAGE_BYTES_LIMIT = 10 * 1024 * 1024;

async function fetchMaxImage(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) {
    throw new Error('MAX image URL must use HTTPS');
  }
  const response = await fetchWithRetry(url, { timeoutMs: 20_000 }, 3, 1000);
  if (!response.ok) throw new Error(`MAX image download failed: ${response.status}`);
  const contentType = (response.headers.get('content-type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_IMAGE_BYTES_LIMIT) throw new Error('MAX image exceeds 10 MB limit');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) throw new Error('MAX image is empty');
  if (buffer.length > MAX_IMAGE_BYTES_LIMIT) throw new Error('MAX image exceeds 10 MB limit');
  if (contentType === 'image/jpeg' || contentType === 'image/png') {
    return {
      buffer,
      mimeType: contentType,
      filename: contentType === 'image/png' ? 'photo.png' : 'photo.jpg',
    };
  }
  const converted = await sharp(buffer)
    .rotate()
    .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { buffer: converted, mimeType: 'image/jpeg', filename: 'photo.jpg' };
}

async function runWithConcurrency(items, concurrency, worker) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) return;
      await worker(item);
    }
  });
  await Promise.all(workers);
}

async function deleteVkWallPostWithFallback(ctx, groupId, postId, credentials) {
  const tokens = [credentials.token, credentials.postToken].filter(Boolean);
  let lastError;
  for (const token of tokens) {
    try {
      await ctx.vk.call(
        'wall.delete',
        { owner_id: -Number(groupId), post_id: String(postId) },
        token,
        { skipRateLimit: true }
      );
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('VK wall.delete failed');
}

function mirrorContentHash(content) {
  return hashMirroredContent(content?.text || '', content?.images || []);
}

async function uploadMirrorImages(ctx, images, groupId, credentials, mid) {
  const attachments = [];
  for (const item of images || []) {
    try {
      const image = await fetchMaxImage(item?.url);
      attachments.push(
        await ctx.vk.uploadWallPhoto(
          image.buffer,
          image.mimeType,
          image.filename,
          groupId,
          credentials.token
        )
      );
    } catch (error) {
      await recordSyncLog(ctx.pool, {
        sourcePlatform: 'max',
        sourceId: mid,
        targetPlatform: 'vk',
        status: 'error',
        errorMessage: `channel image: ${safeError(error)}`,
      }).catch(() => {});
    }
  }
  return attachments;
}

function extractVkPhotoAttachments(item) {
  if (!item || !Array.isArray(item.attachments)) return [];
  return item.attachments
    .filter(
      (attachment) =>
        attachment?.type === 'photo' &&
        attachment.photo?.owner_id !== undefined &&
        attachment.photo?.id !== undefined
    )
    .map((attachment) => `photo${attachment.photo.owner_id}_${attachment.photo.id}`);
}

async function createVkMirrorPost(
  ctx,
  { groupId, credentials, content, mid, reuseAttachments = null }
) {
  if (!credentials.token) throw new Error('VK user token is not configured');
  const postToken = credentials.postToken || credentials.token;
  if (!postToken) throw new Error('VK posting token is not configured');
  const attachments =
    Array.isArray(reuseAttachments) && reuseAttachments.length === content.images.length
      ? reuseAttachments
      : await uploadMirrorImages(ctx, content.images, groupId, credentials, mid);
  const post = await ctx.vk.call(
    'wall.post',
    {
      owner_id: -Number(groupId),
      from_group: 1,
      message: (content.text || '').slice(0, 4000) || ' ',
      ...(attachments.length ? { attachments: attachments.join(',') } : {}),
    },
    postToken,
    { rateLimitKey: groupId }
  );
  const postId = String(post?.post_id || '');
  if (!postId) throw new Error('VK wall.post returned no post_id');
  return postId;
}

async function replaceVkMirrorPost(
  ctx,
  { row, groupId, credentials, content, reuseAttachments = null }
) {
  const mid = String(row.source_message_id);
  const oldPostId = String(row.target_message_id);
  const newPostId = await createVkMirrorPost(ctx, {
    groupId,
    credentials,
    content,
    mid,
    reuseAttachments,
  });
  const hash = mirrorContentHash(content);

  await ctx.pool.query(
    `UPDATE synced_messages
     SET target_message_id = $1, source_hash = $2, synced_at = NOW()
     WHERE id = $3`,
    [newPostId, hash, row.id]
  );
  await ctx.pool
    .query('UPDATE listings SET vk_post_id = $1 WHERE max_message_id = $2 AND vk_post_id = $3', [
      newPostId,
      mid,
      oldPostId,
    ])
    .catch(() => {});

  try {
    await deleteVkWallPostWithFallback(ctx, groupId, oldPostId, credentials);
  } catch (error) {
    await recordSyncLog(ctx.pool, {
      sourcePlatform: 'max',
      sourceId: mid,
      targetPlatform: 'vk',
      targetId: oldPostId,
      status: 'error',
      errorMessage: `mirror replace cleanup: ${safeError(error)}`,
    }).catch(() => {});
  }

  await recordSyncLog(ctx.pool, {
    sourcePlatform: 'max',
    sourceId: mid,
    targetPlatform: 'vk',
    targetId: newPostId,
    status: 'success',
  });
  return newPostId;
}

async function deleteVkMirrorRow(ctx, row) {
  const groupId = String(row.target_chat_id);
  let credentials = null;
  try {
    credentials = await resolveVkCredentials(ctx.pool, ctx.config, ctx.secrets, groupId);
  } catch {
    // Fall through to the error below.
  }
  try {
    if (!credentials?.token && !credentials?.postToken) {
      throw new Error('VK token is not configured for this community');
    }
    await deleteVkWallPostWithFallback(ctx, groupId, row.target_message_id, credentials);
  } catch (error) {
    await recordSyncLog(ctx.pool, {
      sourcePlatform: 'max',
      sourceId: row.source_message_id,
      targetPlatform: 'vk',
      targetId: row.target_message_id,
      status: 'error',
      errorMessage: `mirror delete vk: ${safeError(error)}`,
    }).catch(() => {});
    return false;
  }
  await ctx.pool.query('DELETE FROM synced_messages WHERE id = $1', [row.id]);
  await ctx.pool
    .query('UPDATE listings SET vk_post_id = NULL WHERE max_message_id = $1 AND vk_post_id = $2', [
      row.source_message_id,
      row.target_message_id,
    ])
    .catch(() => {});
  return true;
}

async function handleMaxMessageSync(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const chatId = String(job.data?.chatId || '');
  const mid = String(job.data?.mid || '');
  if (!chatId || !mid) return { skipped: 'invalid_data' };
  if (!config.botToken) return { skipped: 'not_configured' };

  const existing = await pool.query(
    `SELECT id, source_message_id, source_chat_id, target_chat_id, target_message_id, source_hash
     FROM synced_messages
     WHERE source_platform = 'max' AND source_message_id = $1 AND source_chat_id = $2
       AND target_platform = 'vk'`,
    [mid, chatId]
  );

  const message = await getMaxMessage(mid, config.botToken, config.messagesUrl);
  const content = message
    ? extractMirroredMessage(message, { botUsername: config.botUsername })
    : null;
  if (!content) {
    let removed = 0;
    for (const row of existing.rows) {
      if (await deleteVkMirrorRow(ctx, row)) removed += 1;
    }
    return { removed, reason: message ? 'empty_content' : 'max_missing' };
  }

  const hash = mirrorContentHash(content);
  const rules = await pool.query(
    `SELECT r.* FROM sync_rules r
     LEFT JOIN vk_groups g ON g.vk_group_id = r.vk_group_id
     WHERE r.max_chat_id = $1 AND r.enabled = TRUE
       AND r.direction IN ('max_to_vk', 'both')
       AND COALESCE(g.enabled, TRUE)`,
    [chatId]
  );
  if (!rules.rows.length) return { skipped: 'no_rules' };

  let updated = 0;
  let created = 0;
  let unchanged = 0;
  for (const rule of rules.rows) {
    const groupId = String(rule.vk_group_id);
    const prior = existing.rows.find((row) => String(row.target_chat_id) === groupId);
    try {
      const credentials = await resolveVkCredentials(pool, config, secrets, rule.vk_group_id);
      if (prior) {
        if (prior.source_hash === hash) {
          unchanged += 1;
          continue;
        }
        if (!credentials.token) throw new Error('VK user token is not configured');
        const current = await vk.call(
          'wall.getById',
          { posts: `-${groupId}_${prior.target_message_id}` },
          credentials.token,
          { skipRateLimit: true }
        );
        const item = (current.items || [])[0];
        if (!item || item.is_deleted) {
          unchanged += 1;
          continue;
        }
        if (
          !prior.source_hash &&
          normalizeMirrorText(item.text) === normalizeMirrorText(content.text)
        ) {
          await pool.query('UPDATE synced_messages SET source_hash = $1 WHERE id = $2', [
            hash,
            prior.id,
          ]);
          unchanged += 1;
          continue;
        }
        const reuseAttachments = extractVkPhotoAttachments(item);
        await replaceVkMirrorPost(ctx, {
          row: prior,
          groupId,
          credentials,
          content,
          reuseAttachments: reuseAttachments.length === content.images.length ? reuseAttachments : null,
        });
        updated += 1;
        continue;
      }

      const listing = await pool.query(
        'SELECT 1 FROM listings WHERE max_message_id = $1 LIMIT 1',
        [mid]
      );
      if (listing.rows.length) continue;

      const postId = await createVkMirrorPost(ctx, { groupId, credentials, content, mid });
      await pool.query(
        `INSERT INTO synced_messages
          (source_platform, source_message_id, source_chat_id, target_platform, target_message_id, target_chat_id, source_hash)
         VALUES ('max', $1, $2, 'vk', $3, $4, $5)
         ON CONFLICT (source_platform, source_message_id, source_chat_id, target_platform, target_chat_id) DO NOTHING`,
        [mid, chatId, postId, groupId, hash]
      );
      await recordSyncLog(pool, {
        ruleId: rule.id,
        sourcePlatform: 'max',
        sourceId: mid,
        targetPlatform: 'vk',
        targetId: postId,
        status: 'success',
      });
      created += 1;
    } catch (error) {
      await recordSyncLog(pool, {
        ruleId: rule.id,
        sourcePlatform: 'max',
        sourceId: mid,
        targetPlatform: 'vk',
        targetId: prior?.target_message_id || null,
        status: 'error',
        errorMessage: safeError(error),
      }).catch(() => {});
      throw error;
    }
  }
  return { updated, created, unchanged };
}

async function handleReconcileMirror(ctx) {
  const { pool, config, secrets, vk } = ctx;
  const chatId = await getEffectivePublishChatId(pool, config);
  if (!chatId || !config.botToken) return { skipped: 'not_configured' };
  const dailyUntil = await getVkDailyLimitUntil(pool).catch(() => 0);
  if (dailyUntil > Date.now()) return { skipped: 'vk_daily_limit' };
  const rowsResult = await pool.query(
    `SELECT id, source_message_id, target_chat_id, target_message_id, source_hash
     FROM synced_messages
     WHERE source_platform = 'max' AND source_chat_id = $1 AND target_platform = 'vk'
     ORDER BY synced_at DESC
     LIMIT 200`,
    [chatId]
  );
  const rows = rowsResult.rows;
  if (!rows.length) return { checked: 0, removedVk: 0, removedMax: 0, updatedVk: 0 };

  const byGroup = new Map();
  for (const row of rows) {
    const groupId = String(row.target_chat_id);
    if (!byGroup.has(groupId)) byGroup.set(groupId, []);
    byGroup.get(groupId).push(row);
  }

  let removedVk = 0;
  let removedMax = 0;
  let updatedVk = 0;
  for (const [groupId, groupRows] of byGroup.entries()) {
    let credentials;
    try {
      credentials = await resolveVkCredentials(pool, config, secrets, groupId);
    } catch {
      continue;
    }
    if (!credentials.token) continue;

    let present;
    try {
      const posts = groupRows.map((row) => `-${groupId}_${row.target_message_id}`).join(',');
      const result = await vk.call(
        'wall.getById',
        { posts },
        credentials.token,
        { skipRateLimit: true }
      );
      present = new Map(
        (result.items || [])
          .filter((item) => !item.is_deleted)
          .map((item) => [String(item.id), item])
      );
    } catch {
      continue;
    }

    const maxState = new Map();
    await runWithConcurrency(groupRows, 8, async (row) => {
      try {
        const message = await getMaxMessage(
          row.source_message_id,
          config.botToken,
          config.messagesUrl
        );
        if (!message) {
          maxState.set(row.source_message_id, { exists: false, content: null });
          return;
        }
        const content = extractMirroredMessage(message, { botUsername: config.botUsername });
        maxState.set(row.source_message_id, { exists: true, content });
      } catch {
        // Unknown state: leave the pair untouched until the next reconciliation.
      }
    });

    for (const row of groupRows) {
      const vkItem = present.get(String(row.target_message_id));
      const vkDeleted = !vkItem;
      if (vkDeleted) {
        try {
          await deleteMaxMessage(row.source_message_id, config.botToken, config.messagesUrl);
          await pool.query(
            `DELETE FROM synced_messages
             WHERE source_platform = 'max' AND source_message_id = $1 AND source_chat_id = $2
               AND target_platform = 'vk' AND target_chat_id = $3`,
            [row.source_message_id, chatId, groupId]
          );
          removedMax += 1;
        } catch (error) {
          await recordSyncLog(pool, {
            sourcePlatform: 'max',
            sourceId: row.source_message_id,
            targetPlatform: 'max',
            status: 'error',
            errorMessage: `mirror delete max: ${safeError(error)}`,
          }).catch(() => {});
        }
        continue;
      }

      const state = maxState.get(row.source_message_id);
      if (!state) continue;

      if (!state.exists || !state.content) {
        try {
          await deleteVkWallPostWithFallback(ctx, groupId, row.target_message_id, credentials);
          await pool.query(
            `DELETE FROM synced_messages
             WHERE source_platform = 'max' AND source_message_id = $1 AND source_chat_id = $2
               AND target_platform = 'vk' AND target_chat_id = $3`,
            [row.source_message_id, chatId, groupId]
          );
          await pool.query(
            'UPDATE listings SET vk_post_id = NULL WHERE max_message_id = $1 AND vk_post_id = $2',
            [row.source_message_id, row.target_message_id]
          ).catch(() => {});
          removedVk += 1;
        } catch (error) {
          await recordSyncLog(pool, {
            sourcePlatform: 'max',
            sourceId: row.source_message_id,
            targetPlatform: 'vk',
            targetId: row.target_message_id,
            status: 'error',
            errorMessage: `mirror delete vk: ${safeError(error)}`,
          }).catch(() => {});
        }
        continue;
      }

      const hash = mirrorContentHash(state.content);
      const vkText = normalizeMirrorText(vkItem.text);
      const hashChanged = Boolean(row.source_hash) && row.source_hash !== hash;
      if (vkText !== normalizeMirrorText(state.content.text) || hashChanged) {
        try {
          const existingAttachments = extractVkPhotoAttachments(vkItem);
          await replaceVkMirrorPost(ctx, {
            row,
            groupId,
            credentials,
            content: state.content,
            reuseAttachments:
              existingAttachments.length === state.content.images.length
                ? existingAttachments
                : null,
          });
          updatedVk += 1;
        } catch (error) {
          await recordSyncLog(pool, {
            sourcePlatform: 'max',
            sourceId: row.source_message_id,
            targetPlatform: 'vk',
            targetId: row.target_message_id,
            status: 'error',
            errorMessage: `mirror update vk: ${safeError(error)}`,
          }).catch(() => {});
        }
        continue;
      }

      if (!row.source_hash) {
        await pool
          .query('UPDATE synced_messages SET source_hash = $1 WHERE id = $2', [hash, row.id])
          .catch(() => {});
      }
    }
  }
  return { checked: rows.length, removedVk, removedMax, updatedVk };
}

async function handlePollMaxChannel(ctx) {
  const { pool, config, queue } = ctx;
  const publishChatId = await getEffectivePublishChatId(pool, config);
  if (!publishChatId || !config.botToken || !queue) return { skipped: 'not_configured' };
  const url = new URL(config.messagesUrl);
  url.searchParams.set('chat_id', publishChatId);
  url.searchParams.set('count', '20');
  const response = await fetchWithRetry(
    url,
    {
      headers: { Authorization: config.botToken },
      timeoutMs: 15_000,
    },
    3,
    1000
  );
  if (!response.ok) throw new Error(`MAX messages poll failed: ${response.status}`);
  const data = await response.json().catch(() => ({}));
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  const posts = messages
    .map((message) => extractMirroredMessage(message, { botUsername: config.botUsername }))
    .filter(Boolean);
  if (!posts.length) return { checked: messages.length, enqueued: 0 };

  const mids = posts.map((post) => post.mid);
  const listed = await pool.query(
    'SELECT max_message_id FROM listings WHERE max_message_id = ANY($1::text[])',
    [mids]
  );
  const known = new Set(listed.rows.map((row) => row.max_message_id));
  const syncedResult = await pool.query(
    `SELECT source_message_id AS mid, source_hash FROM synced_messages
     WHERE source_platform = 'max' AND target_platform = 'vk' AND source_message_id = ANY($1::text[])`,
    [mids]
  );
  const vkOriginResult = await pool.query(
    `SELECT target_message_id AS mid FROM synced_messages
     WHERE source_platform = 'vk' AND target_platform = 'max' AND target_message_id = ANY($1::text[])`,
    [mids]
  );
  const synced = new Map(syncedResult.rows.map((row) => [row.mid, row.source_hash]));
  const vkOrigin = new Set(vkOriginResult.rows.map((row) => row.mid));

  let enqueued = 0;
  let updated = 0;
  for (const post of posts) {
    if (vkOrigin.has(post.mid)) continue;
    if (synced.has(post.mid)) {
      const hash = hashMirroredContent(post.text, post.images);
      if (synced.get(post.mid) && synced.get(post.mid) !== hash) {
        await enqueueMaxMessageSync(queue, { chatId: publishChatId, mid: post.mid });
        updated += 1;
      }
      continue;
    }
    if (known.has(post.mid)) continue;
    await enqueueMaxChannelToVk(queue, {
      chatId: publishChatId,
      mid: post.mid,
      text: post.text,
      images: post.images,
    });
    enqueued += 1;
  }
  return { checked: messages.length, enqueued, updated };
}

async function handleMaxChannelToVk(job, ctx) {
  const { pool, config, secrets } = ctx;
  const chatId = String(job.data?.chatId || '');
  const mid = String(job.data?.mid || '');
  const text = formatMirroredChannelText(String(job.data?.text || '')).slice(0, 4000);
  const rawImages = Array.isArray(job.data?.images) ? job.data.images.slice(0, 10) : [];
  if (!chatId || !mid) return { skipped: 'invalid_data' };
  if (!text) return { skipped: 'photo_only' };
  const dailyUntil = await getVkDailyLimitUntil(pool).catch(() => 0);
  if (dailyUntil > Date.now()) {
    const delay = dailyUntil - Date.now();
    if (ctx.queue) {
      await enqueueMaxChannelToVk(
        ctx.queue,
        { chatId, mid, text: String(job.data?.text || ''), images: rawImages },
        { delay, suffix: `retry-${dailyUntil}` }
      ).catch(() => {});
    }
    return { skipped: 'vk_daily_limit', retryAfter: Math.ceil(delay / 1000) };
  }

  const rules = await pool.query(
    `SELECT r.* FROM sync_rules r
     LEFT JOIN vk_groups g ON g.vk_group_id = r.vk_group_id
     WHERE r.max_chat_id = $1 AND r.enabled = TRUE
       AND r.direction IN ('max_to_vk', 'both')
       AND COALESCE(g.enabled, TRUE)`,
    [chatId]
  );
  if (!rules.rows.length) return { skipped: 'no_rules' };

  const content = {
    text,
    images: rawImages.map((item) => ({
      url: String(item?.url || ''),
      photoId: item?.photoId ?? null,
    })),
  };
  const hash = mirrorContentHash(content);

  let posted = 0;
  for (const rule of rules.rows) {
    const groupId = String(rule.vk_group_id);
    const prior = await pool.query(
      `SELECT target_message_id FROM synced_messages
       WHERE source_platform = 'max' AND source_message_id = $1
         AND source_chat_id = $2 AND target_platform = 'vk' AND target_chat_id = $3`,
      [mid, chatId, groupId]
    );
    if (prior.rows.length) continue;
    try {
      const credentials = await resolveVkCredentials(pool, config, secrets, rule.vk_group_id);
      const postId = await createVkMirrorPost(ctx, { groupId, credentials, content, mid });
      await pool.query(
        `INSERT INTO synced_messages
          (source_platform, source_message_id, source_chat_id, target_platform, target_message_id, target_chat_id, source_hash)
         VALUES ('max', $1, $2, 'vk', $3, $4, $5)
         ON CONFLICT (source_platform, source_message_id, source_chat_id, target_platform, target_chat_id) DO NOTHING`,
        [mid, chatId, postId, groupId, hash]
      );
      await recordSyncLog(pool, {
        ruleId: rule.id,
        sourcePlatform: 'max',
        sourceId: mid,
        targetPlatform: 'vk',
        targetId: postId,
        status: 'success',
      });
      posted += 1;
    } catch (error) {
      if (error?.dailyLimit) {
        const until = await rememberVkDailyLimit(pool, error);
        const delay = until - Date.now();
        await recordSyncLog(pool, {
          ruleId: rule.id,
          sourcePlatform: 'max',
          sourceId: mid,
          targetPlatform: 'vk',
          status: 'skipped',
          errorMessage: 'vk_daily_limit',
        }).catch(() => {});
        if (ctx.queue) {
          await enqueueMaxChannelToVk(
            ctx.queue,
            { chatId, mid, text: String(job.data?.text || ''), images: rawImages },
            { delay, suffix: `retry-${until}` }
          ).catch(() => {});
        }
        return { skipped: 'vk_daily_limit', posted, retryAfter: Math.ceil(delay / 1000) };
      }
      await recordSyncLog(pool, {
        ruleId: rule.id,
        sourcePlatform: 'max',
        sourceId: mid,
        targetPlatform: 'vk',
        status: 'error',
        errorMessage: safeError(error),
      });
      throw error;
    }
  }
  return { posted, images: content.images.length };
}

async function cleanupMedia(ctx) {
  const { pool, config, storage } = ctx;
  await storage.ensureDirectories();
  const stale = await pool.query(
    `SELECT m.id, m.file_path FROM media_assets m
     WHERE NOT EXISTS (SELECT 1 FROM listing_media lm WHERE lm.asset_id = m.id)
       AND m.created_at < NOW() - INTERVAL '24 hours'`
  );
  for (const asset of stale.rows) {
    await fs.rm(asset.file_path, { force: true }).catch(() => {});
    await pool.query('DELETE FROM media_assets WHERE id = $1', [asset.id]);
  }

  const referenced = new Set(
    (await pool.query('SELECT file_path FROM media_assets')).rows.map((row) => path.resolve(row.file_path))
  );
  const contentMedia = await pool.query(
    `SELECT media_path FROM content_posts WHERE media_path IS NOT NULL
     UNION SELECT media_path FROM recurring_posts WHERE media_path IS NOT NULL
     UNION SELECT media_path FROM content_video_queue WHERE media_path IS NOT NULL`
  );
  for (const row of contentMedia.rows) {
    if (row.media_path) referenced.add(path.resolve(row.media_path));
  }
  const entries = await fs.readdir(config.mediaDirectory, { withFileTypes: true }).catch(() => []);
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filePath = path.join(config.mediaDirectory, entry.name);
    if (!isPathInside(config.mediaDirectory, filePath)) continue;
    if (referenced.has(path.resolve(filePath))) continue;
    const stat = await fs.stat(filePath).catch(() => null);
    if (stat && stat.mtimeMs < cutoff) await fs.rm(filePath, { force: true }).catch(() => {});
  }
  return { removedAssets: stale.rowCount };
}

async function retention(ctx) {
  const { pool } = ctx;
  const logs = await pool.query("DELETE FROM sync_logs WHERE created_at < NOW() - INTERVAL '90 days'");
  const events = await pool.query(
    "DELETE FROM processed_webhook_events WHERE created_at < NOW() - INTERVAL '30 days'"
  );
  const usage = await pool.query("DELETE FROM usage_daily WHERE day < CURRENT_DATE - 180");
  const oauthStates = await pool.query(
    "DELETE FROM vk_oauth_states WHERE expires_at < NOW() - INTERVAL '1 day'"
  );
  return {
    syncLogs: logs.rowCount,
    webhookEvents: events.rowCount,
    usageRows: usage.rowCount,
    oauthStates: oauthStates.rowCount,
  };
}

export function createJobHandlers(ctx) {
  return {
    [JOB_NAMES.publishListing]: (job) => publishListingJob({ listingId: job.data.listingId, ctx, job }),
    [JOB_NAMES.maxToVk]: (job) => handleMaxToVk(job, ctx),
    [JOB_NAMES.maxChannelToVk]: (job) => handleMaxChannelToVk(job, ctx),
    [JOB_NAMES.maxMessageSync]: (job) => handleMaxMessageSync(job, ctx),
    [JOB_NAMES.pollMaxChannel]: () => handlePollMaxChannel(ctx),
    [JOB_NAMES.reconcileMirror]: () => handleReconcileMirror(ctx),
    [JOB_NAMES.vkToMax]: (job) => handleVkToMax(job, ctx),
    [JOB_NAMES.markSold]: (job) => handleMarkSold(job, ctx),
    [JOB_NAMES.hideListing]: (job) => handleHideListing(job, ctx),
    [JOB_NAMES.deleteListing]: (job) => handleDeleteListing(job, ctx),
    [JOB_NAMES.cleanupMedia]: () => cleanupMedia(ctx),
    [JOB_NAMES.retention]: () => retention(ctx),
    [JOB_NAMES.contentPlan]: (job) =>
      runContentPlan(ctx, { channelId: job.data.channelId, month: job.data.month }),
    [JOB_NAMES.contentGenerate]: (job) =>
      runContentGenerate(ctx, { postId: job.data.postId, republish: job.data.republish }),
    [JOB_NAMES.contentRegenerateImage]: (job) =>
      runContentRegenerateImage(ctx, { postId: job.data.postId }),
    [JOB_NAMES.contentPublish]: (job) =>
      publishPostNow(ctx, job.data.postId, {
        republish: job.data.republish,
        force: job.data.force,
      }),
    [JOB_NAMES.contentTick]: () => contentTick(ctx),
    [JOB_NAMES.recurringTick]: () => recurringTick(ctx),
    [JOB_NAMES.adTick]: () => adTick(ctx),
  };
}