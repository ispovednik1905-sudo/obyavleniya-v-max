import fs from 'node:fs/promises';
import path from 'node:path';
import { uploadImage, publishMaxMessage } from './max.js';
import { backendMessages } from './i18n/ru.js';
import { loadListingMedia, mimeToExtension } from './listing-media.js';
import { VK_IMAGE_BYTES_LIMIT } from './vk.js';
import { refreshVkIdToken } from './vk-oauth.js';

export function matchesHashtag(text, hashtag) {
  const escaped = hashtag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
}

export function safeError(error) {
  return String(error?.message || error || 'Unknown sync error')
    .replace(/(access_token|token|secret|password)=([^&\s]+)/gi, '$1=[redacted]')
    .slice(0, 2000);
}

export async function resolveVkCredentials(pool, config, secrets, groupId) {
  const result = await pool.query('SELECT * FROM vk_groups WHERE vk_group_id = $1', [groupId]);
  const row = result.rows[0];
  let token =
    (row?.token_encrypted && secrets ? secrets.decrypt(row.token_encrypted) : null) ||
    config.vkAccessToken ||
    null;
  const refreshToken =
    row?.refresh_token_encrypted && secrets ? secrets.decrypt(row.refresh_token_encrypted) : null;
  const tokenExpiresAt = row?.token_expires_at ? new Date(row.token_expires_at).getTime() : NaN;
  if (
    row &&
    secrets &&
    refreshToken &&
    Number.isFinite(tokenExpiresAt) &&
    tokenExpiresAt - Date.now() < 5 * 60_000
  ) {
    try {
      const refreshed = await refreshVkIdToken(config, {
        refreshToken,
        deviceId: row.device_id || '',
      });
      token = refreshed.accessToken;
      await pool.query(
        `UPDATE vk_groups
         SET token_encrypted = $2, refresh_token_encrypted = $3, token_expires_at = $4,
             updated_at = NOW()
         WHERE vk_group_id = $1`,
        [
          groupId,
          secrets.encrypt(refreshed.accessToken),
          secrets.encrypt(refreshed.refreshToken || refreshToken),
          refreshed.expiresAt,
        ]
      );
    } catch {
      // Keep the current access token; callers will report the actual VK error.
    }
  }
  const callbackSecret =
    (row?.callback_secret_encrypted && secrets ? secrets.decrypt(row.callback_secret_encrypted) : null) ||
    config.vkCallbackSecret ||
    null;
  const postToken =
    (row?.post_token_encrypted && secrets ? secrets.decrypt(row.post_token_encrypted) : null) ||
    token;
  return {
    row: row || null,
    enabled: row ? row.enabled : true,
    token,
    postToken,
    callbackSecret,
    confirmationCode: row?.confirmation_code || config.vkConfirmationCode || null,
    name: row?.name || '',
  };
}

export function buildVkText(listing) {
  const sellerName = listing.seller_username
    ? `@${listing.seller_username}`
    : listing.seller_first_name || '';
  return [
    listing.title,
    '',
    listing.description,
    '',
    backendMessages.vk.priceLine(listing.price),
    backendMessages.vk.categoryLine(listing.category_label, listing.subcategory_label),
    backendMessages.vk.phoneLine(listing.phone),
    backendMessages.vk.sellerLine(sellerName),
    backendMessages.vk.ageLine(listing.age_rating || '0+'),
  ].join('\n');
}

export async function syncListingToVk(listingId, rule, ctx) {
  const { pool, config, secrets, vk } = ctx;
  const result = await pool.query(
    `SELECT l.*, u.username AS seller_username, u.first_name AS seller_first_name,
            c.label AS category_label, sc.label AS subcategory_label
     FROM listings l
     JOIN users u ON u.user_id = l.user_id
     LEFT JOIN categories c ON c.code = l.category_code
     LEFT JOIN categories sc ON sc.code = l.subcategory_code
     WHERE l.id = $1 AND l.max_message_id IS NOT NULL`,
    [listingId]
  );
  const listing = result.rows[0];
  if (!listing) throw new Error('Listing is not published in MAX or does not exist');

  const priorSync = await pool.query(
    `SELECT target_message_id FROM synced_messages
     WHERE source_platform = 'max' AND source_message_id = $1
       AND source_chat_id = $2 AND target_platform = 'vk' AND target_chat_id = $3`,
    [
      String(listing.max_message_id),
      String(rule.max_chat_id ?? config.publishChatId),
      String(rule.vk_group_id),
    ]
  );
  if (priorSync.rows.length) {
    return {
      sourceId: String(listing.max_message_id),
      targetId: priorSync.rows[0].target_message_id,
      duplicate: true,
    };
  }

  const credentials = await resolveVkCredentials(pool, config, secrets, rule.vk_group_id);
  if (!credentials.token) throw new Error('VK access token is not configured for this community');
  if (
    listing.status !== 'published' ||
    listing.moderation_status === 'rejected' ||
    listing.moderation_status === 'hidden'
  ) {
    return { skipped: 'moderation_blocked' };
  }

  const media = await loadListingMedia(pool, config.mediaDirectory, listing.id);
  const attachments = [];
  for (const item of media) {
    const buffer = await fs.readFile(item.file_path);
    attachments.push(
      await vk.uploadWallPhoto(
        buffer,
        item.mime_type,
        path.basename(item.original_name || 'photo.jpg'),
        rule.vk_group_id,
        credentials.token
      )
    );
  }

  const guard = await pool.query(
    'SELECT status, moderation_status FROM listings WHERE id = $1',
    [listing.id]
  );
  const current = guard.rows[0];
  if (
    !current ||
    current.status !== 'published' ||
    current.moderation_status === 'rejected' ||
    current.moderation_status === 'hidden'
  ) {
    return { skipped: 'moderation_blocked' };
  }

  const post = await vk.call(
    'wall.post',
    {
      owner_id: -Number(rule.vk_group_id),
      from_group: 1,
      message: buildVkText({
        ...listing,
        category_label: listing.category_label || listing.category_code || '',
      }),
      ...(attachments.length ? { attachments: attachments.join(',') } : {}),
    },
    credentials.postToken || credentials.token,
    { rateLimitKey: rule.vk_group_id }
  );
  const postId = String(post?.post_id || '');
  if (!postId) throw new Error('VK wall.post returned no post_id');

  await pool.query('UPDATE listings SET vk_post_id = $1 WHERE id = $2', [postId, listing.id]);
  await pool.query(
    `INSERT INTO synced_messages
      (source_platform, source_message_id, source_chat_id, target_platform, target_message_id, target_chat_id)
     VALUES ('max', $1, $2, 'vk', $3, $4)
     ON CONFLICT (source_platform, source_message_id, source_chat_id, target_platform, target_chat_id) DO NOTHING`,
    [
      String(listing.max_message_id),
      String(rule.max_chat_id ?? config.publishChatId),
      postId,
      String(rule.vk_group_id),
    ]
  );
  return { sourceId: String(listing.max_message_id), targetId: postId };
}

