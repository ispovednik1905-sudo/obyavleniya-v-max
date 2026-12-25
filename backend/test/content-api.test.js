import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { testConfig } from './helpers.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

test('content admin API: channels, plan, posts, notifications', { skip }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-content-test-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    PLUSVIBE_API_KEY: 'test-key',
  });
  const jobs = [];
  const queue = {
    async getJob() {
      return null;
    },
    async add(name, data, options) {
      jobs.push({ name, data, options });
      return { id: options?.jobId };
    },
  };
  const app = await buildApp({
    config,
    pool,
    queue,
    redis: { ping: async () => 'PONG' },
    logger: false,
  });
  const headers = { authorization: 'Bearer admin-token' };
  let channelId = null;
  let postId = null;

  await t.after(async () => {
    if (postId) await pool.query('DELETE FROM content_posts WHERE id = $1', [postId]).catch(() => {});
    if (channelId) await pool.query('DELETE FROM content_channels WHERE id = $1', [channelId]).catch(() => {});
    await app.close();
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true }).catch(() => {});
  });

  const channelsResponse = await app.inject({
    method: 'GET',
    url: '/api/admin/content/channels',
    headers,
  });
  assert.equal(channelsResponse.statusCode, 200);
  const channelsBody = channelsResponse.json();
  assert.ok(channelsBody.channels.some((channel) => channel.maxChatId === '-77886043935285'));
  assert.equal(channelsBody.provider.configured, true);
  assert.equal(channelsBody.provider.models.image, 'nano-banana-3');

  const unauthorized = await app.inject({ method: 'GET', url: '/api/admin/content/channels' });
  assert.equal(unauthorized.statusCode, 401);

  const createResponse = await app.inject({
    method: 'POST',
    url: '/api/admin/content/channels',
    headers,
    payload: { title: 'Test channel', maxChatId: '-999000111', link: 'https://max.ru/test' },
  });
  assert.equal(createResponse.statusCode, 201);
  const createdChannel = createResponse.json().channel;
  channelId = createdChannel.id;
  assert.equal(createdChannel.timezone, 'Asia/Krasnoyarsk');
  assert.deepEqual(createdChannel.scheduleTimes, ['10:00', '14:00', '20:00']);
  assert.equal(createdChannel.postsPerMonth, 90);
  assert.ok(createdChannel.postSystemPrompt.length > 100);

  const patchResponse = await app.inject({
    method: 'PATCH',
    url: `/api/admin/content/channels/${channelId}`,
    headers,
    payload: { postsPerMonth: 30, dailyCap: 1, scheduleTimes: ['10:00'], timezone: 'Asia/Krasnoyarsk' },
  });
  assert.equal(patchResponse.statusCode, 200);
  assert.equal(patchResponse.json().channel.postsPerMonth, 30);
  assert.deepEqual(patchResponse.json().channel.scheduleTimes, ['10:00']);

  const invalidTimezone = await app.inject({
    method: 'PATCH',
    url: `/api/admin/content/channels/${channelId}`,
    headers,
    payload: { timezone: 'Unknown/Zone' },
  });
  assert.equal(invalidTimezone.statusCode, 400);

  const planResponse = await app.inject({
    method: 'POST',
    url: '/api/admin/content/plan',
    headers,
    payload: { channelId, month: '2099-01' },
  });
  assert.equal(planResponse.statusCode, 202);
  assert.ok(jobs.some((job) => job.name === 'content_plan' && job.data.month === '2099-01'));

  const insertResult = await pool.query(
    `INSERT INTO content_posts (channel_id, month, publish_at, topic, ctype, status, text, version)
     VALUES ($1, '2099-01', NOW() + INTERVAL '1 hour', 'Test topic', 'post', 'planned', '', 1)
     RETURNING id`,
    [channelId]
  );
  postId = Number(insertResult.rows[0].id);

  const planExists = await app.inject({
    method: 'POST',
    url: '/api/admin/content/plan',
    headers,
    payload: { channelId, month: '2099-01' },
  });
  assert.equal(planExists.statusCode, 409);

  const listResponse = await app.inject({
    method: 'GET',
    url: `/api/admin/content/posts?channelId=${channelId}&month=2099-01`,
    headers,
  });
  assert.equal(listResponse.statusCode, 200);
  assert.equal(listResponse.json().posts.length, 1);
  assert.equal(listResponse.json().posts[0].topic, 'Test topic');

  const detailResponse = await app.inject({
    method: 'GET',
    url: `/api/admin/content/posts/${postId}`,
    headers,
  });
  assert.equal(detailResponse.statusCode, 200);
  assert.equal(detailResponse.json().post.text, '');

  const editResponse = await app.inject({
    method: 'PATCH',
    url: `/api/admin/content/posts/${postId}`,
    headers,
    payload: { text: 'Новый текст поста', title: 'Заголовок' },
  });
  assert.equal(editResponse.statusCode, 200);
  assert.equal(editResponse.json().post.status, 'ready');
  assert.equal(editResponse.json().post.title, 'Заголовок');

  const regenerateResponse = await app.inject({
    method: 'POST',
    url: `/api/admin/content/posts/${postId}/regenerate`,
    headers,
  });
  assert.equal(regenerateResponse.statusCode, 202);
  assert.ok(jobs.some((job) => job.name === 'content_generate' && job.data.postId === postId));

  const publishResponse = await app.inject({
    method: 'POST',
    url: `/api/admin/content/posts/${postId}/publish`,
    headers,
  });
  assert.equal(publishResponse.statusCode, 202);
  assert.ok(jobs.some((job) => job.name === 'content_publish' && job.data.postId === postId));

  const notificationsResponse = await app.inject({
    method: 'GET',
    url: `/api/admin/content/notifications?channelId=${channelId}`,
    headers,
  });
  assert.equal(notificationsResponse.statusCode, 200);
  assert.ok(notificationsResponse.json().notifications.some((item) => item.code === 'plan_started'));
  assert.ok(notificationsResponse.json().unreadCount >= 1);

  const readResponse = await app.inject({
    method: 'POST',
    url: '/api/admin/content/notifications/read',
    headers,
    payload: { channelId, all: true },
  });
  assert.equal(readResponse.statusCode, 200);
  const unreadResponse = await app.inject({
    method: 'GET',
    url: `/api/admin/content/notifications?channelId=${channelId}`,
    headers,
  });
  assert.equal(unreadResponse.json().unreadCount, 0);

  const deletePostResponse = await app.inject({
    method: 'DELETE',
    url: `/api/admin/content/posts/${postId}`,
    headers,
  });
  assert.equal(deletePostResponse.statusCode, 200);
  postId = null;

  const deleteChannelResponse = await app.inject({
    method: 'DELETE',
    url: `/api/admin/content/channels/${channelId}`,
    headers,
  });
  assert.equal(deleteChannelResponse.statusCode, 200);
  channelId = null;
});
