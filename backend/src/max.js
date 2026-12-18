import crypto from 'node:crypto';
import { waitForTargetRateLimit } from './rate-limiter.js';

export function verifyInitData(initData, botToken, nodeEnv = 'production') {
  if (!initData) {
    return nodeEnv === 'development'
      ? { id: 'dev-user', username: 'developer', first_name: 'Developer', photo_url: '' }
      : null;
  }
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  const userJson = params.get('user');
  if (!userJson) return null;

  let user;
  try {
    user = JSON.parse(userJson);
  } catch {
    return null;
  }

  if (botToken && hash) {
    const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
    const checkString = entries.map(([key, value]) => `${key}=${value}`).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const calculated = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
    const received = Buffer.from(hash, 'hex');
    const calculatedBuffer = Buffer.from(calculated, 'hex');
    if (received.length !== calculatedBuffer.length || !crypto.timingSafeEqual(received, calculatedBuffer)) return null;
  } else if (nodeEnv === 'production') {
    return null;
  }

  return {
    id: String(user.id),
    username: user.username || '',
    first_name: user.first_name || '',
    photo_url: user.photo_url || '',
  };
}

function authHeader(token) {
  if (!token) return {};
  const scheme = process.env.MAX_API_AUTH_SCHEME;
  return { Authorization: scheme ? `${scheme} ${token}` : token };
}

export async function uploadImage(buffer, filename, mimeType, token, uploadUrl) {
  if (!token) throw new Error('MAX_BOT_TOKEN is required');
  if (!filename) throw new Error('Filename is required');
  const prepared = await fetch(uploadUrl, {
    method: 'POST',
    headers: authHeader(token),
  });
  if (!prepared.ok) {
    const error = new Error(`MAX upload preparation failed: ${prepared.status}`);
    error.status = prepared.status;
    throw error;
  }
  const data = await prepared.json();
  if (!data.url) throw new Error('MAX upload preparation returned no URL');

  const form = new FormData();
  form.append('data', new Blob([buffer], { type: mimeType }), filename);
  const uploaded = await fetch(data.url, { method: 'POST', body: form });
  if (!uploaded.ok) {
    const error = new Error(`MAX image upload failed: ${uploaded.status}`);
    error.status = uploaded.status;
    throw error;
  }
  const result = await uploaded.json();
  if (!result.token) throw new Error('MAX image upload returned no token');
  return result.token;
}

export async function publishMaxMessage({ chatId, text, attachments = [] }, token, messagesUrl) {
  if (!token || !chatId) throw new Error('MAX_BOT_TOKEN and target chat ID are required');
  await waitForTargetRateLimit('max', chatId);
  const response = await fetch(messagesUrl, {
    method: 'POST',
    headers: { ...authHeader(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, attachments }),
  });
  if (!response.ok) {
    const error = new Error(`MAX publish failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw error;
  }
  const result = await response.json();
  if (result?.code || result?.error) {
    const error = new Error(`MAX API error: ${JSON.stringify(result.error || result)}`);
    error.status = Number(result.status || result.code) || undefined;
    throw error;
  }
  return result;
}

export async function publishListing(listing, token, messagesUrl, miniAppUrl, chatId, botUsername) {
  if (!token || !chatId) throw new Error('MAX_BOT_TOKEN and PUBLISH_CHAT_ID are required');
  const price = listing.price == null
    ? 'Бесплатно'
    : `${Number(listing.price).toLocaleString('ru-RU')} ₽`;
  const text = [
    `**${listing.title}**`,
    '',
    listing.description,
    '',
    `💰 Цена: ${price}`,
    `📂 Категория: ${listing.category}${listing.subcategory ? ` / ${listing.subcategory}` : ''}`,
    `📞 Телефон: ${listing.phone}`,
    `👤 Продавец: ${listing.username ? `@${listing.username}` : listing.first_name}`,
  ].join('\n');

  const attachments = [];
  const tokens = Array.isArray(listing.image_tokens) ? listing.image_tokens : [];
  if (tokens[0]) attachments.push({ type: 'image', payload: { token: tokens[0] } });
  attachments.push({
    type: 'inline_keyboard',
    payload: {
      buttons: [[
        { type: 'open_app', text: 'Профиль продавца', web_app: botUsername || miniAppUrl.replace(/\/$/, '') },
        { type: 'open_app', text: 'Разместить объявление', web_app: botUsername || miniAppUrl.replace(/\/$/, '') },
      ]],
    },
  });

  return publishMaxMessage({ chatId, text, attachments }, token, messagesUrl);
}
