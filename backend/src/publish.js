import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildListingAttachments,
  buildListingText,
  publishMaxMessage,
  uploadImage,
} from './max.js';
import { isPathInside } from './upload.js';
import { enqueueMaxToVk } from './queue.js';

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

export async function loadListingMedia(pool, mediaDirectory, listingId) {
  const result = await pool.query(
    `SELECT m.id, m.file_path, m.mime_type, m.original_name
     FROM listing_media lm
     JOIN media_assets m ON m.id = lm.asset_id
     WHERE lm.listing_id = $1
     ORDER BY lm.position`,
    [listingId]
  );
  return result.rows.map((row) => {
    if (!isPathInside(mediaDirectory, row.file_path)) {
      throw new Error('Stored media path is outside MEDIA_DIRECTORY');
    }
    return row;
  });
}

export async function publishListingJob({ listingId, ctx, job }) {
  const { pool, config, queue } = ctx;
  if (!config.botToken || !config.publishChatId) {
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

  try {
    const media = await loadListingMedia(pool, config.mediaDirectory, listing.id);
    const imageTokens = [];
    for (const item of media.slice(0, 10)) {
      const buffer = await fs.readFile(item.file_path);
      imageTokens.push(
        await uploadImage(
          buffer,
          path.basename(item.original_name || 'photo.jpg'),
          item.mime_type,
          config.botToken,
          config.uploadUrl
        )
      );
    }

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
      { chatId: config.publishChatId, text, attachments },
      config.botToken,
      config.messagesUrl
    );
    if (!published.mid) throw new Error('MAX messages API returned no message ID');

    await pool.query(
      `UPDATE listings
       SET status = 'published', max_message_id = $2, published_at = NOW(), publish_error = NULL
       WHERE id = $1`,
      [listing.id, published.mid]
    );

    if (config.syncEnabled) {
      const rules = await pool.query(
        `SELECT id FROM sync_rules
         WHERE max_chat_id = $1 AND enabled = TRUE AND direction IN ('max_to_vk', 'both')`,
        [String(config.publishChatId)]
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