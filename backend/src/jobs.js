import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { publishListingJob } from './publish.js';
import {
  deleteVkPost,
  editVkPost,
  resolveVkCredentials,
  safeError,
  sendSyncAlert,
  syncListingToVk,
  syncVkPostToMax,
  buildVkText,
} from './sync-platforms.js';
import {
  buildListingAttachments,
  buildListingText,
  deleteMaxMessage,
  editMaxMessage,
} from './max.js';
import { uploadListingImages } from './listing-media.js';
import { backendMessages } from './i18n/ru.js';
import { isPathInside } from './upload.js';
import { JOB_NAMES, enqueueMaxChannelToVk } from './queue.js';
import { extractMirroredMessage, formatMirroredChannelText } from './channel-mirror.js';
import { getEffectivePublishChatId } from './settings.js';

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

async function handleMaxToVk(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const ruleResult = await pool.query('SELECT * FROM sync_rules WHERE id = $1 AND enabled = TRUE', [
    job.data.ruleId,
  ]);
  const rule = ruleResult.rows[0];
  if (!rule) return { skipped: 'rule_missing' };
  if (!['max_to_vk', 'both'].includes(rule.direction)) return { skipped: 'direction_disabled' };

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
  const { pool, config, secrets, vk } = ctx;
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
    const vkText = backendMessages.post.soldText(buildVkText(listingView));
    const posts = await loadVkPostsForListing(pool, listing.max_message_id, publishChatId);
    for (const post of posts) {
      try {
        await editVkPost({ pool, config, secrets, vk }, post.vk_group_id, post.post_id, vkText);
      } catch (error) {
        await recordSyncLog(pool, {
          ruleId: post.rule_id,
          sourcePlatform: 'max',
          sourceId: String(listing.max_message_id),
          targetPlatform: 'vk',
          targetId: post.post_id,
          status: 'error',
          errorMessage: safeError(error),
        });
      }
    }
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
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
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

async function maxMessageExists(config, mid) {
  const url = `${new URL(config.messagesUrl).origin}/messages/${encodeURIComponent(mid)}`;
  const response = await fetch(url, {
    headers: { Authorization: config.botToken },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`MAX message check failed: ${response.status}`);
  return true;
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

async function handleReconcileMirror(ctx) {
  const { pool, config, secrets, vk } = ctx;
  const chatId = await getEffectivePublishChatId(pool, config);
  if (!chatId || !config.botToken) return { skipped: 'not_configured' };
  const rowsResult = await pool.query(
    `SELECT source_message_id, target_chat_id, target_message_id
     FROM synced_messages
     WHERE source_platform = 'max' AND source_chat_id = $1 AND target_platform = 'vk'
     ORDER BY synced_at DESC
     LIMIT 200`,
    [chatId]
  );
  const rows = rowsResult.rows;
  if (!rows.length) return { checked: 0, removedVk: 0, removedMax: 0 };

  const byGroup = new Map();
  for (const row of rows) {
    const groupId = String(row.target_chat_id);
    if (!byGroup.has(groupId)) byGroup.set(groupId, []);
    byGroup.get(groupId).push(row);
  }

  let removedVk = 0;
  let removedMax = 0;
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
      present = new Set(
        (result.items || [])
          .filter((item) => !item.is_deleted)
          .map((item) => String(item.id))
      );
    } catch {
      continue;
    }

    const maxExistence = new Map();
    const vkExistingRows = groupRows.filter((row) => present.has(String(row.target_message_id)));
    await runWithConcurrency(vkExistingRows, 8, async (row) => {
      try {
        maxExistence.set(
          row.source_message_id,
          await maxMessageExists(config, row.source_message_id)
        );
      } catch {
        // Unknown state: leave the pair untouched until the next reconciliation.
      }
    });

    for (const row of groupRows) {
      const vkDeleted = !present.has(String(row.target_message_id));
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

      if (maxExistence.get(row.source_message_id) !== false) continue;
      try {
        await deleteVkWallPostWithFallback(ctx, groupId, row.target_message_id, credentials);
        await pool.query(
          `DELETE FROM synced_messages
           WHERE source_platform = 'max' AND source_message_id = $1 AND source_chat_id = $2
             AND target_platform = 'vk' AND target_chat_id = $3`,
          [row.source_message_id, chatId, groupId]
        );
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
    }
  }
  return { checked: rows.length, removedVk, removedMax };
}

async function handlePollMaxChannel(ctx) {
  const { pool, config, queue } = ctx;
  const publishChatId = await getEffectivePublishChatId(pool, config);
  if (!publishChatId || !config.botToken || !queue) return { skipped: 'not_configured' };
  const url = new URL(config.messagesUrl);
  url.searchParams.set('chat_id', publishChatId);
  url.searchParams.set('count', '20');
  const response = await fetch(url, {
    headers: { Authorization: config.botToken },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`MAX messages poll failed: ${response.status}`);
  const data = await response.json().catch(() => ({}));
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  const posts = messages.map(extractMirroredMessage).filter(Boolean);
  if (!posts.length) return { checked: messages.length, enqueued: 0 };

  const mids = posts.map((post) => post.mid);
  const listed = await pool.query(
    'SELECT max_message_id FROM listings WHERE max_message_id = ANY($1::text[])',
    [mids]
  );
  const known = new Set(listed.rows.map((row) => row.max_message_id));
  const syncedResult = await pool.query(
    `SELECT source_message_id AS mid FROM synced_messages
     WHERE source_platform = 'max' AND source_message_id = ANY($1::text[])
     UNION
     SELECT target_message_id AS mid FROM synced_messages
     WHERE target_platform = 'max' AND target_message_id = ANY($1::text[])`,
    [mids]
  );
  const synced = new Set(syncedResult.rows.map((row) => row.mid));

  let enqueued = 0;
  for (const post of posts) {
    if (known.has(post.mid) || synced.has(post.mid)) continue;
    await enqueueMaxChannelToVk(queue, {
      chatId: publishChatId,
      mid: post.mid,
      text: post.text,
      images: post.images,
    });
    enqueued += 1;
  }
  return { checked: messages.length, enqueued };
}

async function handleMaxChannelToVk(job, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const chatId = String(job.data?.chatId || '');
  const mid = String(job.data?.mid || '');
  const text = formatMirroredChannelText(String(job.data?.text || '')).slice(0, 4000);
  const rawImages = Array.isArray(job.data?.images) ? job.data.images.slice(0, 10) : [];
  if (!chatId || !mid) return { skipped: 'invalid_data' };
  if (!text) return { skipped: 'photo_only' };

  const rules = await pool.query(
    `SELECT r.* FROM sync_rules r
     LEFT JOIN vk_groups g ON g.vk_group_id = r.vk_group_id
     WHERE r.max_chat_id = $1 AND r.enabled = TRUE
       AND r.direction IN ('max_to_vk', 'both')
       AND COALESCE(g.enabled, TRUE)`,
    [chatId]
  );
  if (!rules.rows.length) return { skipped: 'no_rules' };

  const images = [];
  for (const item of rawImages) {
    try {
      images.push(await fetchMaxImage(item?.url));
    } catch (error) {
      await recordSyncLog(pool, {
        sourcePlatform: 'max',
        sourceId: mid,
        targetPlatform: 'vk',
        status: 'error',
        errorMessage: `channel image: ${safeError(error)}`,
      }).catch(() => {});
    }
  }

  let posted = 0;
  for (const rule of rules.rows) {
    const prior = await pool.query(
      `SELECT target_message_id FROM synced_messages
       WHERE source_platform = 'max' AND source_message_id = $1
         AND source_chat_id = $2 AND target_platform = 'vk' AND target_chat_id = $3`,
      [mid, chatId, String(rule.vk_group_id)]
    );
    if (prior.rows.length) continue;
    try {
      const credentials = await resolveVkCredentials(pool, config, secrets, rule.vk_group_id);
      if (!credentials.token) throw new Error('VK user token is not configured');
      if (!credentials.postToken) throw new Error('VK posting token is not configured');
      const attachments = [];
      for (const image of images) {
        attachments.push(
          await vk.uploadWallPhoto(
            image.buffer,
            image.mimeType,
            image.filename,
            rule.vk_group_id,
            credentials.token
          )
        );
      }
      const post = await vk.call(
        'wall.post',
        {
          owner_id: -Number(rule.vk_group_id),
          from_group: 1,
          message: text || ' ',
          ...(attachments.length ? { attachments: attachments.join(',') } : {}),
        },
        credentials.postToken,
        { rateLimitKey: rule.vk_group_id }
      );
      const postId = String(post?.post_id || '');
      if (!postId) throw new Error('VK wall.post returned no post_id');
      await pool.query(
        `INSERT INTO synced_messages
          (source_platform, source_message_id, source_chat_id, target_platform, target_message_id, target_chat_id)
         VALUES ('max', $1, $2, 'vk', $3, $4)
         ON CONFLICT (source_platform, source_message_id, source_chat_id, target_platform, target_chat_id) DO NOTHING`,
        [mid, chatId, postId, String(rule.vk_group_id)]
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
  return { posted, images: images.length };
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
    [JOB_NAMES.pollMaxChannel]: () => handlePollMaxChannel(ctx),
    [JOB_NAMES.reconcileMirror]: () => handleReconcileMirror(ctx),
    [JOB_NAMES.vkToMax]: (job) => handleVkToMax(job, ctx),
    [JOB_NAMES.markSold]: (job) => handleMarkSold(job, ctx),
    [JOB_NAMES.hideListing]: (job) => handleHideListing(job, ctx),
    [JOB_NAMES.deleteListing]: (job) => handleDeleteListing(job, ctx),
    [JOB_NAMES.cleanupMedia]: () => cleanupMedia(ctx),
    [JOB_NAMES.retention]: () => retention(ctx),
  };
}