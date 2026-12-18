import fs from 'node:fs/promises';
import path from 'node:path';
import { uploadImage, publishMaxMessage } from './max.js';
import { waitForTargetRateLimit } from './rate-limiter.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const VK_IMAGE_HOSTS = ['vk.com', 'vkuserphoto.ru', 'userapi.com'];

export function matchesHashtag(text, hashtag) {
  const escaped = hashtag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
}

export async function callVk(method, params, config, fetchImpl = fetch) {
  if (!config.vkAccessToken) throw new Error('VK_ACCESS_TOKEN is required for VK publishing');
  if (method === 'wall.post') await waitForTargetRateLimit('vk', 'global');
  const body = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    access_token: config.vkAccessToken,
    v: config.vkApiVersion,
  });
  const response = await fetchImpl(`${config.vkApiUrl || 'https://api.vk.com/method'}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!response.ok) {
    const error = new Error(`VK ${method} HTTP error: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const result = await response.json();
  if (result.error) {
    const error = new Error(`VK ${method} error ${result.error.error_code}: ${result.error.error_msg}`);
    error.status = result.error.error_code === 5 || result.error.error_code === 27
      ? 403
      : result.error.error_code === 6 ? 429 : 400;
    throw error;
  }
  return result.response;
}

export async function uploadPhotoToVk(buffer, mimeType, filename, groupId, config, fetchImpl = fetch) {
  const server = await callVk('photos.getWallUploadServer', { group_id: groupId }, config, fetchImpl);
  if (!server?.upload_url) throw new Error('VK returned no wall photo upload URL');

  const form = new FormData();
  form.append('photo', new Blob([buffer], { type: mimeType }), filename);
  const uploadedResponse = await fetchImpl(server.upload_url, { method: 'POST', body: form });
  if (!uploadedResponse.ok) {
    const error = new Error(`VK photo upload failed: ${uploadedResponse.status}`);
    error.status = uploadedResponse.status;
    throw error;
  }
  const uploaded = await uploadedResponse.json();
  if (!uploaded.server || !uploaded.photo || !uploaded.hash) throw new Error('VK photo upload returned incomplete data');

  const saved = await callVk('photos.saveWallPhoto', {
    group_id: groupId,
    server: uploaded.server,
    photo: uploaded.photo,
    hash: uploaded.hash,
  }, config, fetchImpl);
  const photo = saved?.[0];
  if (!photo?.owner_id || !photo?.id) throw new Error('VK did not save uploaded wall photo');
  return `photo${photo.owner_id}_${photo.id}`;
}

function isAllowedVkImageUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  return url.protocol === 'https:'
    && VK_IMAGE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
}

