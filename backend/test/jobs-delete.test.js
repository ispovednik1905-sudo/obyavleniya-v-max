import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobHandlers } from '../src/jobs.js';
import { JOB_NAMES } from '../src/queue.js';

test('delete_listing job removes the MAX post and linked VK posts', async () => {
  const queries = [];
  const vkCalls = [];
  const requests = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (/SELECT target_chat_id/.test(sql)) {
        return { rows: [{ vk_group_id: '123', post_id: '99' }] };
      }
      if (/FROM vk_groups/.test(sql)) {
        return {
          rows: [
            {
              vk_group_id: '123',
              token_encrypted: 'enc-token',
              callback_secret_encrypted: null,
              confirmation_code: null,
              enabled: true,
              name: 'Community',
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(null, { status: 200 });
  };
  try {
    const handlers = createJobHandlers({
      pool,
      config: {
        botToken: 'bot-token',
        messagesUrl: 'https://max.example/messages',
      },
      secrets: { decrypt: () => 'vk-token' },
      vk: {
        async call(method, params, token) {
          vkCalls.push({ method, params, token });
          return { ok: true };
        },
      },
    });
    const result = await handlers[JOB_NAMES.deleteListing]({
      data: { listingId: 5, maxMessageId: 'mid-5' },
    });
    assert.deepEqual(result, { ok: true });
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /message_id=mid-5/);
    assert.equal(requests[0].options.method, 'DELETE');
    assert.equal(vkCalls.length, 1);
    assert.equal(vkCalls[0].method, 'wall.delete');
    assert.equal(vkCalls[0].params.owner_id, -123);
    assert.equal(vkCalls[0].params.post_id, '99');
    assert.ok(
      queries.some(
        (query) =>
          /DELETE FROM synced_messages/.test(query.sql) &&
          Array.isArray(query.params) &&
          query.params[0] === 'mid-5'
      )
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
