import crypto from 'node:crypto';

export function hashMirroredContent(text, images = []) {
  const normalizedText = typeof text === 'string' ? text.trim() : '';
  const urls = Array.isArray(images)
    ? images.map((item) => (typeof item?.url === 'string' ? item.url : '')).join('\n')
    : '';
  return crypto
    .createHash('sha256')
    .update(`${normalizedText}\n---\n${urls}`)
    .digest('hex');
}

export function normalizeMirrorText(value) {
  return String(value ?? '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n/g, '\n')
    .trim();
}

export function formatMirroredChannelText(text) {
  const raw = typeof text === 'string' ? text : '';
  const lines = raw.split('\n');
  if (lines.length && lines[0].trim() === 'Объявление из ВКонтакте') {
    lines.shift();
    return lines.join('\n').trim();
  }
  return raw.trim();
}

export function extractMaxSellerId(message) {
  const attachments = Array.isArray(message?.body?.attachments) ? message.body.attachments : [];
  for (const attachment of attachments) {
    if (attachment?.type !== 'inline_keyboard') continue;
    const rows = Array.isArray(attachment.payload?.buttons) ? attachment.payload.buttons : [];
    for (const row of rows) {
      for (const button of Array.isArray(row) ? row : []) {
        const payload = typeof button?.payload === 'string' ? button.payload.trim() : '';
        const match = /^user_(\d+)$/.exec(payload);
        if (match) return match[1];
      }
    }
  }
  return '';
}

export function maxSellerProfileUrl(botUsername, maxUserId) {
  const id = String(maxUserId || '').replace(/[^0-9]/g, '');
  const bot = String(botUsername || '').replace(/^@/, '').trim();
  if (!id || !bot) return '';
  return `https://max.ru/${bot}?startapp=user_${id}`;
}

const SELLER_LINE_PATTERN = /^(\s*(?:👤\s*)?Продавец:\s*)(.+)$/u;
const EMBEDDED_URL_PATTERN = /^(.*?)\s*\((https?:\/\/[^)]+)\)\s*$/u;
const BROKEN_MAX_PROFILE_PATTERN = /^https?:\/\/(?:web\.)?max\.ru\/u\/\d+\/?$/i;

export function applySellerProfileLink(text, profileUrl) {
  const url = String(profileUrl || '').trim();
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      const seller = SELLER_LINE_PATTERN.exec(line);
      if (!seller) return line;
      let name = seller[2].trim();
      const embedded = EMBEDDED_URL_PATTERN.exec(name);
      if (embedded) {
        name = embedded[1].trim();
        if (!BROKEN_MAX_PROFILE_PATTERN.test(embedded[2])) return line;
      }
      const nextUrl = url || '';
      if (!nextUrl) return `${seller[1]}${name}`;
      return `${seller[1]}${name} (${nextUrl})`;
    })
    .join('\n');
}

export function extractMirroredMessage(message, options = {}) {
  if (!message || typeof message !== 'object') return null;
  const body = message.body && typeof message.body === 'object' ? message.body : {};
  const mid = body.mid ? String(body.mid).trim() : '';
  if (!mid) return null;
  let text = formatMirroredChannelText(typeof body.text === 'string' ? body.text : '');
  if (!text) return null;
  const sellerProfileUrl = maxSellerProfileUrl(options.botUsername, extractMaxSellerId(message));
  if (sellerProfileUrl) text = applySellerProfileLink(text, sellerProfileUrl);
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
  return { mid, text, images };
}
