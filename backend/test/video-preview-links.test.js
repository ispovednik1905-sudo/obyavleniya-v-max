import test from 'node:test';
import assert from 'node:assert/strict';
import { createVideoPreviewToken, verifyVideoPreviewToken } from '../src/media-links.js';

const secret = 'test-secret-with-enough-length-1234567890';

test('video preview token verifies for the same video before expiry', () => {
  const now = Date.parse('2026-12-30T00:00:00Z');
  const { token, expiresAt } = createVideoPreviewToken(8, { secret, ttlSeconds: 3600, now });
  assert.equal(expiresAt, '2026-12-30T01:00:00.000Z');
  assert.equal(verifyVideoPreviewToken(token, 8, { secret, now: now + 1000 }), true);
});

test('video preview token rejects another video, tampering and expiry', () => {
  const now = Date.parse('2026-12-30T00:00:00Z');
  const { token } = createVideoPreviewToken(8, { secret, ttlSeconds: 60, now });
  assert.equal(verifyVideoPreviewToken(token, 9, { secret, now }), false);
  assert.equal(verifyVideoPreviewToken(`${token}x`, 8, { secret, now }), false);
  assert.equal(verifyVideoPreviewToken(token, 8, { secret: 'other-secret', now }), false);
  assert.equal(verifyVideoPreviewToken(token, 8, { secret, now: now + 61_000 }), false);
  assert.equal(verifyVideoPreviewToken('', 8, { secret, now }), false);
});
