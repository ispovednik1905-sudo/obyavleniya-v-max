import test from 'node:test';
import assert from 'node:assert/strict';
import { createVkClient } from '../src/vk.js';
import {
  buildVkText,
  editVkPost,
  matchesHashtag,
  resolveVkCredentials,
  syncListingToVk,
} from '../src/sync-platforms.js';

test('hashtag matching is case-insensitive and requires a complete hashtag', () => {
  assert.equal(matchesHashtag('Продам #объявление сегодня', '#объявление'), true);
  assert.equal(matchesHashtag('Продам #ОБЪЯВЛЕНИЕ!', '#объявление'), true);
  assert.equal(matchesHashtag('Важно: #объявление)', '#объявление'), true);
  assert.equal(matchesHashtag('Продам #объявление123', '#объявление'), false);
  assert.equal(matchesHashtag('Продам #необъявление', '#объявление'), false);
  assert.equal(matchesHashtag('Продамx#объявление', '#объявление'), false);
});

test('VK post text includes price, category and age rating', () => {
  const text = buildVkText({
    title: 'Телефон',
    description: 'Описание',
    price: 1500,
    category_label: 'Электроника',
    subcategory_label: 'Телефоны',
    phone: '+7 999',
    seller_username: 'seller',
    seller_first_name: 'Ivan',
    age_rating: '16+',
  });
  assert.match(text, /1[\s\u00A0]?500 ₽/);
  assert.match(text, /Электроника \/ Телефоны/);
  assert.match(text, /16\+/);
});

test('VK errors are mapped to HTTP-equivalent statuses', async () => {
  const client = createVkClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ error: { error_code: 6, error_msg: 'Too many requests' } })),
    waitForRateLimit: async () => {},
  });
  await assert.rejects(
    client.call('wall.post', { owner_id: -1 }, 'token'),
    (error) => error.status === 429 && error.message.includes('Too many requests')
  );
});

test('community credentials prefer encrypted database values over env fallback', async () => {
  const pool = {
    async query() {
      return {
        rows: [
          {
            vk_group_id: '123',
            enabled: true,
            name: 'Community',
            token_encrypted: 'enc-token',
            callback_secret_encrypted: 'enc-secret',
            confirmation_code: 'db-code',
          },
        ],
      };
    },
  };
  const secrets = {
    decrypt(value) {
      if (value === 'enc-token') return 'db-token';
      if (value === 'enc-secret') return 'db-secret';
      return null;
    },
  };
  const credentials = await resolveVkCredentials(pool, { vkAccessToken: 'env-token' }, secrets, 123);
  assert.equal(credentials.token, 'db-token');
  assert.equal(credentials.callbackSecret, 'db-secret');
  assert.equal(credentials.confirmationCode, 'db-code');
});

test('MAX-to-VK retry reuses an existing synced post instead of publishing twice', async () => {
  let queries = 0;
  const pool = {
    async query() {
      queries += 1;
      if (queries === 1) {
        return { rows: [{ id: '18', max_message_id: 'max-mid-18', max_chat_id: '1' }] };
      }
      return { rows: [{ target_message_id: 'vk-post-99' }] };
    },
  };
  const result = await syncListingToVk(
    18,
    { vk_group_id: 123, max_chat_id: '1' },
    { pool, config: { publishChatId: '1' } }
  );
  assert.equal(result.duplicate, true);
  assert.equal(result.targetId, 'vk-post-99');
});

test('editVkPost uses the community token and wall.edit', async () => {
  const calls = [];
  const ctx = {
    pool: {
      async query() {
        return { rows: [{ vk_group_id: '123', token_encrypted: null, enabled: true }] };
      },
    },
    config: { vkAccessToken: 'env-token' },
    secrets: null,
    vk: {
      async call(method, params, token, options) {
        calls.push({ method, params, token, options });
        return { ok: true };
      },
    },
  };
  await editVkPost(ctx, 123, '99', 'ПРОДАНО');
  assert.equal(calls[0].method, 'wall.edit');
  assert.equal(calls[0].params.owner_id, -123);
  assert.equal(calls[0].params.post_id, '99');
  assert.equal(calls[0].token, 'env-token');
});