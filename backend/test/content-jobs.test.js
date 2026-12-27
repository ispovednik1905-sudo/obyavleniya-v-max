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
import {
  publishPostNow,
  runContentGenerate,
  runContentPlan,
  runContentRegenerateImage,
} from '../src/content/service.js';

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
  let messageCounter = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const bodyBuffer = await readBody(req);
    const text = bodyBuffer.toString('utf8');
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    calls.push({ method: req.method, path: url.pathname, query: url.search, body, bytes: bodyBuffer.length });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'POST' && url.pathname === '/uploads') {
      res.end(JSON.stringify({ url: `${origin}/upload-file` }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/upload-file') {
      res.end(JSON.stringify({ token: 'image-token' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/messages') {
      messageCounter += 1;
      res.end(JSON.stringify({ message: { body: { mid: `mid.test.${messageCounter}` } } }));
      return;
    }
    if (req.method === 'DELETE' && url.pathname === '/messages') {
      res.end(JSON.stringify({ success: true }));
      return;
    }
    if (req.method === 'PUT' && /^\/chats\/[^/]+\/pin$/.test(url.pathname)) {
      res.end(JSON.stringify({ success: true }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 'not_found' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  return { server, origin, calls };
}

test('content jobs: plan, generate, publish, pin and republish', { skip }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-content-jobs-'));
  const fakeMax = await startFakeMax();
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_MESSAGES_URL: `${fakeMax.origin}/messages`,
    MAX_UPLOAD_URL: `${fakeMax.origin}/uploads?type=image`,
  });
  const storage = createMediaStorage({ config });
  await storage.ensureDirectories();
  const png = await sharp({
    create: { width: 1024, height: 1536, channels: 3, background: { r: 20, g: 40, b: 80 } },
  })
    .png()
    .toBuffer();
  const imageCalls = [];
  const plusvibe = {
    configured: true,
    async chatJson({ messages }) {
      if (messages?.[0]?.content === 'PLAN') {
        const count = Number(/COUNT (\d+)/.exec(messages?.[1]?.content || '')?.[1] || 1);
        return {
          obj: {
            topics: Array.from({ length: count }, (_, index) => ({
              topic: `Topic ${index + 1}`,
              ctype: index === 0 ? 'scheme' : index === 1 ? 'post' : 'screenshot',
            })),
          },
          usage: { prompt_tokens: 10, completion_tokens: 5 },
          costRub: 0.05,
        };
      }
      return {
        obj: { title: 'Generated title', text: 'А'.repeat(520), image_prompt: 'art prompt' },
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        costRub: 0.1,
      };
    },
    async generateImage(args) {
      imageCalls.push(args);
      return { buffer: png, mimeType: 'image/png', costRub: 1.5 };
    },
  };
  const ctx = { pool, config, storage, plusvibe, queue: null };
  let channelId = null;

  await t.after(async () => {
    if (channelId) {
      await pool.query('DELETE FROM content_usage WHERE channel_id = $1', [channelId]).catch(() => {});
      await pool.query('DELETE FROM content_channels WHERE id = $1', [channelId]).catch(() => {});
    }
    await new Promise((resolve) => fakeMax.server.close(resolve));
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true }).catch(() => {});
  });

  const inserted = await pool.query(
    `INSERT INTO content_channels
       (title, max_chat_id, link, enabled, timezone, schedule_days, schedule_times,
        posts_per_month, daily_cap, image_size, plan_system_prompt, plan_user_template,
        post_system_prompt, post_user_template, manifest_note, image_style_prompt,
        image_prompt_template, retry_delays, max_attempts, video_posts_per_day)
     VALUES ('Job test channel', '-999000222', 'https://max.ru/test', TRUE, 'Asia/Krasnoyarsk',
             ARRAY[1,2,3,4,5,6,7]::SMALLINT[], ARRAY['10:00']::TEXT[],
             3, 1, '1024x1536', 'PLAN', 'COUNT {{count}}', 'POST', 'POST {{topic}}', 'manifest',
             'style', '{{style}} {{topic}} {{image_prompt}}', '0,0', 2, 0)
     RETURNING id`
  );
  channelId = Number(inserted.rows[0].id);

  const plan = await runContentPlan(ctx, { channelId, month: '2099-02' });
  assert.equal(plan.created, 3);
  const postsResult = await pool.query(
    'SELECT * FROM content_posts WHERE channel_id = $1 ORDER BY publish_at ASC',
    [channelId]
  );
  assert.equal(postsResult.rows.length, 3);
  const [first, , third] = postsResult.rows;
  assert.equal(first.is_manifest, true);
  assert.equal(first.ctype, 'post');
  assert.equal(first.status, 'planned');
  assert.equal(third.ctype, 'screenshot');

  const generated = await runContentGenerate(ctx, { postId: Number(first.id) });
  assert.equal(generated.ok, true);
  const readyPost = (await pool.query('SELECT * FROM content_posts WHERE id = $1', [first.id])).rows[0];
  assert.equal(readyPost.status, 'ready');
  assert.equal(readyPost.text, 'А'.repeat(520));
  assert.equal(readyPost.title, 'Generated title');
  assert.ok(readyPost.media_path);
  await fs.access(readyPost.media_path);
  assert.equal(Number(readyPost.media_width), 1024);
  assert.equal(Number(readyPost.media_height), 1536);
  assert.match(readyPost.image_prompt, /art prompt/);
  assert.equal(imageCalls[0].referenceImages.length, 4);
  assert.equal(imageCalls[0].size, '1024x1536');

  const published = await publishPostNow(ctx, Number(first.id));
  assert.equal(published.ok, true);
  const sentPost = (await pool.query('SELECT * FROM content_posts WHERE id = $1', [first.id])).rows[0];
  assert.equal(sentPost.status, 'sent');
  assert.equal(sentPost.max_message_id, 'mid.test.1');
  assert.equal(sentPost.pinned, true);
  const firstPublishCall = fakeMax.calls.find((call) => call.method === 'POST' && call.path === '/messages');
  assert.equal(firstPublishCall.body.text, `📌 <b>Generated title</b>\n\n${'А'.repeat(520)}`);
  assert.equal(firstPublishCall.body.format, 'html');
  assert.ok(firstPublishCall.query.includes('chat_id=-999000222'));
  assert.ok(fakeMax.calls.some((call) => call.method === 'POST' && call.path === '/uploads'));
  const pinCall = fakeMax.calls.find((call) => call.method === 'PUT' && call.path.endsWith('/pin'));
  assert.equal(pinCall.body.message_id, 'mid.test.1');
  assert.equal(pinCall.body.notify, false);

  const republished = await publishPostNow(ctx, Number(first.id), { republish: true });
  assert.equal(republished.ok, true);
  assert.ok(
    fakeMax.calls.some(
      (call) => call.method === 'DELETE' && call.path === '/messages' && call.query.includes('mid.test.1')
    )
  );
  const reposted = (await pool.query('SELECT * FROM content_posts WHERE id = $1', [first.id])).rows[0];
  assert.equal(reposted.max_message_id, 'mid.test.2');

  const imageBefore = imageCalls.length;
  const regeneratedImage = await runContentRegenerateImage(ctx, { postId: Number(first.id) });
  assert.equal(regeneratedImage.ok, true);
  assert.equal(imageCalls.length, imageBefore + 1);
  assert.equal(imageCalls.at(-1).referenceImages.length, 4);
  assert.equal(imageCalls.at(-1).prompt.includes('art prompt'), true);
  const imageReposted = (await pool.query('SELECT * FROM content_posts WHERE id = $1', [first.id])).rows[0];
  assert.equal(imageReposted.text, 'А'.repeat(520));
  assert.equal(imageReposted.status, 'sent');
  assert.notEqual(imageReposted.max_message_id, 'mid.test.2');
  assert.equal(imageReposted.pinned, true);
  assert.ok(Number(imageReposted.version) >= 2);

  const imageBeforeScreenshot = imageCalls.length;
  const screenshotGenerated = await runContentGenerate(ctx, { postId: Number(third.id) });
  assert.equal(screenshotGenerated.ok, true);
  assert.ok(imageCalls.length > imageBeforeScreenshot);
  const screenshotReady = (await pool.query('SELECT * FROM content_posts WHERE id = $1', [third.id])).rows[0];
  assert.equal(screenshotReady.status, 'ready');
  assert.ok(screenshotReady.media_path);
  const uploadsBefore = fakeMax.calls.filter((call) => call.path === '/uploads').length;
  const screenshotPublished = await publishPostNow(ctx, Number(third.id));
  assert.equal(screenshotPublished.ok, true);
  const uploadsAfter = fakeMax.calls.filter((call) => call.path === '/uploads').length;
  assert.equal(uploadsAfter, uploadsBefore + 1);
  const screenshotMessage = fakeMax.calls
    .filter((call) => call.method === 'POST' && call.path === '/messages')
    .at(-1);
  assert.equal(screenshotMessage.body.attachments.length, 1);
  assert.match(screenshotMessage.body.text, /^📌 <b>Generated title<\/b>\n\n/);

  const usage = await pool.query('SELECT kind, COUNT(*)::int AS count FROM content_usage WHERE channel_id = $1 GROUP BY kind', [
    channelId,
  ]);
  const usageMap = Object.fromEntries(usage.rows.map((row) => [row.kind, row.count]));
  assert.equal(usageMap.plan, 1);
  assert.ok(usageMap.text >= 2);
  assert.ok(usageMap.image >= 1);
});

test('content jobs: art direction, web research, vision QA retry and image metadata', { skip }, async (t) => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'obyavleniya-content-diversity-'));
  const config = testConfig({
    DATABASE_URL: databaseUrl,
    MEDIA_DIRECTORY: mediaDirectory,
    MAX_MESSAGES_URL: 'https://platform.example/messages',
    MAX_UPLOAD_URL: 'https://platform.example/uploads?type=image',
    PLUSVIBE_VISION_MODEL: 'google/gemini-3.1-flash-lite',
  });
  const storage = createMediaStorage({ config });
  await storage.ensureDirectories();
  const cover = await sharp({
    create: { width: 1408, height: 768, channels: 3, background: { r: 160, g: 90, b: 40 } },
  })
    .png()
    .toBuffer();
  const calls = {
    chat: [],
    image: [],
    search: [],
    vision: [],
  };
  const plusvibe = {
    configured: true,
    async searchWeb(query) {
      calls.search.push(query);
      return {
        results: [
          { title: 'Trend 1', url: 'https://example.test/1', snippet: 'Snippet 1' },
          { title: 'Trend 2', url: 'https://example.test/2', snippet: 'Snippet 2' },
        ],
        costRub: 0.13,
      };
    },
    async chatJson({ messages }) {
      calls.chat.push(messages[0]?.content);
      if (messages[0]?.content === 'ART') {
        return {
          obj: {
            subject: 'Команда обсуждает агента',
            people_count: 2,
            people: ['мужчина 35 лет, инженер', 'девочка 9 лет'],
            scene: 'офис',
            palette: 'тёплая терракотовая',
            dominant_colors: ['#b05a28', '#f2d0a4'],
            text_on_image: 'Пять приёмов для агента',
            prompt: 'ART PROMPT: мужчина и девочка в офисе',
          },
          usage: { prompt_tokens: 100, completion_tokens: 80 },
          costRub: 0.02,
        };
      }
      return {
        obj: { title: 'Generated title', text: 'Б'.repeat(520), image_prompt: 'art hint' },
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        costRub: 0.01,
      };
    },
    async generateImage(args) {
      calls.image.push(args);
      return { buffer: cover, mimeType: 'image/png', costRub: 2.1 };
    },
    async visionJson(args) {
      calls.vision.push(args);
      const index = calls.vision.length;
      if (index === 1) {
        return {
          obj: { matches: false, issues: ['не тот типаж людей'], people_count: 1 },
          usage: { prompt_tokens: 50, completion_tokens: 20 },
          costRub: 0.01,
        };
      }
      return {
        obj: {
          matches: true,
          issues: [],
          people_count: 2,
          text_detected: true,
          text_readable: true,
          text_content: 'Пять приёмов для агента',
        },
        usage: { prompt_tokens: 50, completion_tokens: 20 },
        costRub: 0.01,
      };
    },
  };
  const ctx = { pool, config, storage, plusvibe, queue: null };
  let channelId = null;

  await t.after(async () => {
    if (channelId) {
      await pool.query('DELETE FROM content_usage WHERE channel_id = $1', [channelId]).catch(() => {});
      await pool.query('DELETE FROM content_channels WHERE id = $1', [channelId]).catch(() => {});
    }
    await pool.end();
    await fs.rm(mediaDirectory, { recursive: true, force: true }).catch(() => {});
  });

  const inserted = await pool.query(
    `INSERT INTO content_channels
       (title, max_chat_id, link, enabled, timezone, schedule_days, schedule_times,
        posts_per_month, daily_cap, image_size, use_fewshot, web_analysis_enabled,
        audience_profile, search_query_template, art_director_system_prompt,
        art_director_user_template, post_system_prompt, post_user_template,
        image_style_prompt, image_prompt_template, image_prompt_suffix,
        image_text_template, image_no_text_template, vision_check_prompt,
        image_correction_template, palette_correction_prompt, retry_delays, max_attempts)
     VALUES ('Diversity channel', '-999000333', 'https://max.ru/diversity', TRUE, 'Asia/Krasnoyarsk',
             ARRAY[1,2,3,4,5,6,7]::SMALLINT[], ARRAY['10:00']::TEXT[],
             10, 1, '1792x1024', TRUE, TRUE,
             'Test audience profile', 'Q {{topic}}', 'ART',
             'ARTUSER {{topic}} {{title}} {{text}} {{audience_profile}} {{web_research}} {{history}} {{image_size}} {{image_hint}}',
             'POST', 'POST {{topic}}',
             'STYLE', 'TEMPLATE {{style}} {{topic}} {{image_prompt}}', 'SUFFIX {{style}}',
             'TEXT {{text}}', 'NOTEXT', 'VISION {{expected}}',
             'FIX {{issues}}', 'PALETTE_FIX', '60,300', 2)
     RETURNING id`
  );
  channelId = Number(inserted.rows[0].id);
  const postResult = await pool.query(
    `INSERT INTO content_posts (channel_id, month, publish_at, topic, ctype, status, text, version)
     VALUES ($1, '2099-04', NOW() + INTERVAL '2 days', 'Тема про агентов', 'post', 'planned', '', 1)
     RETURNING id`,
    [channelId]
  );
  const postId = Number(postResult.rows[0].id);

  const generated = await runContentGenerate(ctx, { postId });
  assert.equal(generated.ok, true);
  assert.equal(calls.search.length, 1);
  assert.match(calls.search[0], /Q Тема про агентов/);
  assert.equal(calls.image.length, 2);
  assert.equal(calls.image[0].size, '1792x1024');
  assert.equal(calls.image[0].referenceImages.length, 4);
  assert.match(calls.image[0].prompt, /ART PROMPT/);
  assert.match(calls.image[0].prompt, /TEXT Пять приёмов для агента/);
  assert.match(calls.image[0].prompt, /SUFFIX STYLE/);
  assert.match(calls.image[1].prompt, /FIX не тот типаж людей/);
  assert.equal(calls.vision.length, 2);
  assert.match(calls.vision[0].prompt, /VISION /);
  assert.match(calls.vision[0].prompt, /"people_count":2/);
  assert.equal(calls.vision[0].model, 'google/gemini-3.1-flash-lite');
  assert.equal(calls.chat.filter((content) => content === 'ART').length, 1);

  const saved = (await pool.query('SELECT * FROM content_posts WHERE id = $1', [postId])).rows[0];
  assert.equal(saved.status, 'ready');
  assert.equal(saved.text, 'Б'.repeat(520));
  assert.equal(saved.image_text, 'Пять приёмов для агента');
  assert.equal(saved.image_meta.art.peopleCount, 2);
  assert.deepEqual(saved.image_meta.art.people, ['мужчина 35 лет, инженер', 'девочка 9 лет']);
  assert.equal(saved.image_meta.art.textOnImage, 'Пять приёмов для агента');
  assert.equal(saved.image_meta.vision.matches, true);
  assert.equal(saved.image_meta.attempts, 2);
  assert.equal(saved.media_width, 1408);
  assert.equal(saved.media_height, 768);
  assert.ok(Array.isArray(saved.image_meta.colorMean));

  const research = await pool.query('SELECT * FROM content_research WHERE channel_id = $1', [channelId]);
  assert.equal(research.rows.length, 1);
  assert.match(research.rows[0].summary, /Trend 1/);

  const usage = await pool.query(
    'SELECT kind, COUNT(*)::int AS count FROM content_usage WHERE channel_id = $1 GROUP BY kind',
    [channelId]
  );
  const usageMap = Object.fromEntries(usage.rows.map((row) => [row.kind, row.count]));
  assert.equal(usageMap.search, 1);
  assert.equal(usageMap.vision, 2);
  assert.equal(usageMap.image, 2);
  assert.ok(usageMap.text >= 2);
});
