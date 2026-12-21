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

test('resolveVkCredentials prefers a dedicated VK posting token', async () => {
  const pool = {
    async query() {
      return {
        rows: [
          {
            vk_group_id: '123',
            enabled: true,
            name: 'Community',
            token_encrypted: 'enc-token',
            post_token_encrypted: 'enc-post-token',
          },
        ],
      };
    },
  };
  const secrets = {
    decrypt: (value) => ({ 'enc-token': 'user-token', 'enc-post-token': 'post-token' })[value] || null,
  };
  const credentials = await resolveVkCredentials(pool, {}, secrets, 123);
  assert.equal(credentials.token, 'user-token');
  assert.equal(credentials.postToken, 'post-token');
});

test('resolveVkCredentials refreshes an expiring VK ID access token', async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SELECT \* FROM vk_groups/.test(sql)) {
        return {
          rows: [
            {
              vk_group_id: '123',
              enabled: true,
              name: 'Community',
              token_encrypted: 'enc-old-token',
              refresh_token_encrypted: 'enc-refresh',
              token_expires_at: new Date(Date.now() - 60_000).toISOString(),
              device_id: 'device-1',
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const secrets = {
    decrypt: (value) => ({ 'enc-old-token': 'old-token', 'enc-refresh': 'refresh-1' })[value] || null,
    encrypt: (value) => `enc:${value}`,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://id.vk.ru/oauth2/auth');
    const body = new URLSearchParams(options.body);
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('refresh_token'), 'refresh-1');
    assert.equal(body.get('device_id'), 'device-1');
    return new Response(
      JSON.stringify({
        access_token: 'new-token',
        refresh_token: 'refresh-2',
        expires_in: 3600,
      }),
      { status: 200 }
    );
  };
  try {
    const creds = await resolveVkCredentials(
      pool,
      { vkClientId: '123', vkServiceKey: 'svc' },
      secrets,
      123
    );
    assert.equal(creds.token, 'new-token');
    assert.ok(
      calls.some(
        (call) =>
          /UPDATE vk_groups/.test(call.sql) &&
          call.params[0] === 123 &&
          call.params[2] === 'enc:refresh-2'
      )
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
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