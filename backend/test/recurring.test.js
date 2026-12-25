import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { createMediaStorage } from '../src/upload.js';
import { testConfig } from './helpers.js';
import { localDateTime, normalizeSlots, recurringTick } from '../src/recurring.js';
import { buildRecurringText, parseLinkPreview } from '../src/link-preview.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = !databaseUrl;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function startFakeMax() {
  const calls = [];
  let counter = 0;
  const linkImage = await sharp({
    create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 60, b: 30 } },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const raw = await readBody(req);
    let body;
    try {
      body = raw.length ? JSON.parse(raw.toString('utf8')) : null;
    } catch {
      body = null;
    }
    calls.push({ method: req.method, path: url.pathname, query: url.search, body, bodyLength: raw.length });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST' && url.pathname === '/uploads') {
      res.end(JSON.stringify({ url: `${origin}/upload-file` }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/upload-file') {
      res.end(JSON.stringify({ token: 'recurring-image-token' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/messages') {
      counter += 1;
      res.end(JSON.stringify({ message: { body: { mid: `mid.recurring.${counter}` } } }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/page') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        `<html><head><title>Fallback</title><meta property="og:title" content="Link &amp; Title"/><meta property="og:description" content="Link description"/><meta property="og:image" content="${origin}/image"/></head></html>`
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/image') {
      res.setHeader('content-type', 'image/jpeg');
      res.end(linkImage);
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 'not_found' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { server, origin, calls };
}

test('recurring slots normalize and local time is calculated in channel timezone', () => {
  assert.deepEqual(
    normalizeSlots([
      { day: 3, time: '21:00' },
      { day: 1, time: '19:00' },
      { day: 7, time: '18:00' },
      { day: 1, time: '19:00' },
      { day: 9, time: '10:00' },
      { day: 2, time: '25:00' },
    ]),
    [
      { day: 1, time: '19:00' },
      { day: 3, time: '21:00' },
      { day: 7, time: '18:00' },
    ]
  );
  const local = localDateTime(new Date('2026-12-27T11:00:00Z'), 'Asia/Krasnoyarsk');
  assert.equal(local.dateKey, '2026-12-27');
  assert.equal(local.isoWeekday, 7);
  assert.equal(local.hour, 18);
  assert.equal(local.minute, 0);
});

test('recurringTick publishes at due slot once and records message id', { skip }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-recurring-'));
  const fakeMax = await startFakeMax();
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_MESSAGES_URL: `${fakeMax.origin}/messages`,
    MAX_UPLOAD_URL: `${fakeMax.origin}/uploads?type=image`,
  });
  const storage = createMediaStorage({ config });
  await storage.ensureDirectories();
  const imagePath = path.join(mediaDirectory, 'promo.jpg');
  const png = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: { r: 40, g: 80, b: 140 } },
  })
    .jpeg({ quality: 85 })
    .toFile(imagePath);
  assert.ok(png.width === 1280);
  const ctx = { pool, config, storage };
  let id = null;
  await t.after(async () => {
    if (id) await pool.query('DELETE FROM recurring_posts WHERE id = $1', [id]).catch(() => {});
    await new Promise((resolve) => fakeMax.server.close(resolve));
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true }).catch(() => {});
  });
  const inserted = await pool.query(
    `INSERT INTO recurring_posts (title, text, media_path, media_mime, max_chat_id, timezone, slots, enabled)
     VALUES ('Stepik promo', '<b>Промо</b> https://stepik.org/a/276151', $1, 'image/jpeg', '-75951656555061', 'Asia/Krasnoyarsk', $2::jsonb, TRUE)
     RETURNING id`,
    [imagePath, JSON.stringify([{ day: 7, time: '18:00' }, { day: 1, time: '19:00' }])]
  );
  id = Number(inserted.rows[0].id);

  const wrongTime = await recurringTick(ctx, new Date('2026-12-27T10:00:00Z'));
  assert.equal(wrongTime.posted, 0);
  assert.equal(fakeMax.calls.filter((call) => call.path === '/messages').length, 0);

  const first = await recurringTick(ctx, new Date('2026-12-27T11:01:00Z'));
  assert.equal(first.posted, 1);
  assert.equal(fakeMax.calls.filter((call) => call.path === '/messages').length, 1);
  const publish = fakeMax.calls.find((call) => call.method === 'POST' && call.path === '/messages');
  assert.equal(publish.body.format, 'html');
  assert.equal(publish.body.text, '<b>Stepik promo</b>\n\n<b>Промо</b> https://stepik.org/a/276151');
  assert.equal(publish.query, '?chat_id=-75951656555061');
  assert.equal(publish.body.attachments[0].type, 'image');
  assert.equal(publish.body.attachments[0].payload.token, 'recurring-image-token');
  const saved = (await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id])).rows[0];
  assert.equal(saved.last_message_id, 'mid.recurring.1');
  assert.equal(saved.last_slot_key, '2026-12-27 18:00');
  assert.equal(saved.last_error, null);

  const second = await recurringTick(ctx, new Date('2026-12-27T11:02:00Z'));
  assert.equal(second.posted, 0);
  assert.equal(fakeMax.calls.filter((call) => call.path === '/messages').length, 1);
});

