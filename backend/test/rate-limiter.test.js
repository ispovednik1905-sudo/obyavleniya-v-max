import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMaxApiLimiter,
  createSlidingWindowLimiter,
  createTargetRateLimiter,
} from '../src/rate-limiter.js';

test('sliding window limiter rejects requests above the limit', () => {
  let now = 0;
  const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 1000, now: () => now });
  assert.equal(limiter.allow('ip'), true);
  assert.equal(limiter.allow('ip'), true);
  assert.equal(limiter.allow('ip'), false);
  now = 1001;
  assert.equal(limiter.allow('ip'), true);
});

test('MAX limiter enforces 500 ms per chat and a global rate', async () => {
  let time = 0;
  const waits = [];
  const limiter = createMaxApiLimiter({
    perSecond: 2,
    perChatIntervalMs: 500,
    now: () => time,
    wait: async (duration) => {
      waits.push(duration);
      time += duration;
    },
  });

  await limiter('chat-a');
  await limiter('chat-b');
  await limiter('chat-b');
  assert.equal(waits[0], 500);

  await limiter('chat-c');
  assert.ok(waits.length >= 2);
  assert.ok(waits[1] > 0);
});

test('target limiter spaces VK calls per community', async () => {
  let time = 10_000;
  const waits = [];
  const limit = createTargetRateLimiter({
    now: () => time,
    wait: async (duration) => {
      waits.push(duration);
      time += duration;
    },
  });

  await limit('vk', 'group-a');
  await limit('vk', 'group-b');
  await limit('vk', 'group-a');
  assert.deepEqual(waits, [1000]);
});