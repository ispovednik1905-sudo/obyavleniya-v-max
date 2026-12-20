import fs from 'node:fs/promises';
import path from 'node:path';
import { publishListingJob } from './publish.js';
import {
  deleteVkPost,
  editVkPost,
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
import { JOB_NAMES } from './queue.js';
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
    [JOB_NAMES.vkToMax]: (job) => handleVkToMax(job, ctx),
    [JOB_NAMES.markSold]: (job) => handleMarkSold(job, ctx),
    [JOB_NAMES.hideListing]: (job) => handleHideListing(job, ctx),
    [JOB_NAMES.deleteListing]: (job) => handleDeleteListing(job, ctx),
    [JOB_NAMES.cleanupMedia]: () => cleanupMedia(ctx),
    [JOB_NAMES.retention]: () => retention(ctx),
  };
}