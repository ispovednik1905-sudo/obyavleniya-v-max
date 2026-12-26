import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobHandlers } from '../src/jobs.js';
import { JOB_NAMES } from '../src/queue.js';
import { extractMirroredMessage } from '../src/channel-mirror.js';

const MAX_SELLER_BUTTON = {
  type: 'inline_keyboard',
  payload: { buttons: [[{ type: 'open_app', payload: 'user_13117623' }]] },
};

test('extractMirroredMessage adds a working MAX seller profile link to VK text', () => {
  const content = extractMirroredMessage(
    {
      body: {
        mid: 'mid.seller',
        text: 'Квартира\n💰 Цена: 1 ₽\n👤 Продавец: Светлана\nВозрастная маркировка: 0+',
        attachments: [MAX_SELLER_BUTTON],
      },
    },
    { botUsername: 'se13307714_bot' }
  );
  assert.ok(content);
  assert.match(
    content.text,
    /👤 Продавец: Светлана \(https:\/\/max\.ru\/se13307714_bot\?startapp=user_13117623\)/
  );
});

test('extractMirroredMessage keeps an existing embedded seller link', () => {
  const telegramUrl = 'https://t.me/listingshubbot/listingshubbot?startapp=user_6567169969';
  const content = extractMirroredMessage(
    {
      body: {
        mid: 'mid.tg',
        text: `Объявление\n👤 Продавец: Александр (${telegramUrl})`,
        attachments: [MAX_SELLER_BUTTON],
      },
    },
    { botUsername: 'se13307714_bot' }
  );
  assert.ok(content);
  assert.match(content.text, /👤 Продавец: Александр \(https:\/\/t\.me\/listingshubbot\/listingshubbot\?startapp=user_6567169969\)/);
  assert.equal(content.text.includes('https://max.ru/se13307714_bot'), false);
});

test('extractMirroredMessage replaces a broken numeric max.ru/u link with the profile deep link', () => {
  const content = extractMirroredMessage(
    {
      body: {
        mid: 'mid.legacy',
        text: 'Объявление\n👤 Продавец: Светлана (https://max.ru/u/13117623)',
        attachments: [MAX_SELLER_BUTTON],
      },
    },
    { botUsername: 'se13307714_bot' }
  );
  assert.ok(content);
  assert.equal(
    content.text,
    'Объявление\n👤 Продавец: Светлана (https://max.ru/se13307714_bot?startapp=user_13117623)'
  );
});

