import crypto from 'node:crypto';
import { fetchWithRetry, isRetryableFetchError } from './fetch-retry.js';
import { waitForMaxRateLimit } from './rate-limiter.js';
import { backendMessages } from './i18n/ru.js';
import { normalizeMaxChatType } from './settings.js';

export const MAX_TEXT_LIMIT = 4000;
export const MAX_DESCRIPTION_LIMIT = 3000;
export const MAX_TITLE_LIMIT = 200;
export const MAX_IMAGES = 10;
export const MAX_WEBHOOK_UPDATE_TYPES = [
  'bot_added',
  'bot_removed',
  'bot_started',
  'bot_stopped',
  'chat_title_changed',
  'bot_admin_permissions_changed',
  'message_chat_created',
  'message_created',
  'message_edited',
  'message_removed',
];

function parseInitDataChat(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.id === undefined || parsed.id === null) return null;
    const type = typeof parsed.type === 'string' ? parsed.type.trim().toLowerCase() : '';
    return { id: String(parsed.id), ...(type ? { type } : {}) };
  } catch {
    return null;
  }
}

export function verifyInitDataDetailed(initData, botToken, options = {}) {
  const {
    nodeEnv = 'production',
    maxAgeSeconds = 600,
    allowDevAuth = false,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = options;

  if (!initData) {
    if (allowDevAuth && nodeEnv !== 'production') {
      return {
        ok: true,
        reason: 'dev',
        user: { id: 'dev-user', username: 'developer', first_name: 'Developer', photo_url: '' },
        chat: null,
      };
    }
    return { ok: false, reason: 'missing' };
  }
  if (!botToken) return { ok: false, reason: 'invalid' };

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  const userJson = params.get('user');
  const authDateRaw = params.get('auth_date');
  if (!hash || !userJson || !authDateRaw) return { ok: false, reason: 'invalid' };

  let user;
  try {
    user = JSON.parse(userJson);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (!user || user.id === undefined || user.id === null) return { ok: false, reason: 'invalid' };

  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const checkString = entries.map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calculated = crypto.createHmac('sha256', secret).update(checkString).digest('hex');

  let received;
  try {
    received = Buffer.from(hash, 'hex');
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const calculatedBuffer = Buffer.from(calculated, 'hex');
  if (
    received.length !== calculatedBuffer.length ||
    !crypto.timingSafeEqual(received, calculatedBuffer)
  ) {
    return { ok: false, reason: 'invalid' };
  }

  const authDate = Number(authDateRaw);
  if (!Number.isFinite(authDate)) return { ok: false, reason: 'invalid' };
  if (authDate > nowSeconds + 60) return { ok: false, reason: 'future' };
  if (nowSeconds - authDate > maxAgeSeconds) return { ok: false, reason: 'expired' };

  return {
    ok: true,
    user: {
      id: String(user.id),
      username: typeof user.username === 'string' ? user.username : '',
      first_name: typeof user.first_name === 'string' ? user.first_name : '',
      photo_url: typeof user.photo_url === 'string' ? user.photo_url : '',
      language_code: typeof user.language_code === 'string' ? user.language_code : 'ru',
    },
    chat: parseInitDataChat(params.get('chat')),
  };
}

export function verifyInitData(initData, botToken, options = {}) {
  const result = verifyInitDataDetailed(initData, botToken, options);
  return result.ok ? result.user : null;
}

function authHeader(token) {
  if (!token) return {};
  const scheme = process.env.MAX_API_AUTH_SCHEME;
  return { Authorization: scheme ? `${scheme} ${token}` : token };
}

function parseRetryAfter(response) {
  const raw = response?.headers?.get?.('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds);
  const timestamp = Date.parse(raw);
  if (!Number.isNaN(timestamp)) {
    return Math.max(1, Math.ceil((timestamp - Date.now()) / 1000));
  }
  return null;
}

function withRetryAfter(error, response) {
  const retryAfter = parseRetryAfter(response);
  if (retryAfter) error.retryAfter = retryAfter;
  return error;
}

export function escapeMarkdown(value) {
  return String(value ?? '').replace(/[*_~`[\]]/g, '\\$&');
}

export function formatPrice(price) {
  if (price === null || price === undefined) return backendMessages.post.priceFree;
  return backendMessages.post.price(Number(price).toLocaleString('ru-RU'));
}

export function buildListingText(listing) {
  const lines = [`**${escapeMarkdown(listing.title)}**`];
  if (listing.description) lines.push('', escapeMarkdown(listing.description));
  lines.push(
    '',
    formatPrice(listing.price),
    backendMessages.post.category(listing.category_label, listing.subcategory_label),
    backendMessages.post.phone(escapeMarkdown(listing.phone)),
    backendMessages.post.seller(
      listing.seller_username
        ? `@${escapeMarkdown(listing.seller_username)}`
        : escapeMarkdown(listing.seller_first_name || '')
    ),
    backendMessages.post.ageRating(listing.age_rating || '0+')
  );
  return lines.join('\n');
}

export function buildListingAttachments({ imageTokens = [], botUsername, sellerId }) {
  const attachments = imageTokens
    .filter(Boolean)
    .slice(0, MAX_IMAGES)
    .map((token) => ({ type: 'image', payload: { token } }));

  const webApp = botUsername || '';
  const buttons = [];
  if (sellerId) {
    buttons.push({
      type: 'open_app',
      text: backendMessages.buttons.sellerProfile,
      web_app: webApp,
      payload: `user_${String(sellerId).replace(/[^\w-]/g, '')}`,
    });
  }
  buttons.push({
    type: 'open_app',
    text: backendMessages.buttons.createListing,
    web_app: webApp,
  });

  attachments.push({
    type: 'inline_keyboard',
    payload: { buttons: [buttons] },
  });
  return attachments;
}

export function assertMaxText(text) {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LIMIT) {
    const error = new Error(`MAX message exceeds ${MAX_TEXT_LIMIT} characters`);
    error.code = 'max.text_too_long';
    throw error;
  }
}

function isAttachmentNotReady(status, bodyText) {
  return status === 400 && /attachment\.not\.ready/i.test(bodyText || '');
}

function extractSentMessageId(result) {
  const value =
    result?.message?.body?.mid ??
    result?.message?.mid ??
    result?.body?.mid ??
    result?.mid ??
    null;
  return value ? String(value) : null;
}

export async function publishMaxMessage(
  { chatId, text, attachments = [], format = 'markdown' },
  token,
  messagesUrl,
  options = {}
) {
  if (!token || !chatId) throw new Error('MAX_BOT_TOKEN and target chat ID are required');
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit, retryDelays = [500, 1000, 2000, 4000, 8000] } =
    options;
  assertMaxText(text);

  const url = new URL(messagesUrl);
  url.searchParams.set('chat_id', String(chatId));
  const payload = { text, attachments };
  if (format) payload.format = format;
  const body = JSON.stringify(payload);

  await limiter(chatId);
  let lastError;
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { ...authHeader(token), 'Content-Type': 'application/json' },
        body,
      });
    } catch (error) {
      lastError = error;
      if (attempt >= retryDelays.length || !isRetryableFetchError(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
      continue;
    }
    const responseText = await response.text();
    let result;
    try {
      result = responseText ? JSON.parse(responseText) : null;
    } catch {
      result = null;
    }

    if (response.ok && !result?.code && !result?.error) {
      return {
        result,
        message: result?.message ?? null,
        mid: extractSentMessageId(result),
      };
    }
    if (attempt < retryDelays.length && isAttachmentNotReady(response.status, responseText)) {
      await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
      continue;
    }
    lastError = new Error(
      `MAX publish failed: ${response.status} ${responseText.slice(0, 1000)}`
    );
    lastError.status = response.status;
    lastError.maxCode = result?.code || result?.error?.code;
    withRetryAfter(lastError, response);
    throw lastError;
  }
  throw lastError || new Error('MAX publish failed');
}

export async function uploadImage(buffer, filename, mimeType, token, uploadUrl, options = {}) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit } = options;
  if (!token) throw new Error('MAX_BOT_TOKEN is required');
  if (!filename) throw new Error('Filename is required');
  await limiter('uploads');
  const prepared = await fetchWithRetry(
    uploadUrl,
    {
      method: 'POST',
      headers: authHeader(token),
    },
    3,
    1000,
    { fetchImpl }
  );
  if (!prepared.ok) {
    const error = new Error(`MAX upload preparation failed: ${prepared.status}`);
    error.status = prepared.status;
    throw withRetryAfter(error, prepared);
  }
  const data = await prepared.json();
  if (!data.url) throw new Error('MAX upload preparation returned no URL');

  const form = new FormData();
  form.append('data', new Blob([buffer], { type: mimeType }), filename);
  const uploaded = await fetchWithRetry(data.url, { method: 'POST', body: form }, 3, 1000, {
    fetchImpl,
  });
  if (!uploaded.ok) {
    const error = new Error(`MAX image upload failed: ${uploaded.status}`);
    error.status = uploaded.status;
    throw withRetryAfter(error, uploaded);
  }
  const result = await uploaded.json();
  const attachmentToken = extractUploadedToken(result);
  if (!attachmentToken) throw new Error('MAX image upload returned no token');
  return attachmentToken;
}

export async function uploadVideo(buffer, filename, mimeType, token, uploadUrl, options = {}) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit, timeoutMs = 300_000, onProgress } = options;
  if (!token) throw new Error('MAX_BOT_TOKEN is required');
  if (!filename) throw new Error('Filename is required');
  const prepareUrl = new URL(uploadUrl);
  prepareUrl.searchParams.set('type', 'video');
  const prepare = async () => {
    await limiter('uploads');
    const prepared = await fetchWithRetry(
      prepareUrl,
      { method: 'POST', headers: authHeader(token), timeoutMs: 30_000 },
      3,
      1000,
      { fetchImpl }
    );
    if (!prepared.ok) {
      const error = new Error(`MAX video upload preparation failed: ${prepared.status}`);
      error.status = prepared.status;
      throw withRetryAfter(error, prepared);
    }
    const data = await prepared.json();
    if (!data?.url) throw new Error('MAX video upload preparation returned no URL');
    return data;
  };
  const parseToken = async (response) => {
    const text = await response.text().catch(() => '');
    if (!text) return null;
    try {
      return extractUploadedToken(JSON.parse(text));
    } catch {
      return null;
    }
  };
  try {
    const prepared = await prepare();
    let uploadedToken = null;
    {
      const total = buffer.length;
      const chunkSize = 8 * 1024 * 1024;
      let offset = 0;
      await onProgress?.({ uploaded: 0, total, percent: 0 });
      while (offset < total) {
        const end = Math.min(offset + chunkSize, total) - 1;
        const chunk = buffer.subarray(offset, end + 1);
        const response = await fetchWithRetry(
          prepared.url,
          {
            method: 'POST',
            headers: {
              'Content-Range': `bytes ${offset}-${end}/${total}`,
              'Content-Type': 'application/octet-stream',
            },
            body: chunk,
            timeoutMs,
          },
          2,
          1000,
          { fetchImpl }
        );
        if (!response.ok && response.status !== 206 && response.status !== 308) {
          throw new Error(`MAX resumable video upload failed: ${response.status}`);
        }
        if (response.status !== 308) {
          const parsed = await parseToken(response);
          if (parsed) uploadedToken = parsed;
        }
        offset = end + 1;
        await onProgress?.({
          uploaded: offset,
          total,
          percent: Math.min(100, Math.floor((offset / total) * 100)),
        });
      }
    }
    uploadedToken = uploadedToken || prepared.token || null;
    if (!uploadedToken) throw new Error('MAX resumable video upload returned no token');
    return uploadedToken;
  } catch {
    const prepared = await prepare();
    const form = new FormData();
    form.append('data', new Blob([buffer], { type: mimeType || 'video/mp4' }), filename);
    const uploaded = await fetchWithRetry(
      prepared.url,
      { method: 'POST', body: form, timeoutMs },
      3,
      1000,
      { fetchImpl }
    );
    if (!uploaded.ok) {
      const error = new Error(`MAX video upload failed: ${uploaded.status}`);
      error.status = uploaded.status;
      throw error;
    }
    const parsed = await uploaded.json().catch(() => null);
    const attachmentToken = extractUploadedToken(parsed) || prepared.token;
    if (!attachmentToken) throw new Error('MAX video upload returned no token');
    return attachmentToken;
  }
}

export function extractUploadedToken(node, depth = 0) {
  if (depth > 6 || !node || typeof node !== 'object') return null;
  if (typeof node.token === 'string' && node.token.trim()) return node.token.trim();
  if (node.photos && typeof node.photos === 'object') {
    const fromPhotos = extractUploadedToken(node.photos, depth + 1);
    if (fromPhotos) return fromPhotos;
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') {
      const nested = extractUploadedToken(value, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

export async function editMaxMessage(
  { messageId, text, attachments = [], format = 'markdown', chatId },
  token,
  messagesUrl,
  options = {}
) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit } = options;
  if (!token || !messageId) throw new Error('MAX_BOT_TOKEN and message ID are required');
  assertMaxText(text);
  const url = new URL(messagesUrl);
  url.searchParams.set('message_id', String(messageId));
  if (chatId) url.searchParams.set('chat_id', String(chatId));
  await limiter(chatId || messageId);
  const response = await fetchWithRetry(
    url,
    {
      method: 'PUT',
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, attachments, format }),
    },
    3,
    1000,
    { fetchImpl }
  );
  if (!response.ok) {
    const error = new Error(`MAX message edit failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw withRetryAfter(error, response);
  }
  return response.json().catch(() => null);
}

export async function deleteMaxMessage(messageId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch } = options;
  const url = new URL(messagesUrl);
  url.searchParams.set('message_id', String(messageId));
  const response = await fetchWithRetry(
    url,
    {
      method: 'DELETE',
      headers: authHeader(token),
    },
    3,
    1000,
    { fetchImpl }
  );
  if (!response.ok && response.status !== 404) {
    const error = new Error(`MAX message delete failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw withRetryAfter(error, response);
  }
  return true;
}

function maxApiOrigin(messagesUrl) {
  try {
    return new URL(messagesUrl).origin;
  } catch {
    return 'https://platform-api2.max.ru';
  }
}

export async function pinMaxMessage({ chatId, messageId, notify = false }, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit } = options;
  if (!token || !chatId || !messageId) {
    throw new Error('MAX_BOT_TOKEN, chat ID and message ID are required');
  }
  await limiter(chatId);
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/chats/${encodeURIComponent(String(chatId))}/pin`,
    {
      method: 'PUT',
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id: String(messageId), notify: Boolean(notify) }),
    },
    3,
    1000,
    { fetchImpl }
  );
  if (!response.ok) {
    const error = new Error(`MAX pin failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw withRetryAfter(error, response);
  }
  return response.json().catch(() => null);
}

export async function unpinMaxMessage(chatId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch, limiter = waitForMaxRateLimit } = options;
  if (!token || !chatId) throw new Error('MAX_BOT_TOKEN and chat ID are required');
  await limiter(chatId);
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/chats/${encodeURIComponent(String(chatId))}/pin`,
    { method: 'DELETE', headers: authHeader(token) },
    3,
    1000,
    { fetchImpl }
  );
  if (!response.ok && response.status !== 404) {
    const error = new Error(`MAX unpin failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw withRetryAfter(error, response);
  }
  return true;
}

export async function getPinnedMaxMessage(chatId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch } = options;
  if (!token || !chatId) {
    throw new Error('MAX_BOT_TOKEN and chat ID are required');
  }
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/chats/${encodeURIComponent(String(chatId))}/pin`,
    { headers: authHeader(token) },
    3,
    1000,
    { fetchImpl }
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    const error = new Error(`MAX get pinned message failed: ${response.status}`);
    error.status = response.status;
    throw withRetryAfter(error, response);
  }
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== 'object') return null;
  const message = body.message && typeof body.message === 'object' ? body.message : body;
  const mid = message?.body?.mid ?? message?.mid ?? null;
  return mid ? String(mid) : null;
}

export async function getMaxSelfMembership(chatId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch, timeoutMs = 10_000 } = options;
  if (!token || !chatId) {
    throw new Error('MAX_BOT_TOKEN and chat ID are required');
  }
  await waitForMaxRateLimit(chatId);
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/chats/${encodeURIComponent(String(chatId))}/members/me`,
    {
      headers: authHeader(token),
      timeoutMs,
    },
    3,
    1000,
    { fetchImpl }
  );
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== 'object') return null;
  return {
    userId: body.user_id ?? body.userId ?? null,
    isAdmin: body.is_admin === true || body.isAdmin === true,
    isOwner: body.is_owner === true || body.isOwner === true,
    permissions: Array.isArray(body.permissions) ? body.permissions.map(String) : [],
  };
}

export async function getMaxChat(chatId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch, timeoutMs = 5000 } = options;
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/chats/${encodeURIComponent(String(chatId))}`,
    {
      headers: authHeader(token),
      timeoutMs,
    },
    3,
    1000,
    { fetchImpl }
  );
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== 'object') return null;
  return {
    id: String(body.chat_id ?? chatId),
    type: normalizeMaxChatType(body.type),
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : null,
    status: typeof body.status === 'string' ? body.status : null,
  };
}

export async function getMaxMessage(messageId, token, messagesUrl, options = {}) {
  const { fetchImpl = fetch, timeoutMs = 10_000 } = options;
  if (!token || !messageId) throw new Error('MAX_BOT_TOKEN and message ID are required');
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/messages/${encodeURIComponent(String(messageId))}`,
    {
      headers: authHeader(token),
      timeoutMs,
    },
    3,
    1000,
    { fetchImpl }
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    const error = new Error(`MAX message fetch failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const body = await response.json().catch(() => null);
  return body && typeof body === 'object' ? body : null;
}

export async function listMaxSubscriptions(token, messagesUrl, options = {}) {
  const { fetchImpl = fetch } = options;
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/subscriptions`,
    { headers: authHeader(token) },
    3,
    1000,
    { fetchImpl }
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.message || `MAX subscriptions API returned ${response.status}`);
  }
  const list = Array.isArray(body?.subscriptions) ? body.subscriptions : [];
  return list.map((item) => ({
    url: String(item?.url || ''),
    updateTypes: Array.isArray(item?.update_types) ? item.update_types.map(String) : [],
  }));
}

export async function subscribeMaxWebhook(
  token,
  messagesUrl,
  { url, secret, updateTypes = MAX_WEBHOOK_UPDATE_TYPES },
  options = {}
) {
  const { fetchImpl = fetch } = options;
  const response = await fetchWithRetry(
    `${maxApiOrigin(messagesUrl)}/subscriptions`,
    {
      method: 'POST',
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, secret, update_types: updateTypes }),
    },
    3,
    1000,
    { fetchImpl }
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.success === false) {
    throw new Error(body?.message || `MAX subscription API returned ${response.status}`);
  }
  return { ok: true };
}

