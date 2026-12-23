import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobHandlers } from '../src/jobs.js';
import { JOB_NAMES } from '../src/queue.js';

test('poll_max_channel enqueues new channel posts and skips synced/VK-origin ones', async () => {
  const added = [];
  const pool = {
    async query(sql, params) {
      const ids = Array.isArray(params?.[0]) ? params[0] : [];
      if (/FROM app_settings/.test(sql)) return { rows: [] };
      if (/FROM listings/.test(sql)) {
        return { rows: ids.includes('mid.known') ? [{ max_message_id: 'mid.known' }] : [] };
      }
      if (/FROM synced_messages/.test(sql)) {
        return { rows: ids.includes('mid.synced') ? [{ mid: 'mid.synced' }] : [] };
      }
      return { rows: [] };
    },
  };
  const queue = {
    async add(name, data, options) {
      added.push({ name, data, options });
      return { id: options.jobId };
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        messages: [
          {
            timestamp: Date.now(),
            body: {
              mid: 'mid.new',
              text: 'Новый пост',
              attachments: [
                { type: 'image', payload: { url: 'https://cdn.example/1.jpg', photo_id: 1 } },
              ],
            },
          },
          { body: { mid: 'mid.known', text: 'Своё объявление' } },
          { body: { mid: 'mid.synced', text: 'Уже синхронизировано' } },
          { body: { mid: 'mid.vk', text: 'Объявление из ВКонтакте\nтекст' } },
        ],
      }),
      { status: 200 }
    );
  try {
    const handlers = createJobHandlers({
      pool,
      config: {
        botToken: 'bot-token',
        messagesUrl: 'https://max.example/messages',
        publishChatId: '-100',
      },
      queue,
    });
    const result = await handlers[JOB_NAMES.pollMaxChannel]({ data: {} });
    assert.equal(result.enqueued, 2);
    assert.equal(added.length, 2);
    assert.equal(added[0].name, JOB_NAMES.maxChannelToVk);
    assert.equal(added[0].data.mid, 'mid.new');
    assert.equal(added[0].data.text, 'Новый пост');
    assert.deepEqual(added[0].data.images, [{ url: 'https://cdn.example/1.jpg', photoId: '1' }]);
    assert.equal(added[1].data.mid, 'mid.vk');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
