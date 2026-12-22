import { secureStringEqual } from '../auth.js';
import { getMaxChat } from '../max.js';
import { createSlidingWindowLimiter } from '../rate-limiter.js';
import { enqueueMaxChannelToVk } from '../queue.js';
import { getEffectivePublishChatId, normalizeMaxChatType, recordMaxChat } from '../settings.js';

const MAX_CHAT_ID_PATTERN = /^-?\d{1,30}$/;
const DIALOG_ONLY_UPDATES = new Set(['bot_started', 'bot_stopped', 'dialog_removed']);

export function extractMaxChannelPost(update) {
  if (!update || update.update_type !== 'message_created') return null;
  const message = update.message && typeof update.message === 'object' ? update.message : {};
  const body = message.body && typeof message.body === 'object' ? message.body : {};
  const mid = body.mid ? String(body.mid).trim() : '';
  if (!mid) return null;
  const rawChatId = message.recipient?.chat_id ?? update.chat_id;
  if (rawChatId === undefined || rawChatId === null) return null;
  const chatId = String(rawChatId).trim();
  if (!MAX_CHAT_ID_PATTERN.test(chatId)) return null;
  const text = typeof body.text === 'string' ? body.text : '';
  if (text.trim().startsWith('Объявление из ВКонтакте')) return null;
  const images = Array.isArray(body.attachments)
    ? body.attachments
        .filter(
          (attachment) =>
            attachment &&
            attachment.type === 'image' &&
            typeof attachment.payload?.url === 'string' &&
            attachment.payload.url.startsWith('https://')
        )
        .slice(0, 10)
        .map((attachment) => ({
          url: attachment.payload.url,
          photoId: attachment.payload.photo_id ?? null,
        }))
    : [];
  if (!text.trim() && !images.length) return null;
  return { chatId, mid, text, images };
}

export function extractMaxUpdateChat(update) {
  if (!update || typeof update !== 'object') return null;
  const updateType = typeof update.update_type === 'string' ? update.update_type : '';
  const rawId =
    update.chat_id ?? update.chat?.chat_id ?? update.message?.recipient?.chat_id ?? null;
  const chatId =
    rawId ??
    (DIALOG_ONLY_UPDATES.has(updateType) ? update.user?.user_id ?? null : null);
  if (chatId === null || chatId === undefined) return null;
  const id = String(chatId).trim();
  if (!MAX_CHAT_ID_PATTERN.test(id)) return null;

  let type = normalizeMaxChatType(update.chat?.type);
  if (!type && typeof update.is_channel === 'boolean') {
    type = update.is_channel ? 'channel' : 'chat';
  }
  if (!type) type = normalizeMaxChatType(update.message?.recipient?.chat_type);
  if (!type) type = DIALOG_ONLY_UPDATES.has(updateType) ? 'dialog' : 'chat';

  const title =
    (typeof update.chat?.title === 'string' && update.chat.title.trim()) ||
    (typeof update.title === 'string' && update.title.trim()) ||
    null;

  return {
    id,
    type,
    title: title ? title.slice(0, 200) : null,
    updateType: updateType ? updateType.slice(0, 64) : null,
  };
}

export function registerMaxWebhookRoutes(app, ctx) {
  const { pool, config } = ctx;
  const webhookRate = createSlidingWindowLimiter({ limit: 300, windowMs: 60_000 });

  app.post('/api/max/webhook', async (request, reply) => {
    if (!webhookRate.allow(request.ip)) {
      return reply.code(429).send({ code: 'quota.exceeded', message: 'Too many requests' });
    }
    if (!config.maxWebhookSecret) {
      return reply
        .code(503)
        .send({ code: 'max_webhook.not_configured', message: 'MAX webhook secret is not configured' });
    }
    const header = request.headers['x-max-bot-api-secret'];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!provided || !secureStringEqual(String(provided), config.maxWebhookSecret)) {
      return reply.code(403).send({ code: 'webhook.forbidden', message: 'Forbidden' });
    }

    const update = request.body || {};
    const chat = extractMaxUpdateChat(update);
    if (chat) {
      await recordMaxChat(pool, chat);
      if (!chat.title && chat.type !== 'dialog' && config.botToken) {
        const info = await getMaxChat(chat.id, config.botToken, config.messagesUrl).catch(() => null);
        if (info?.title) {
          await recordMaxChat(pool, {
            id: chat.id,
            type: info.type || chat.type,
            title: info.title,
            updateType: chat.updateType,
          }).catch(() => {});
        }
      }
    }

    const channelPost = extractMaxChannelPost(update);
    if (channelPost && ctx.queue) {
      const publishChatId = await getEffectivePublishChatId(pool, config);
      if (publishChatId && channelPost.chatId === String(publishChatId)) {
        const knownListing = await pool.query(
          'SELECT 1 FROM listings WHERE max_message_id = $1 LIMIT 1',
          [channelPost.mid]
        );
        const vkOrigin = await pool.query(
          `SELECT 1 FROM synced_messages
           WHERE source_platform = 'vk' AND target_platform = 'max' AND target_message_id = $1
           LIMIT 1`,
          [channelPost.mid]
        );
        if (!knownListing.rows.length && !vkOrigin.rows.length) {
          await enqueueMaxChannelToVk(ctx.queue, channelPost);
        }
      }
    }
    return { ok: true };
  });
}
