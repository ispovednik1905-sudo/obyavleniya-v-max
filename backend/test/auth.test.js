import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyInitDataDetailed } from '../src/max.js';
import { signInitData, TEST_BOT_TOKEN } from './helpers.js';

const nowSeconds = 1_700_000_100;

test('accepts a correctly signed payload with a fresh auth_date', () => {
  const initData = signInitData({ authDate: nowSeconds - 30 });
  const result = verifyInitDataDetailed(initData, TEST_BOT_TOKEN, { nowSeconds });
  assert.equal(result.ok, true);
  assert.deepEqual(result.user, {
    id: '42',
    username: 'seller',
    first_name: 'Ivan',
    photo_url: 'https://example.com/a.jpg',
    language_code: 'ru',
  });
});

test('exposes the signed chat object from initData', () => {
  const initData = signInitData({
    authDate: nowSeconds - 30,
    extra: { chat: JSON.stringify({ id: -75951656555061, type: 'CHANNEL' }) },
  });
  const result = verifyInitDataDetailed(initData, TEST_BOT_TOKEN, { nowSeconds });
  assert.equal(result.ok, true);
  assert.deepEqual(result.chat, { id: '-75951656555061', type: 'channel' });
});

test('ignores malformed chat data in initData', () => {
  const initData = signInitData({
    authDate: nowSeconds - 30,
    extra: { chat: 'not-json' },
  });
  const result = verifyInitDataDetailed(initData, TEST_BOT_TOKEN, { nowSeconds });
  assert.equal(result.ok, true);
  assert.equal(result.chat, null);
});

test('rejects a payload without auth_date', () => {
  const params = new URLSearchParams({
    user: JSON.stringify({ id: 42 }),
    hash: 'a'.repeat(64),
  });
  assert.equal(
    verifyInitDataDetailed(params.toString(), TEST_BOT_TOKEN, { nowSeconds }).reason,
    'invalid'
  );
});

test('rejects an expired auth_date', () => {
  const initData = signInitData({ authDate: nowSeconds - 601 });
  assert.equal(
    verifyInitDataDetailed(initData, TEST_BOT_TOKEN, { nowSeconds, maxAgeSeconds: 600 }).reason,
    'expired'
  );
});

test('rejects an auth_date from the future', () => {
  const initData = signInitData({ authDate: nowSeconds + 120 });
  assert.equal(verifyInitDataDetailed(initData, TEST_BOT_TOKEN, { nowSeconds }).reason, 'future');
});

test('rejects a payload signed with another bot token', () => {
  const initData = signInitData({ authDate: nowSeconds, botToken: 'another-token' });
  assert.equal(verifyInitDataDetailed(initData, TEST_BOT_TOKEN, { nowSeconds }).reason, 'invalid');
});

test('rejects missing initData outside explicit development auth', () => {
  assert.equal(verifyInitDataDetailed('', TEST_BOT_TOKEN, { nowSeconds }).reason, 'missing');
  assert.equal(
    verifyInitDataDetailed('', TEST_BOT_TOKEN, {
      nowSeconds,
      nodeEnv: 'production',
      allowDevAuth: true,
    }).reason,
    'missing'
  );
});

test('allows the development user only with ALLOW_DEV_AUTH outside production', () => {
  const result = verifyInitDataDetailed('', TEST_BOT_TOKEN, {
    nowSeconds,
    nodeEnv: 'development',
    allowDevAuth: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.user.id, 'dev-user');
});