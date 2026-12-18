import test from 'node:test';
import assert from 'node:assert/strict';
import { callVk, matchesHashtag, syncListingToVk, syncVkPostToMax, uploadPhotoToVk } from '../src/sync-platforms.js';
import { createTargetRateLimiter } from '../src/rate-limiter.js';
import { initializeSyncQueue } from '../src/sync-queue.js';

const config = {
  vkAccessToken: 'test-token',
  vkApiVersion: '5.199',
};

test('hashtag matching is case-insensitive and requires a complete hashtag', () => {
  assert.equal(matchesHashtag('Продам #объявление сегодня', '#объявление'), true);
  assert.equal(matchesHashtag('Продам #ОБЪЯВЛЕНИЕ!', '#объявление'), true);
  assert.equal(matchesHashtag('Важно: #объявление)', '#объявление'), true);
  assert.equal(matchesHashtag('Продам #объявление123', '#объявление'), false);
  assert.equal(matchesHashtag('Продам #необъявление', '#объявление'), false);
  assert.equal(matchesHashtag('Продамx#объявление', '#объявление'), false);
});

test('VK API adapter reports rate-limit errors with HTTP-equivalent status', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    error: { error_code: 6, error_msg: 'Too many requests per second' },
  }), { status: 200 });

  await assert.rejects(
    callVk('wall.post', { owner_id: -1 }, config, fetchImpl),
    (error) => error.status === 429 && error.message.includes('Too many requests')
  );
});

test('outgoing publications respect VK-global and MAX-per-chat rate limits', async () => {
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
  await limit('max', 'chat-a');
  await Promise.all([limit('max', 'chat-a'), limit('max', 'chat-a')]);
  await limit('max', 'chat-b');

  assert.deepEqual(waits, [1000, 500, 500]);
});

test('VK wall photo upload follows get-server, upload and save flow', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/photos.getWallUploadServer')) {
      return new Response(JSON.stringify({ response: { upload_url: 'https://upload.example/image' } }), { status: 200 });
    }
    if (String(url) === 'https://upload.example/image') {
      return new Response(JSON.stringify({ server: 3, photo: '[]', hash: 'hash-value' }), { status: 200 });
    }
    if (String(url).includes('/photos.saveWallPhoto')) {
      return new Response(JSON.stringify({ response: [{ owner_id: -123, id: 456 }] }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const attachment = await uploadPhotoToVk(
    Buffer.from('fake image'),
    'image/jpeg',
    'photo.jpg',
    123,
    config,
    fetchImpl
  );

  assert.equal(attachment, 'photo-123_456');
  assert.equal(calls.length, 3);
  const getServerParams = new URLSearchParams(calls[0].options.body);
  assert.equal(getServerParams.get('group_id'), '123');
  const saveParams = new URLSearchParams(calls[2].options.body);
  assert.equal(saveParams.get('hash'), 'hash-value');
});

test('MAX-to-VK retry reuses an existing synced post instead of publishing twice', async () => {
  let queries = 0;
  const pool = {
    async query() {
      queries += 1;
      if (queries === 1) {
        return { rows: [{ id: '18', max_message_id: 'max-mid-18', media: [] }] };
      }
      return { rows: [{ target_message_id: 'vk-post-99' }] };
    },
  };
  const result = await syncListingToVk(18, { vk_group_id: '123' }, pool, {});
  assert.equal(result.duplicate, true);
  assert.equal(result.targetId, 'vk-post-99');
  assert.equal(queries, 2);
});

test('VK-to-MAX retry reuses an existing synced message instead of sending twice', async () => {
  const pool = {
    async query() {
      return { rows: [{ target_message_id: 'max-mid-100' }] };
    },
  };
  const result = await syncVkPostToMax({ id: 44, text: '#объявление' }, { max_chat_id: '321' }, pool, {});
  assert.equal(result.duplicate, true);
  assert.equal(result.targetId, 'max-mid-100');
});

test('sync worker refuses to start without platform credentials', async () => {
  await assert.rejects(
    initializeSyncQueue({}, {
      syncEnabled: true,
      redisUrl: 'redis://127.0.0.1:6379',
      adminToken: 'admin',
      botToken: '',
      publishChatId: '',
      maxAlertChatId: '',
      vkAccessToken: '',
      vkCallbackSecret: '',
      vkConfirmationCode: '',
    }),
    /MAX_BOT_TOKEN, PUBLISH_CHAT_ID, MAX_ALERT_CHAT_ID, VK_ACCESS_TOKEN/
  );
});