async function downloadVkImage(rawUrl, fetchImpl = fetch) {
  if (!isAllowedVkImageUrl(rawUrl)) throw new Error('VK image URL host is not allowed');
  const response = await fetchImpl(rawUrl, { redirect: 'error' });
  if (!response.ok) {
    const error = new Error(`VK image download failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const mimeType = response.headers.get('content-type')?.split(';')[0] || '';
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) {
    throw new Error('VK attachment is not a supported image');
  }
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_IMAGE_BYTES) throw new Error('VK image exceeds 10 MB limit');
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('VK image exceeds 10 MB limit');
  return { buffer, mimeType };
}

export async function syncListingToVk(listingId, rule, pool, config) {
  const result = await pool.query(
    `SELECT l.*, COALESCE(
       json_agg(json_build_object('file_path', m.file_path, 'mime_type', m.mime_type, 'original_name', m.original_name)
         ORDER BY lm.position) FILTER (WHERE m.id IS NOT NULL), '[]'
     ) AS media
     FROM listings l
     LEFT JOIN listing_media lm ON lm.listing_id = l.id
     LEFT JOIN media_assets m ON m.id = lm.asset_id
     WHERE l.id = $1 AND l.max_message_id IS NOT NULL
     GROUP BY l.id`,
    [listingId]
  );
  const listing = result.rows[0];
  if (!listing) throw new Error('Listing is not published in MAX or does not exist');
  const priorSync = await pool.query(
    `SELECT target_message_id FROM synced_messages
     WHERE source_platform = 'max' AND source_message_id = $1
       AND source_chat_id = $2 AND target_platform = 'vk' AND target_chat_id = $3`,
    [String(listing.max_message_id), String(config.publishChatId), String(rule.vk_group_id)]
  );
  if (priorSync.rows.length) {
    return { sourceId: String(listing.max_message_id), targetId: priorSync.rows[0].target_message_id, duplicate: true };
  }

  const attachments = [];
  const mediaRoot = path.resolve(config.mediaDirectory || './data/media');
  for (const media of listing.media.slice(0, 10)) {
    const mediaPath = path.resolve(media.file_path);
    if (!mediaPath.startsWith(`${mediaRoot}${path.sep}`)) throw new Error('Stored media path is outside MEDIA_DIRECTORY');
    const buffer = await fs.readFile(mediaPath);
    attachments.push(await uploadPhotoToVk(
      buffer,
      media.mime_type,
      path.basename(media.original_name),
      rule.vk_group_id,
      config
    ));
  }
  const price = listing.price == null ? 'Бесплатно' : `${Number(listing.price).toLocaleString('ru-RU')} ₽`;
  const text = [
    listing.title,
    '',
    listing.description,
    '',
    `💰 Цена: ${price}`,
    `📂 Категория: ${listing.category}${listing.subcategory ? ` / ${listing.subcategory}` : ''}`,
    `📞 Телефон: ${listing.phone}`,
    `👤 Продавец: ${listing.username ? `@${listing.username}` : listing.first_name}`,
  ].join('\n');

  const post = await callVk('wall.post', {
    owner_id: -Number(rule.vk_group_id),
    from_group: 1,
    message: text,
    ...(attachments.length ? { attachments: attachments.join(',') } : {}),
  }, config);
  const postId = String(post?.post_id || '');
  if (!postId) throw new Error('VK wall.post returned no post_id');
  await pool.query('UPDATE listings SET vk_post_id = $1 WHERE id = $2', [postId, listing.id]);
  await pool.query(
    `INSERT INTO synced_messages
      (source_platform, source_message_id, source_chat_id, target_platform, target_message_id, target_chat_id)
     VALUES ('max', $1, $2, 'vk', $3, $4)
     ON CONFLICT (source_platform, source_message_id, source_chat_id, target_platform, target_chat_id) DO NOTHING`,
    [String(listing.max_message_id), String(config.publishChatId), postId, String(rule.vk_group_id)]
  );
  return { sourceId: String(listing.max_message_id), targetId: postId };
}

export async function syncVkPostToMax(post, rule, pool, config) {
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
    const sizes = [...attachment.photo.sizes].sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    const url = sizes[0]?.url;
    if (!url) continue;
    const { buffer, mimeType } = await downloadVkImage(url);
    const extension = mimeType === 'image/png' ? 'png'
      : mimeType === 'image/webp' ? 'webp'
        : mimeType === 'image/gif' ? 'gif' : 'jpg';
    const token = await uploadImage(buffer, `vk-${postId}-${index}.${extension}`, mimeType, config.botToken, config.uploadUrl);
    attachments.push({ type: 'image', payload: { token } });
  }

  const result = await publishMaxMessage({
    chatId: rule.max_chat_id,
    text,
    attachments,
  }, config.botToken, config.messagesUrl);
  const maxMessageId = String(
    result?.message?.body?.mid
      || result?.message?.mid
      || result?.mid
      || ''
  );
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

export async function sendSyncAlert(message, config) {
  if (!config.maxAlertChatId || !config.botToken) return;
  await publishMaxMessage({
    chatId: config.maxAlertChatId,
    text: `Ошибка синхронизации MAX ↔ VK: ${message.slice(0, 1500)}`,
  }, config.botToken, config.messagesUrl);
}
