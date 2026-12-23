import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { buildApp } from '../src/app.js';
import { publishListingJob } from '../src/publish.js';
import { createSecrets } from '../src/secrets.js';
import { signInitData, testConfig, TEST_BOT_TOKEN, TEST_SECRETS_KEY } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function multipartBody(boundary, buffer, filename) {
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`
    ),
    buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

test('integration: listings, outbox, upload, moderation, webhook and admin', { skip }, async (t) => {
  process.env.SECRETS_KEY = TEST_SECRETS_KEY;
  process.env.SECRETS_KEY_VERSION = '1';

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-integration-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_MESSAGES_URL: 'https://max.example/messages',
    MAX_UPLOAD_URL: 'https://max.example/uploads?type=image',
    PUBLISH_CHAT_ID: '777',
    SYNC_ENABLED: 'true',
    LISTINGS_PER_MINUTE: '100',
    UPLOADS_PER_HOUR: '100',
    VK_CLIENT_ID: '123',
    VK_CLIENT_SECRET: 'secret',
    VK_SERVICE_KEY: 'test-service-key',
    VK_REDIRECT_URI: 'https://app.example/api/admin/vk/oauth/callback',
    MINI_APP_URL: 'https://app.example/',
    MAX_WEBHOOK_SECRET: 'test-max-webhook-secret',
  });

  const jobs = [];
  const scheduled = new Map();
  const queue = {
    async add(name, data, options) {
      const jobId = options?.jobId || `${name}-${jobs.length}`;
      if (scheduled.has(jobId)) return scheduled.get(jobId);
      const job = { id: jobId, name, data };
      scheduled.set(jobId, job);
      jobs.push({ name, data, jobId });
      return job;
    },
    async getJob(jobId) {
      const job = scheduled.get(jobId);
      if (!job) return null;
      return {
        async getState() {
          return 'waiting';
        },
        async remove() {
          scheduled.delete(jobId);
        },
      };
    },
    async upsertJobScheduler() {},
  };

  const app = await buildApp({
    config,
    pool,
    queue,
    redis: { ping: async () => 'PONG' },
    logger: false,
  });

  const user42 = signInitData({
    user: { id: 42, username: 'seller', first_name: 'Ivan', photo_url: '' },
    botToken: TEST_BOT_TOKEN,
  });
  const user77 = signInitData({
    user: { id: 77, username: 'moderator', first_name: 'Mod', photo_url: '' },
    botToken: TEST_BOT_TOKEN,
  });

  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true });
  });

  const schema = await pool.query('SELECT version FROM schema_migrations LIMIT 1').catch(() => null);
  assert.ok(schema, 'run migrations before integration tests');

  await pool.query(`TRUNCATE listings, media_assets, listing_media, usage_daily, synced_messages,
    processed_webhook_events, sync_logs, sync_rules, vk_groups, admin_users, vk_oauth_states,
    max_chats, app_settings RESTART IDENTITY CASCADE`);

  const categoryExists = await pool.query("SELECT 1 FROM categories WHERE code = 'electronics'");
  assert.equal(categoryExists.rows.length, 1, 'categories must be seeded by the migration runner');

  await t.test('public config exposes consent version and bot username', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/public-config' });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.privacyVersion, '2026-12-01');
    assert.equal(body.maxBotUsername, 'testbot');
    assert.ok(body.categoriesVersion);
  });

  let listingId;
  const createPayload = () => ({
    title: 'Телефон',
    description: 'Отличное состояние',
    price: 1000,
    categoryCode: 'electronics',
    subcategoryCode: 'electronics_phones',
    phone: '+7 900 123-45-67',
    phoneConsent: true,
    privacyVersion: '2026-12-01',
    clientRequestId: crypto.randomUUID(),
    imageAssetIds: [],
  });

  await t.test('listing creation is accepted with 202 and queued for publication', async () => {
    const payload = createPayload();
    const response = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload,
    });
    assert.equal(response.statusCode, 202);
    const body = response.json();
    listingId = body.id;
    assert.equal(body.status, 'pending');
    assert.equal(jobs.filter((job) => job.name === 'publish_listing').length, 1);
  });

  await t.test('repeated clientRequestId returns 200 with the same id', async () => {
    const payload = createPayload();
    const first = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload,
    });
    assert.equal(first.statusCode, 202);
    const before = jobs.length;
    const second = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload,
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().id, first.json().id);
    assert.equal(jobs.length, before);
  });

  await t.test('listing creation without consent is rejected', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload: { ...createPayload(), phoneConsent: false },
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().code, 'validation.phone_consent');
  });

  await t.test('unauthenticated creation is rejected', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/listings',
      payload: createPayload(),
    });
    assert.equal(response.statusCode, 401);
  });

  await t.test('pending listings are not visible in the public list', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/listings' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().total, 0);
  });

  await t.test('publishing moves the listing to published with a MAX message id', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: { mid: 'mid-42' } }), { status: 200 });
    const result = await publishListingJob({
      listingId,
      ctx: { pool, config, queue },
      job: { attemptsMade: 0, opts: { attempts: 5 } },
    });
    assert.equal(result.mid, 'mid-42');
    const row = await pool.query('SELECT status, max_message_id FROM listings WHERE id = $1', [listingId]);
    assert.equal(row.rows[0].status, 'published');
    assert.equal(row.rows[0].max_message_id, 'mid-42');

    const publicList = await app.inject({ method: 'GET', url: '/api/listings' });
    assert.equal(publicList.json().total, 1);
    const card = publicList.json().listings[0];
    assert.equal(card.title, 'Телефон');
    assert.equal(card.category.code, 'electronics');
    assert.equal(card.subcategory.code, 'electronics_phones');
    assert.equal(card.seller.id, '42');
    assert.ok(!('max_message_id' in card));
    assert.ok(!('image_tokens' in card));

    const sellerPage = await app.inject({ method: 'GET', url: '/api/sellers/42?limit=1' });
    assert.equal(sellerPage.statusCode, 200);
    assert.ok(sellerPage.json().total >= 1);
    assert.ok(sellerPage.json().listings.length <= 1);
  });

  await t.test('MAX failures mark the listing as failed after the final attempt', async () => {
    const failedPayload = createPayload();
    const created = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload: failedPayload,
    });
    const failedId = created.json().id;
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 'server.error' }), { status: 500 });
    await assert.rejects(
      publishListingJob({
        listingId: failedId,
        ctx: { pool, config, queue },
        job: { attemptsMade: 4, opts: { attempts: 5 } },
      })
    );
    const row = await pool.query('SELECT status, publish_error FROM listings WHERE id = $1', [failedId]);
    assert.equal(row.rows[0].status, 'failed');
    assert.ok(row.rows[0].publish_error);
    globalThis.fetch = originalFetch;

    const retry = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload: failedPayload,
    });
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.json().status, 'pending');
    const retried = await pool.query('SELECT status, publish_error FROM listings WHERE id = $1', [failedId]);
    assert.equal(retried.rows[0].status, 'pending');
    assert.equal(retried.rows[0].publish_error, null);
  });

  await t.test('moderation rejects forbidden listings without queueing publication', async () => {
    const before = jobs.filter((job) => job.name === 'publish_listing').length;
    const response = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload: { ...createPayload(), description: 'Срочно продам наркотики' },
    });
    assert.equal(response.statusCode, 422);
    assert.equal(response.json().code, 'listing.rejected');
    assert.equal(jobs.filter((job) => job.name === 'publish_listing').length, before);
    const row = await pool.query(
      "SELECT status, moderation_status FROM listings WHERE moderation_status = 'rejected' ORDER BY id DESC LIMIT 1"
    );
    assert.equal(row.rows[0].status, 'blocked');
  });

  let assetId;
  await t.test('upload stores the image locally without calling MAX', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('MAX must not be called during upload');
    };
    const image = await sharp({
      create: { width: 120, height: 80, channels: 3, background: '#224466' },
    })
      .png()
      .toBuffer();
    const boundary = `----test${Date.now()}`;
    const response = await app.inject({
      method: 'POST',
      url: '/api/upload',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'x-max-init-data': user42,
      },
      payload: multipartBody(boundary, image, 'photo.png'),
    });
    assert.equal(response.statusCode, 200);
    assetId = response.json().assetId;
    assert.ok(assetId);
    assert.equal(fetchCalls, 0);

    const ownerView = await app.inject({
      method: 'GET',
      url: `/api/media/${assetId}`,
      headers: { 'x-max-init-data': user42 },
    });
    assert.equal(ownerView.statusCode, 200);
    const anonymousView = await app.inject({ method: 'GET', url: `/api/media/${assetId}` });
    assert.equal(anonymousView.statusCode, 404);
    globalThis.fetch = originalFetch;
  });

  await t.test('strict categories hold publication until a moderator approves', async () => {
    await pool.query("UPDATE categories SET moderation_mode = 'strict' WHERE code = 'services'");
    await pool.query(
      "INSERT INTO admin_users (max_user_id, role) VALUES ('77', 'moderator') ON CONFLICT DO NOTHING"
    );
    const before = jobs.filter((job) => job.name === 'publish_listing').length;
    const created = await app.inject({
      method: 'POST',
      url: '/api/listings',
      headers: { 'x-max-init-data': user42 },
      payload: { ...createPayload(), title: 'Ремонт', categoryCode: 'services', subcategoryCode: null },
    });
    assert.equal(created.statusCode, 202);
    const strictId = created.json().id;
    assert.equal(jobs.filter((job) => job.name === 'publish_listing').length, before);

    const queueResponse = await app.inject({
      method: 'GET',
      url: '/api/moderation/queue',
      headers: { 'x-max-init-data': user77 },
    });
    assert.equal(queueResponse.statusCode, 200);
    assert.ok(queueResponse.json().listings.some((item) => item.id === strictId));

    const approve = await app.inject({
      method: 'POST',
      url: `/api/moderation/${strictId}/approve`,
      headers: { 'x-max-init-data': user77 },
    });
    assert.equal(approve.statusCode, 202);
    assert.equal(approve.json().publish_queued, true);
    assert.equal(jobs.filter((job) => job.name === 'publish_listing').length, before + 1);

    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/moderation/${strictId}/approve`,
      headers: { 'x-max-init-data': user42 },
    });
    assert.equal(forbidden.statusCode, 403);
    await pool.query("UPDATE categories SET moderation_mode = 'normal' WHERE code = 'services'");
  });

  await t.test('VK webhook handles confirmation, dedupe and per-community event ids', async () => {
    const secrets = createSecrets({ keyBase64: TEST_SECRETS_KEY });
    await pool.query(
      `INSERT INTO vk_groups (vk_group_id, name, confirmation_code, callback_secret_encrypted, enabled)
       VALUES (1001, 'First', 'cf-1', $1, TRUE),
              (1002, 'Second', 'cf-2', $1, TRUE),
              (1003, 'Secret', 'cf-3', $1, TRUE),
              (1004, 'NoSecret', 'cf-4', NULL, TRUE)`,
      [secrets.encrypt('super-secret')]
    );
    await pool.query(
      `INSERT INTO sync_rules (max_chat_id, vk_group_id, direction, vk_hashtag)
       VALUES ('777', 1001, 'vk_to_max', '#объявление'),
              ('777', 1002, 'vk_to_max', '#объявление')`
    );

    const unknown = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: { type: 'confirmation', group_id: 9999 },
    });
    assert.equal(unknown.statusCode, 403);

    const confirmation = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: { type: 'confirmation', group_id: 1001 },
    });
    assert.equal(confirmation.statusCode, 200);
    assert.equal(confirmation.body, 'cf-1');

    const post = {
      id: 501,
      owner_id: -1001,
      from_id: 321,
      text: '#объявление Продам телефон',
    };

    const noSecret = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: { type: 'wall_post_new', group_id: 1004, event_id: 'evt-0', object: post },
    });
    assert.equal(noSecret.statusCode, 503);

    const before = jobs.filter((job) => job.name === 'vk_to_max').length;
    const event = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: {
        type: 'wall_post_new',
        group_id: 1001,
        event_id: 'evt-1',
        secret: 'super-secret',
        object: post,
      },
    });
    assert.equal(event.statusCode, 200);
    assert.equal(jobs.filter((job) => job.name === 'vk_to_max').length, before + 1);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: {
        type: 'wall_post_new',
        group_id: 1001,
        event_id: 'evt-1',
        secret: 'super-secret',
        object: post,
      },
    });
    assert.equal(duplicate.statusCode, 200);
    assert.equal(jobs.filter((job) => job.name === 'vk_to_max').length, before + 1);

    const pinned = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: {
        type: 'wall_post_new',
        group_id: 1001,
        event_id: 'evt-pinned',
        secret: 'super-secret',
        object: { ...post, id: 503, is_pinned: 1 },
      },
    });
    assert.equal(pinned.statusCode, 200);
    assert.equal(jobs.filter((job) => job.name === 'vk_to_max').length, before + 1);

    const sameIdOtherGroup = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: {
        type: 'wall_post_new',
        group_id: 1002,
        event_id: 'evt-1',
        secret: 'super-secret',
        object: { ...post, id: 502, owner_id: -1002, from_id: 322 },
      },
    });
    assert.equal(sameIdOtherGroup.statusCode, 200);
    assert.equal(jobs.filter((job) => job.name === 'vk_to_max').length, before + 2);

    const wrongSecret = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: { type: 'wall_post_new', group_id: 1003, event_id: 'evt-2', secret: 'nope', object: post },
    });
    assert.equal(wrongSecret.statusCode, 403);

    const rightSecret = await app.inject({
      method: 'POST',
      url: '/api/webhook/vk',
      payload: {
        type: 'wall_post_new',
        group_id: 1003,
        event_id: 'evt-3',
        secret: 'super-secret',
        object: post,
      },
    });
    assert.equal(rightSecret.statusCode, 200);
  });

  await t.test('VK ID OAuth connects a community and creates a MAX-to-VK rule', async () => {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('id.vk.ru/oauth2/auth')) {
        return new Response(
          JSON.stringify({
            access_token: 'vk-oauth-token',
            refresh_token: 'vk-refresh-token',
            user_id: 777,
            expires_in: 3600,
          }),
          { status: 200 }
        );
      }
      if (target.includes('/groups.get')) {
        return new Response(
          JSON.stringify({
            response: {
              count: 1,
              items: [
                {
                  id: 555111,
                  name: 'VK OAuth Community',
                  photo_200: 'https://vk.example/p.jpg',
                  members_count: 42,
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch ${target}`);
    };
    try {
      const start = await app.inject({
        method: 'POST',
        url: '/api/admin/vk/oauth/start',
        headers: { authorization: 'Bearer admin-token' },
      });
      assert.equal(start.statusCode, 200);
      const authUrl = new URL(start.json().url);
      assert.equal(authUrl.origin, 'https://id.vk.ru');
      assert.equal(authUrl.pathname, '/authorize');
      assert.equal(authUrl.searchParams.get('client_id'), '123');
      assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(authUrl.searchParams.get('code_challenge'));
      const state = authUrl.searchParams.get('state');
      assert.ok(state);

      const callback = await app.inject({
        method: 'GET',
        url: `/api/admin/vk/oauth/callback?code=oauth-code&state=${state}&device_id=device-123`,
      });
      assert.equal(callback.statusCode, 200);
      assert.match(callback.body, /VK OAuth Community/);

      const select = await app.inject({
        method: 'POST',
        url: '/api/admin/vk/oauth/select',
        payload: { state, vkGroupId: 555111 },
      });
      assert.equal(select.statusCode, 200);
      const body = select.json();
      assert.equal(body.ruleCreated, true);
      assert.equal(body.needsMaxChat, false);
      assert.equal(body.syncEnabled, true);

      const group = await pool.query('SELECT * FROM vk_groups WHERE vk_group_id = 555111');
      assert.equal(group.rows.length, 1);
      assert.ok(group.rows[0].token_encrypted);
      assert.ok(group.rows[0].refresh_token_encrypted);
      assert.ok(group.rows[0].token_expires_at);
      assert.equal(group.rows[0].device_id, 'device-123');
      const rule = await pool.query(
        "SELECT * FROM sync_rules WHERE max_chat_id = '777' AND vk_group_id = 555111"
      );
      assert.equal(rule.rows.length, 1);
      assert.equal(rule.rows[0].direction, 'max_to_vk');

      const reuse = await app.inject({
        method: 'POST',
        url: '/api/admin/vk/oauth/select',
        payload: { state, vkGroupId: 555111 },
      });
      assert.equal(reuse.statusCode, 400);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test('admin can create a sync rule for a negative channel id', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/sync-rules',
      headers: { authorization: 'Bearer admin-token' },
      payload: {
        maxChatId: '-75951656555061',
        vkGroupId: 555111,
        direction: 'max_to_vk',
        vkHashtag: '#объявление',
      },
    });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().rule.maxChatId, '-75951656555061');
  });

  await t.test('admin can disconnect a VK community and see its rule count', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/api/admin/vk-groups',
      headers: { authorization: 'Bearer admin-token' },
    });
    assert.equal(list.statusCode, 200);
    const listed = list.json().groups.find((group) => group.vkGroupId === 555111);
    assert.equal(listed.rulesCount, 2);

    const group = await pool.query('SELECT id FROM vk_groups WHERE vk_group_id = 555111');
    assert.equal(group.rows.length, 1);
    const anon = await app.inject({
      method: 'POST',
      url: `/api/admin/vk-groups/${group.rows[0].id}/disconnect`,
    });
    assert.equal(anon.statusCode, 401);
    const disconnected = await app.inject({
      method: 'POST',
      url: `/api/admin/vk-groups/${group.rows[0].id}/disconnect`,
      headers: { authorization: 'Bearer admin-token' },
    });
    assert.equal(disconnected.statusCode, 204);
    const goneGroup = await pool.query('SELECT id FROM vk_groups WHERE vk_group_id = 555111');
    assert.equal(goneGroup.rows.length, 0);
    const goneRules = await pool.query('SELECT id FROM sync_rules WHERE vk_group_id = 555111');
    assert.equal(goneRules.rows.length, 0);
  });

  await t.test('MAX channel message_created is queued for VK mirroring', async () => {
    const before = jobs.filter((job) => job.name === 'max_channel_to_vk').length;
    const response = await app.inject({
      method: 'POST',
      url: '/api/max/webhook',
      headers: { 'x-max-bot-api-secret': 'test-max-webhook-secret' },
      payload: {
        update_type: 'message_created',
        message: {
          recipient: { chat_id: 777, chat_type: 'channel' },
          body: {
            mid: 'mid.channel.42',
            text: 'Пост из MAX-канала',
            attachments: [
              { type: 'image', payload: { url: 'https://cdn.example/1.jpg', photo_id: 11 } },
            ],
          },
        },
      },
    });
    assert.equal(response.statusCode, 200);
    const created = jobs.filter((job) => job.name === 'max_channel_to_vk');
    assert.equal(created.length, before + 1);
    const job = created[created.length - 1];
    assert.equal(job.data.chatId, '777');
    assert.equal(job.data.mid, 'mid.channel.42');
    assert.deepEqual(job.data.images, [{ url: 'https://cdn.example/1.jpg', photoId: '11' }]);

    const ownListingMid = (
      await pool.query("SELECT max_message_id FROM listings WHERE max_message_id IS NOT NULL LIMIT 1")
    ).rows[0]?.max_message_id;
    if (ownListingMid) {
      const ignored = await app.inject({
        method: 'POST',
        url: '/api/max/webhook',
        headers: { 'x-max-bot-api-secret': 'test-max-webhook-secret' },
        payload: {
          update_type: 'message_created',
          message: {
            recipient: { chat_id: 777, chat_type: 'channel' },
            body: { mid: ownListingMid, text: 'Своё объявление' },
          },
        },
      });
      assert.equal(ignored.statusCode, 200);
      assert.equal(jobs.filter((job) => job.name === 'max_channel_to_vk').length, before + 1);
    }
  });

  await t.test('MAX channel message_edited and message_removed are queued for mirror sync', async () => {
    const before = jobs.filter((job) => job.name === 'max_message_sync').length;
    const edited = await app.inject({
      method: 'POST',
      url: '/api/max/webhook',
      headers: { 'x-max-bot-api-secret': 'test-max-webhook-secret' },
      payload: {
        update_type: 'message_edited',
        message: {
          recipient: { chat_id: 777, chat_type: 'channel' },
          body: { mid: 'mid.channel.edited', text: 'PRODANO' },
        },
      },
    });
    assert.equal(edited.statusCode, 200);
    const removed = await app.inject({
      method: 'POST',
      url: '/api/max/webhook',
      headers: { 'x-max-bot-api-secret': 'test-max-webhook-secret' },
      payload: {
        update_type: 'message_removed',
        chat_id: 777,
        message_id: { mid: 'mid.channel.removed' },
        user_id: 42,
      },
    });
    assert.equal(removed.statusCode, 200);
    const syncJobs = jobs.filter((job) => job.name === 'max_message_sync');
    assert.equal(syncJobs.length, before + 2);
    assert.equal(syncJobs[syncJobs.length - 2].data.mid, 'mid.channel.edited');
    assert.equal(syncJobs[syncJobs.length - 1].data.mid, 'mid.channel.removed');
  });

  await t.test('MAX webhook and initData expose chats for publish channel selection', async () => {
    const wrongSecret = await app.inject({
      method: 'POST',
      url: '/api/max/webhook',
      headers: { 'x-max-bot-api-secret': 'wrong-secret' },
      payload: { update_type: 'bot_added', chat_id: '-75951656555061', is_channel: true },
    });
    assert.equal(wrongSecret.statusCode, 403);

    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('/chats/')) {
        return new Response(
          JSON.stringify({
            chat_id: -75951656555061,
            type: 'channel',
            status: 'active',
            title: 'ОБЪЯВЛЕНИЯ',
          }),
          { status: 200 }
        );
      }
      if (target.includes('/subscriptions')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      throw new Error(`Unexpected fetch ${target}`);
    };
    try {
      const added = await app.inject({
        method: 'POST',
        url: '/api/max/webhook',
        headers: { 'x-max-bot-api-secret': 'test-max-webhook-secret' },
        payload: {
          update_type: 'bot_added',
          chat_id: -75951656555061,
          is_channel: true,
          user: { user_id: 34821685, first_name: 'Александр' },
        },
      });
      assert.equal(added.statusCode, 200);
      const stored = await pool.query("SELECT * FROM max_chats WHERE chat_id = '-75951656555061'");
      assert.equal(stored.rows.length, 1);
      assert.equal(stored.rows[0].chat_type, 'channel');
      assert.equal(stored.rows[0].title, 'ОБЪЯВЛЕНИЯ');

      const initDataWithChat = signInitData({
        user: { id: 77, username: 'moderator', first_name: 'Mod', photo_url: '' },
        botToken: TEST_BOT_TOKEN,
        extra: { chat: JSON.stringify({ id: -100777, type: 'CHAT' }) },
      });
      const me = await app.inject({
        method: 'GET',
        url: '/api/admin/me',
        headers: { 'x-max-init-data': initDataWithChat },
      });
      assert.equal(me.statusCode, 200);
      const initChat = await pool.query("SELECT * FROM max_chats WHERE chat_id = '-100777'");
      assert.equal(initChat.rows[0].chat_type, 'chat');

      const list = await app.inject({
        method: 'GET',
        url: '/api/admin/max-chats',
        headers: { authorization: 'Bearer admin-token' },
      });
      assert.equal(list.statusCode, 200);
      const listBody = list.json();
      assert.ok(listBody.chats.some((chat) => chat.chatId === '-75951656555061'));
      assert.equal(listBody.publishChatId, '777');
      assert.equal(listBody.publishChatIdSource, 'env');
      assert.equal(listBody.webhookConfigured, true);
      assert.equal(listBody.webhookUrl, 'https://app.example/api/max/webhook');

      const choose = await app.inject({
        method: 'PUT',
        url: '/api/admin/publish-chat',
        headers: { authorization: 'Bearer admin-token' },
        payload: { chatId: '-75951656555061' },
      });
      assert.equal(choose.statusCode, 200);
      assert.equal(choose.json().publishChatId, '-75951656555061');

      const user55 = signInitData({
        user: { id: 55, username: 'override-tester', first_name: 'Test', photo_url: '' },
        botToken: TEST_BOT_TOKEN,
      });
      globalThis.fetch = async (url) => {
        assert.match(String(url), /chat_id=-75951656555061/);
        return new Response(JSON.stringify({ message: { mid: 'mid-override' } }), { status: 200 });
      };
      const created = await app.inject({
        method: 'POST',
        url: '/api/listings',
        headers: { 'x-max-init-data': user55 },
        payload: createPayload(),
      });
      assert.equal(created.statusCode, 202);
      const published = await publishListingJob({
        listingId: created.json().id,
        ctx: { pool, config, queue },
        job: { attemptsMade: 0, opts: { attempts: 5 } },
      });
      assert.equal(published.mid, 'mid-override');

      globalThis.fetch = async (url) => {
        const target = String(url);
        if (target.includes('/subscriptions')) {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        throw new Error(`Unexpected fetch ${target}`);
      };
      const subscribe = await app.inject({
        method: 'POST',
        url: '/api/admin/max-webhook/subscribe',
        headers: { authorization: 'Bearer admin-token' },
      });
      assert.equal(subscribe.statusCode, 200);
      assert.equal(subscribe.json().url, 'https://app.example/api/max/webhook');

      const reset = await app.inject({
        method: 'DELETE',
        url: '/api/admin/publish-chat',
        headers: { authorization: 'Bearer admin-token' },
      });
      assert.equal(reset.statusCode, 200);
      assert.equal(reset.json().publishChatId, '777');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  await t.test('only the seller can delete a listing and its channel post', async () => {
    const stranger = signInitData({
      user: { id: 56, username: 'stranger', first_name: 'Stranger', photo_url: '' },
      botToken: TEST_BOT_TOKEN,
    });
    const anonymous = await app.inject({ method: 'DELETE', url: `/api/listings/${listingId}` });
    assert.equal(anonymous.statusCode, 401);

    const strangerDelete = await app.inject({
      method: 'DELETE',
      url: `/api/listings/${listingId}`,
      headers: { 'x-max-init-data': stranger },
    });
    assert.equal(strangerDelete.statusCode, 404);
    assert.equal(strangerDelete.json().code, 'listing.not_found');
    const stillThere = await pool.query('SELECT id FROM listings WHERE id = $1', [listingId]);
    assert.equal(stillThere.rows.length, 1);

    const before = jobs.filter((job) => job.name === 'delete_listing').length;
    const ownDelete = await app.inject({
      method: 'DELETE',
      url: `/api/listings/${listingId}`,
      headers: { 'x-max-init-data': user42 },
    });
    assert.equal(ownDelete.statusCode, 204);
    const gone = await pool.query('SELECT id FROM listings WHERE id = $1', [listingId]);
    assert.equal(gone.rows.length, 0);

    const publicList = await app.inject({ method: 'GET', url: '/api/listings' });
    assert.ok(!publicList.json().listings.some((item) => item.id === listingId));

    const deleteJobs = jobs.filter((job) => job.name === 'delete_listing');
    assert.equal(deleteJobs.length, before + 1);
    assert.equal(deleteJobs[deleteJobs.length - 1].data.maxMessageId, 'mid-42');
  });

  await t.test('admin routes require a role or the break-glass token', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/api/sync-rules' });
    assert.equal(anonymous.statusCode, 401);

    const wrongToken = await app.inject({
      method: 'GET',
      url: '/api/sync-rules',
      headers: { authorization: 'Bearer wrong' },
    });
    assert.equal(wrongToken.statusCode, 401);

    const token = await app.inject({
      method: 'GET',
      url: '/api/sync-rules',
      headers: { authorization: 'Bearer admin-token' },
    });
    assert.equal(token.statusCode, 200);

    const role = await app.inject({
      method: 'GET',
      url: '/api/admin/me',
      headers: { 'x-max-init-data': user77 },
    });
    assert.equal(role.statusCode, 200);
    assert.equal(role.json().role, 'moderator');

    const addAdmin = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: { authorization: 'Bearer admin-token' },
      payload: { maxUserId: '88', role: 'admin' },
    });
    assert.equal(addAdmin.statusCode, 201);

    const demoteLastAdmin = await app.inject({
      method: 'POST',
      url: '/api/admin/users',
      headers: { authorization: 'Bearer admin-token' },
      payload: { maxUserId: '88', role: 'moderator' },
    });
    assert.equal(demoteLastAdmin.statusCode, 409);
    assert.equal(demoteLastAdmin.json().code, 'admin_user.last_admin');
  });
});