function createMirrorCtx({
  vkCalls,
  queries,
  messageText,
  sourceHash = 'old-hash',
  attachments = [],
  vkItem = null,
}) {
  let syncedRow = {
    id: '7',
    source_message_id: 'mid.1',
    source_chat_id: '-100',
    target_chat_id: '240920529',
    target_message_id: '18',
    source_hash: sourceHash,
  };
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (/SELECT id, source_message_id/.test(sql)) return { rows: [syncedRow] };
      if (/FROM sync_rules/.test(sql)) {
        return { rows: [{ id: 1, vk_group_id: 240920529, max_chat_id: '-100' }] };
      }
      if (/FROM vk_groups/.test(sql)) {
        return {
          rows: [
            {
              vk_group_id: 240920529,
              token_encrypted: 'enc-token',
              post_token_encrypted: 'enc-post-token',
              enabled: true,
              name: 'Community',
            },
          ],
        };
      }
      if (/UPDATE synced_messages/.test(sql)) {
        syncedRow = { ...syncedRow, target_message_id: params[0], source_hash: params[1] };
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const ctx = {
    pool,
    config: {
      botToken: 'bot-token',
      messagesUrl: 'https://max.example/messages',
      publishChatId: '-100',
    },
    secrets: {
      decrypt: (value) =>
        ({ 'enc-token': 'user-token', 'enc-post-token': 'post-token' })[value] || null,
    },
    vk: {
      async call(method, params, token) {
        vkCalls.push({ method, params, token });
        if (method === 'wall.post') return { post_id: 777 };
        if (method === 'wall.delete') return { ok: true };
        return { items: vkItem ? [vkItem] : [] };
      },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        recipient: { chat_id: -100, chat_type: 'channel' },
        body: { mid: 'mid.1', text: messageText, attachments },
      }),
      { status: 200 }
    );
  return {
    ctx,
    getRow: () => syncedRow,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

test('max_message_sync replaces the VK post when MAX text is edited (sold/restored)', async () => {
  const vkCalls = [];
  const queries = [];
  const harness = createMirrorCtx({
    vkCalls,
    queries,
    messageText: 'ПРОДАНО\n\nЛада',
    vkItem: { id: 18, text: 'Лада', attachments: [] },
  });
  try {
    const handlers = createJobHandlers(harness.ctx);
    const result = await handlers[JOB_NAMES.maxMessageSync]({
      data: { chatId: '-100', mid: 'mid.1' },
    });
    assert.deepEqual(result, { updated: 1, created: 0, unchanged: 0 });
    const post = vkCalls.find((call) => call.method === 'wall.post');
    assert.ok(post);
    assert.equal(post.params.message, 'ПРОДАНО\n\nЛада');
    assert.equal(post.params.owner_id, -240920529);
    assert.equal(post.token, 'post-token');
    const del = vkCalls.find((call) => call.method === 'wall.delete');
    assert.ok(del);
    assert.equal(del.params.post_id, '18');
    assert.equal(del.token, 'user-token');
    assert.equal(vkCalls.indexOf(post) < vkCalls.indexOf(del), true);
    assert.equal(harness.getRow().target_message_id, '777');
    assert.notEqual(harness.getRow().source_hash, 'old-hash');
  } finally {
    harness.restore();
  }
});

test('max_message_sync skips VK calls when the MAX snapshot hash is unchanged', async () => {
  const vkCalls = [];
  const queries = [];
  let messageText = 'Без изменений';
  const harness = createMirrorCtx({ vkCalls, queries, messageText });
  const { hashMirroredContent } = await import('../src/channel-mirror.js');
  harness.getRow().source_hash = hashMirroredContent(messageText, []);
  try {
    const handlers = createJobHandlers(harness.ctx);
    const result = await handlers[JOB_NAMES.maxMessageSync]({
      data: { chatId: '-100', mid: 'mid.1' },
    });
    assert.deepEqual(result, { updated: 0, created: 0, unchanged: 1 });
    assert.equal(vkCalls.length, 0);
  } finally {
    harness.restore();
  }
});

test('max_message_sync treats VK non-breaking spaces as equal and backfills the hash', async () => {
  const vkCalls = [];
  const queries = [];
  const harness = createMirrorCtx({
    vkCalls,
    queries,
    messageText: 'Цена 1\u00A0000 ₽',
    sourceHash: null,
    attachments: [{ type: 'image', payload: { url: 'https://cdn.example/1.jpg' } }],
    vkItem: {
      id: 18,
      text: 'Цена 1 000 ₽',
      attachments: [{ type: 'photo', photo: { owner_id: -240920529, id: 55 } }],
    },
  });
  try {
    const handlers = createJobHandlers(harness.ctx);
    const result = await handlers[JOB_NAMES.maxMessageSync]({
      data: { chatId: '-100', mid: 'mid.1' },
    });
    assert.deepEqual(result, { updated: 0, created: 0, unchanged: 1 });
    assert.equal(vkCalls.some((call) => call.method === 'wall.post'), false);
    assert.ok(
      queries.some(
        (query) =>
          /UPDATE synced_messages SET source_hash/.test(query.sql) && query.params[1] === '7'
      )
    );
  } finally {
    harness.restore();
  }
});

test('reconcile_mirror updates the VK post when its text differs from MAX', async () => {
  const vkCalls = [];
  const queries = [];
  const rows = [
    {
      id: '7',
      source_message_id: 'mid.1',
      target_chat_id: '240920529',
      target_message_id: '18',
      source_hash: null,
    },
  ];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (/FROM app_settings/.test(sql)) return { rows: [] };
      if (/SELECT id, source_message_id, target_chat_id/.test(sql)) return { rows };
      if (/FROM vk_groups/.test(sql)) {
        return {
          rows: [
            {
              vk_group_id: 240920529,
              token_encrypted: 'enc-token',
              post_token_encrypted: 'enc-post-token',
              enabled: true,
              name: 'Community',
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const ctx = {
    pool,
    config: {
      botToken: 'bot-token',
      messagesUrl: 'https://max.example/messages',
      publishChatId: '-100',
    },
    secrets: {
      decrypt: (value) =>
        ({ 'enc-token': 'user-token', 'enc-post-token': 'post-token' })[value] || null,
    },
    vk: {
      async call(method, params, token) {
        vkCalls.push({ method, params, token });
        if (method === 'wall.getById') {
          return {
            items: [{ id: 18, text: 'Лада\n\nТестовое сообщение', attachments: [] }],
          };
        }
        if (method === 'wall.post') return { post_id: 888 };
        if (method === 'wall.delete') return { ok: true };
        return {};
      },
    },
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        recipient: { chat_id: -100, chat_type: 'channel' },
        body: { mid: 'mid.1', text: 'ПРОДАНО\n\nЛада\n\nТестовое сообщение', attachments: [] },
      }),
      { status: 200 }
    );
  try {
    const handlers = createJobHandlers(ctx);
    const result = await handlers[JOB_NAMES.reconcileMirror]({ data: {} });
    assert.equal(result.updatedVk, 1);
    const post = vkCalls.find((call) => call.method === 'wall.post');
    assert.ok(post);
    assert.match(post.params.message, /^ПРОДАНО\n\nЛада/);
    assert.equal(vkCalls.some((call) => call.method === 'wall.delete' && call.params.post_id === '18'), true);
    assert.ok(
      queries.some(
        (query) =>
          /UPDATE synced_messages/.test(query.sql) &&
          query.params[0] === '888' &&
          typeof query.params[1] === 'string' &&
          query.params[1].length === 64
      )
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