test('link preview parser and recurring caption builder use link fallback and custom overrides', () => {
  const html = `<html><head><title>Fallback</title>
    <meta content="OG Title &amp; Co" property="og:title">
    <meta name="description" content="OG description">
    <meta property="og:image" content="/cover.jpg"></head></html>`;
  const parsed = parseLinkPreview(html, 'https://example.test/page');
  assert.equal(parsed.title, 'OG Title & Co');
  assert.equal(parsed.description, 'OG description');
  assert.equal(parsed.imageUrl, 'https://example.test/cover.jpg');

  const auto = buildRecurringText({
    source_url: 'https://example.test/page',
    link_title: 'Link title',
    link_description: 'Link description',
  });
  assert.equal(auto, '<b>Link title</b>\n\nLink description\n\nhttps://example.test/page');

  const custom = buildRecurringText({
    title: 'Custom <title>',
    text: '<i>Custom</i> text already has https://example.test/page',
    link_title: 'Link title',
    link_description: 'Link description',
    source_url: 'https://example.test/page',
  });
  assert.equal(custom, '<b>Custom &lt;title&gt;</b>\n\n<i>Custom</i> text already has https://example.test/page');
});

test('recurring link placement refreshes metadata and image before publishing', { skip }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-recurring-link-'));
  const fakeMax = await startFakeMax();
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_MESSAGES_URL: `${fakeMax.origin}/messages`,
    MAX_UPLOAD_URL: `${fakeMax.origin}/uploads?type=image`,
  });
  const storage = createMediaStorage({ config });
  await storage.ensureDirectories();
  const ctx = { pool, config, storage };
  let id = null;
  await t.after(async () => {
    if (id) await pool.query('DELETE FROM recurring_posts WHERE id = $1', [id]).catch(() => {});
    await new Promise((resolve) => fakeMax.server.close(resolve));
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true }).catch(() => {});
  });
  const inserted = await pool.query(
    `INSERT INTO recurring_posts (title, text, source_url, max_chat_id, timezone, slots, enabled)
     VALUES ('', '', $1, '-75951656555061', 'Asia/Krasnoyarsk', $2::jsonb, TRUE)
     RETURNING id`,
    [`${fakeMax.origin}/page`, JSON.stringify([{ day: 7, time: '18:00' }])]
  );
  id = Number(inserted.rows[0].id);
  const result = await recurringTick(ctx, new Date('2026-12-27T11:00:00Z'));
  assert.equal(result.posted, 1);
  const publish = fakeMax.calls.find((call) => call.method === 'POST' && call.path === '/messages');
  assert.equal(
    publish.body.text,
    `<b>Link &amp; Title</b>\n\nLink description\n\n${fakeMax.origin}/page`
  );
  assert.equal(publish.body.attachments[0].type, 'image');
  const saved = (await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id])).rows[0];
  assert.equal(saved.link_title, 'Link & Title');
  assert.equal(saved.link_description, 'Link description');
  assert.equal(saved.link_image_url, `${fakeMax.origin}/image`);
  assert.ok(saved.link_fetched_at);
  assert.ok(saved.media_path);
  assert.equal(saved.media_locked, false);
  assert.equal(saved.last_message_id, 'mid.recurring.1');
});
