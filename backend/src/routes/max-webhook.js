import { secureStringEqual } from '../auth.js';
import { getMaxChat } from '../max.js';
import { createSlidingWindowLimiter } from '../rate-limiter.js';
import { normalizeMaxChatType, recordMaxChat } from '../settings.js';

const MAX_CHAT_ID_PATTERN = /^-?\d{1,30}$/;
const DIALOG_ONLY_UPDATES = new Set(['bot_started', 'bot_stopped', 'dialog_removed']);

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

    const chat = extractMaxUpdateChat(request.body || {});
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
    return { ok: true };
  });
}
