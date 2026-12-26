import {
  buildListingAttachments,
  buildListingText,
  publishMaxMessage,
} from './max.js';
import { uploadListingImages } from './listing-media.js';
import { enqueueMaxToVk, enqueueListingPublishAt } from './queue.js';
import {
  getEffectivePublishChatId,
  getPublicationWindow,
} from './settings.js';
import { getScheduledPublicationTime } from './publication-window.js';

export async function loadListingForPublish(pool, listingId) {
  const result = await pool.query(
    `SELECT l.*, u.username AS seller_username, u.first_name AS seller_first_name,
            c.label AS category_label, sc.label AS subcategory_label
     FROM listings l
     JOIN users u ON u.user_id = l.user_id
     LEFT JOIN categories c ON c.code = l.category_code
     LEFT JOIN categories sc ON sc.code = l.subcategory_code
     WHERE l.id = $1`,
    [listingId]
  );
  return result.rows[0] || null;
}

export async function publishListingJob({ listingId, ctx, job }) {
  const { pool, config, queue } = ctx;
  const publishChatId = await getEffectivePublishChatId(pool, config);
  if (!config.botToken || !publishChatId) {
    throw new Error('MAX_BOT_TOKEN and PUBLISH_CHAT_ID are required for publication');
  }

  const listing = await loadListingForPublish(pool, listingId);
  if (!listing) return { skipped: 'missing' };
  if (listing.status === 'published' || listing.max_message_id) {
    return { skipped: 'already_published' };
  }
  if (listing.status !== 'pending') return { skipped: `status_${listing.status}` };
  if (listing.moderation_status === 'rejected' || listing.moderation_status === 'hidden') {
    return { skipped: 'moderation_blocked' };
  }

  const now = new Date();
  const window = await getPublicationWindow(pool);
  const scheduledAt = getScheduledPublicationTime(now, window);
  if (scheduledAt.getTime() > now.getTime() + 1000) {
    const iso = scheduledAt.toISOString();
    await pool.query('UPDATE listings SET scheduled_publish_at = $2 WHERE id = $1', [listing.id, iso]);
    if (queue) await enqueueListingPublishAt(queue, listing.id, scheduledAt);
    return { deferred: true, scheduled_at: iso };
  }

  try {
    const imageTokens = await uploadListingImages(pool, config, listing.id);

    const text = buildListingText({
      ...listing,
      category_label: listing.category_label || listing.category_code || '',
    });
    const attachments = buildListingAttachments({
      imageTokens,
      botUsername: config.botUsername,
      sellerId: listing.user_id,
    });
    const published = await publishMaxMessage(
      { chatId: publishChatId, text, attachments },
      config.botToken,
      config.messagesUrl
    );
    if (!published.mid) throw new Error('MAX messages API returned no message ID');

    await pool.query(
      `UPDATE listings
       SET status = 'published', max_message_id = $2, published_at = NOW(), publish_error = NULL,
           scheduled_publish_at = NULL
       WHERE id = $1`,
      [listing.id, published.mid]
    );

    if (config.syncEnabled) {
      const rules = await pool.query(
        `SELECT id FROM sync_rules
         WHERE max_chat_id = $1 AND enabled = TRUE AND direction IN ('max_to_vk', 'both')`,
        [String(publishChatId)]
      );
      for (const rule of rules.rows) {
        await enqueueMaxToVk(queue, { listingId: listing.id, ruleId: rule.id });
      }
    }

    return { mid: published.mid };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 2000);
    await pool.query(
      `UPDATE listings
       SET publish_attempts = publish_attempts + 1, publish_error = $2
       WHERE id = $1 AND status = 'pending'`,
      [listing.id, message]
    );
    const attempts = Number(job?.opts?.attempts || 1);
    const attemptsMade = Number(job?.attemptsMade || 0) + 1;
    if (attemptsMade >= attempts) {
      await pool.query(
        `UPDATE listings SET status = 'failed', publish_error = $2
         WHERE id = $1 AND status = 'pending' AND max_message_id IS NULL`,
        [listing.id, message]
      );
    }
    throw error;
  }
}