export async function syncVkPostToMax(post, rule, ctx) {
  const { pool, config, vk } = ctx;
  const postId = String(post.id || '');
  if (!postId) throw new Error('VK wall post has no id');

  const priorSync = await pool.query(
    `SELECT target_message_id FROM synced_messages
     WHERE source_platform = 'vk' AND source_message_id = $1
       AND source_chat_id = $2 AND target_platform = 'max' AND target_chat_id = $3`,
    [postId, String(rule.vk_group_id), String(rule.max_chat_id)]
  );
  if (priorSync.rows.length) {
    return { targetId: priorSync.rows[0].target_message_id, duplicate: true };
  }

  const text = String(post.text || '').trim();
  const photoAttachments = (post.attachments || [])
    .filter((attachment) => attachment.type === 'photo' && Array.isArray(attachment.photo?.sizes))
    .slice(0, 10);
  const attachments = [];
  for (const [index, attachment] of photoAttachments.entries()) {
    const sizes = [...attachment.photo.sizes].sort(
      (a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
    );
    const url = sizes[0]?.url;
    if (!url) continue;
    const { buffer, mimeType } = await vk.downloadImage(url);
    if (buffer.length > VK_IMAGE_BYTES_LIMIT) throw new Error('VK image exceeds 10 MB limit');
    const extension = mimeToExtension(mimeType);
    const token = await uploadImage(
      buffer,
      `vk-${postId}-${index}.${extension}`,
      mimeType,
      config.botToken,
      config.uploadUrl
    );
    attachments.push({ type: 'image', payload: { token } });
  }

  const published = await publishMaxMessage(
    {
      chatId: rule.max_chat_id,
      text,
      attachments,
    },
    config.botToken,
    config.messagesUrl
  );
  const maxMessageId = published.mid;
  if (!maxMessageId) throw new Error('MAX messages API returned no message ID');

  await pool.query(
    `INSERT INTO synced_messages
      (source_platform, source_message_id, source_chat_id, target_platform, target_message_id, target_chat_id)
     VALUES ('vk', $1, $2, 'max', $3, $4)
     ON CONFLICT (source_platform, source_message_id, source_chat_id, target_platform, target_chat_id) DO NOTHING`,
    [postId, String(rule.vk_group_id), maxMessageId, String(rule.max_chat_id)]
  );
  return { targetId: maxMessageId };
}

export async function editVkPost(ctx, groupId, postId, message) {
  const credentials = await resolveVkCredentials(ctx.pool, ctx.config, ctx.secrets, groupId);
  if (!credentials.token) throw new Error('VK access token is not configured for this community');
  await ctx.vk.call(
    'wall.edit',
    { owner_id: -Number(groupId), post_id: postId, message },
    credentials.postToken || credentials.token,
    { rateLimitKey: groupId }
  );
}

export async function deleteVkPost(ctx, groupId, postId) {
  const credentials = await resolveVkCredentials(ctx.pool, ctx.config, ctx.secrets, groupId);
  if (!credentials.token) throw new Error('VK access token is not configured for this community');
  const tokens = [credentials.token, credentials.postToken].filter(Boolean);
  let lastError;
  for (const token of tokens) {
    try {
      await ctx.vk.call(
        'wall.delete',
        { owner_id: -Number(groupId), post_id: postId },
        token,
        { rateLimitKey: groupId }
      );
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('VK wall.delete failed');
}

export async function checkVkGroup(ctx, groupId, token) {
  const response = await ctx.vk.call(
    'groups.getById',
    { group_ids: String(groupId), fields: 'name' },
    token,
    { skipRateLimit: true }
  );
  const group = Array.isArray(response) ? response[0] : response?.groups?.[0];
  return { name: group?.name || '' };
}

export async function sendSyncAlert(message, ctx) {
  const { config } = ctx;
  if (!config.maxAlertChatId || !config.botToken) return;
  await publishMaxMessage(
    {
      chatId: config.maxAlertChatId,
      text: backendMessages.alerts.syncError(message.slice(0, 1500)),
    },
    config.botToken,
    config.messagesUrl
  );
}