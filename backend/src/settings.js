import {
  DEFAULT_PUBLICATION_WINDOW,
  isValidTimeZone,
  isValidWindowTime,
  normalizePublicationWindow,
} from './publication-window.js';

const PUBLISH_CHAT_KEY = 'publish_chat_id';
const VK_DAILY_LIMIT_KEY = 'vk_daily_limit_until';
const PUBLICATION_WINDOW_KEY = 'publication_window';
const MAX_CHAT_ID_PATTERN = /^-?\d{1,30}$/;
const MAX_CHAT_TYPES = new Set(['chat', 'channel', 'dialog']);

export async function getPublicationWindow(pool) {
  try {
    const result = await pool.query('SELECT value FROM app_settings WHERE key = $1', [
      PUBLICATION_WINDOW_KEY,
    ]);
    const raw = result.rows[0]?.value;
    if (!raw) return { ...DEFAULT_PUBLICATION_WINDOW };
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return normalizePublicationWindow(parsed);
  } catch (error) {
    if (error?.code !== '42P01') throw error;
    return { ...DEFAULT_PUBLICATION_WINDOW };
  }
}

export async function setPublicationWindow(pool, input) {
  const source = input && typeof input === 'object' ? input : {};
  if (source.start !== undefined && !isValidWindowTime(source.start)) {
    throw Object.assign(new Error('Invalid publication window start time'), { code: 'window.time_invalid' });
  }
  if (source.end !== undefined && !isValidWindowTime(source.end)) {
    throw Object.assign(new Error('Invalid publication window end time'), { code: 'window.time_invalid' });
  }
  if (source.timezone !== undefined && !isValidTimeZone(source.timezone)) {
    throw Object.assign(new Error('Invalid publication window timezone'), { code: 'window.timezone_invalid' });
  }
  const window = normalizePublicationWindow(source);
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [PUBLICATION_WINDOW_KEY, JSON.stringify(window)]
  );
  return window;
}

export async function getVkDailyLimitUntil(pool) {
  try {
    const result = await pool.query('SELECT value FROM app_settings WHERE key = $1', [
      VK_DAILY_LIMIT_KEY,
    ]);
    const raw = result.rows[0]?.value;
    if (!raw) return 0;
    let parsed = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = raw;
      }
    }
    const value = parsed && typeof parsed === 'object' ? parsed.until : parsed;
    return Number(value) || 0;
  } catch (error) {
    if (error?.code !== '42P01') throw error;
    return 0;
  }
}

export async function setVkDailyLimitUntil(pool, untilMs) {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [VK_DAILY_LIMIT_KEY, JSON.stringify({ until: Number(untilMs) || 0 })]
  );
}

export async function getPublishChatIdOverride(pool) {
  const result = await pool.query('SELECT value FROM app_settings WHERE key = $1', [PUBLISH_CHAT_KEY]);
  const value = result.rows[0]?.value;
  return value ? String(value) : '';
}

export async function getEffectivePublishChatId(pool, config) {
  let override = '';
  try {
    override = await getPublishChatIdOverride(pool);
  } catch (error) {
    if (error?.code !== '42P01') throw error;
  }
  return override || config.publishChatId || '';
}

export async function setPublishChatIdOverride(pool, chatId) {
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [PUBLISH_CHAT_KEY, String(chatId)]
  );
}

export async function clearPublishChatIdOverride(pool) {
  await pool.query('DELETE FROM app_settings WHERE key = $1', [PUBLISH_CHAT_KEY]);
}

export function normalizeMaxChatType(value) {
  const type = String(value || '').trim().toLowerCase();
  return MAX_CHAT_TYPES.has(type) ? type : null;
}

export async function recordMaxChat(pool, chat) {
  const rawId = chat?.id ?? chat?.chatId ?? chat?.chat_id;
  if (rawId === undefined || rawId === null) return;
  const chatId = String(rawId).trim();
  if (!MAX_CHAT_ID_PATTERN.test(chatId)) return;
  const chatType = normalizeMaxChatType(chat?.type ?? chat?.chatType);
  const title =
    typeof chat?.title === 'string' && chat.title.trim() ? chat.title.trim().slice(0, 200) : null;
  const updateType =
    typeof chat?.updateType === 'string' && chat.updateType ? chat.updateType.slice(0, 64) : null;
  await pool.query(
    `INSERT INTO max_chats (chat_id, chat_type, title, last_update_type, first_seen_at, last_seen_at)
     VALUES ($1, COALESCE($2, 'chat'), $3, $4, NOW(), NOW())
     ON CONFLICT (chat_id) DO UPDATE
       SET chat_type = COALESCE($2, max_chats.chat_type),
           title = COALESCE(EXCLUDED.title, max_chats.title),
           last_update_type = COALESCE(EXCLUDED.last_update_type, max_chats.last_update_type),
           last_seen_at = NOW()`,
    [chatId, chatType, title, updateType]
  );
}
