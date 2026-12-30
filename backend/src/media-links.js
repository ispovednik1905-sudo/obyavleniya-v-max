import crypto from 'node:crypto';

export const VIDEO_PREVIEW_TTL_SECONDS = 3600;

function signPayload(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createVideoPreviewToken(videoId, { secret, ttlSeconds = VIDEO_PREVIEW_TTL_SECONDS, now = Date.now() } = {}) {
  const id = Number(videoId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('invalid video id');
  if (!secret) throw new Error('secret is required');
  const expires = Math.floor(now / 1000) + Math.max(1, Math.floor(ttlSeconds));
  const payload = `${id}.${expires}`;
  return {
    token: `${payload}.${signPayload(payload, secret)}`,
    expiresAt: new Date(expires * 1000).toISOString(),
  };
}

export function verifyVideoPreviewToken(token, videoId, { secret, now = Date.now() } = {}) {
  if (!token || !secret) return false;
  const parts = String(token).split('.');
  if (parts.length !== 3) return false;
  const [rawId, rawExpires, signature] = parts;
  if (Number(rawId) !== Number(videoId)) return false;
  const expires = Number(rawExpires);
  if (!Number.isFinite(expires) || expires * 1000 < now) return false;
  const expected = signPayload(`${rawId}.${rawExpires}`, secret);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}
