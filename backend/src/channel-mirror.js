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

export function extractMirroredMessage(message) {
  if (!message || typeof message !== 'object') return null;
  const body = message.body && typeof message.body === 'object' ? message.body : {};
  const mid = body.mid ? String(body.mid).trim() : '';
  if (!mid) return null;
  const text = formatMirroredChannelText(typeof body.text === 'string' ? body.text : '');
  if (!text) return null;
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
