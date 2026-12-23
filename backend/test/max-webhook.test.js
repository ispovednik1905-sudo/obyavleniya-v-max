import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getMaxChat,
  listMaxSubscriptions,
  subscribeMaxWebhook,
} from '../src/max.js';
import {
  extractMaxChannelMutation,
  extractMaxChannelPost,
  extractMaxUpdateChat,
} from '../src/routes/max-webhook.js';

test('bot_added update exposes channel chat id', () => {
  const chat = extractMaxUpdateChat({
    update_type: 'bot_added',
    timestamp: 1797750000000,
    chat_id: -75951656555061,
    is_channel: true,
    user: { user_id: 34821685, first_name: 'Александр' },
  });
  assert.deepEqual(chat, {
    id: '-75951656555061',
    type: 'channel',
    title: null,
    updateType: 'bot_added',
  });
});

test('chat_title_changed update extracts title and chat type', () => {
  const chat = extractMaxUpdateChat({
    update_type: 'chat_title_changed',
    chat_id: 123456,
    title: 'ОБЪЯВЛЕНИЯ',
  });
  assert.equal(chat.id, '123456');
  assert.equal(chat.title, 'ОБЪЯВЛЕНИЯ');
});

test('message update falls back to recipient chat id and type', () => {
  const chat = extractMaxUpdateChat({
    update_type: 'message_created',
    message: {
      body: { mid: 'mid.1', text: 'hello' },
      recipient: { chat_id: -100500, chat_type: 'CHAT' },
    },
  });
  assert.equal(chat.id, '-100500');
  assert.equal(chat.type, 'chat');
});

test('bot_started update captures the dialog chat id from the user', () => {
  const chat = extractMaxUpdateChat({
    update_type: 'bot_started',
    user: { user_id: 34821685, first_name: 'Александр' },
  });
  assert.equal(chat.id, '34821685');
  assert.equal(chat.type, 'dialog');
});

test('updates without chat identifiers are ignored', () => {
  assert.equal(extractMaxUpdateChat(null), null);
  assert.equal(extractMaxUpdateChat({ update_type: 'bot_started' }), null);
  assert.equal(extractMaxUpdateChat({ update_type: 'bot_added', chat_id: 'abc' }), null);
});

test('message_created channel post extracts text and https images up to ten', () => {
  const post = extractMaxChannelPost({
    update_type: 'message_created',
    message: {
      recipient: { chat_id: -75951656555061, chat_type: 'channel' },
      body: {
        mid: 'mid.channel.1',
        text: 'Тумба из магазина',
        attachments: [
          { type: 'image', payload: { url: 'https://cdn.example/1.jpg', photo_id: 1 } },
          { type: 'inline_keyboard', payload: { buttons: [] } },
          { type: 'image', payload: { url: 'http://insecure.example/2.jpg' } },
        ],
      },
    },
  });
  assert.deepEqual(post, {
    chatId: '-75951656555061',
    mid: 'mid.channel.1',
    text: 'Тумба из магазина',
    images: [{ url: 'https://cdn.example/1.jpg', photoId: 1 }],
  });
});

test('VK mini-app listing posts in the channel are mirrored unless already synced', () => {
  const post = extractMaxChannelPost({
    update_type: 'message_created',
    message: {
      recipient: { chat_id: -75951656555061, chat_type: 'channel' },
      body: { mid: 'mid.vk.1', text: 'Объявление из ВКонтакте\n📌 Охранник' },
    },
  });
  assert.equal(post.mid, 'mid.vk.1');
});

test('message_edited and message_removed channel updates expose mid and chat id', () => {
  assert.deepEqual(
    extractMaxChannelMutation({
      update_type: 'message_edited',
      message: {
        recipient: { chat_id: -75951656555061, chat_type: 'channel' },
        body: { mid: 'mid.edited.1', text: 'ПРОДАНО' },
      },
    }),
    { chatId: '-75951656555061', mid: 'mid.edited.1' }
  );
  assert.deepEqual(
    extractMaxChannelMutation({
      update_type: 'message_removed',
      chat_id: -75951656555061,
      message_id: { mid: 'mid.removed.1' },
      user_id: 42,
    }),
    { chatId: '-75951656555061', mid: 'mid.removed.1' }
  );
  assert.equal(extractMaxChannelMutation({ update_type: 'message_created' }), null);
  assert.equal(
    extractMaxChannelMutation({
      update_type: 'message_edited',
      message: { recipient: { chat_id: 42, chat_type: 'dialog' }, body: { text: 'x' } },
    }),
    null
  );
});

test('non-channel updates are not treated as channel posts', () => {
  assert.equal(extractMaxChannelPost({ update_type: 'bot_started' }), null);
  assert.equal(
    extractMaxChannelPost({
      update_type: 'message_created',
      message: { recipient: { user_id: 42, chat_type: 'dialog' }, body: { mid: 'mid.1', text: 'hi' } },
    }),
    null
  );
});

test('MAX API helpers call expected endpoints and parse responses', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/chats/')) {
      return new Response(
        JSON.stringify({ chat_id: -1, type: 'channel', status: 'active', title: 'ОБЪЯВЛЕНИЯ' }),
        { status: 200 }
      );
    }
    if (options?.method === 'POST') {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        subscriptions: [
          {
            url: 'https://other.example/webhook',
            update_types: ['bot_added'],
          },
        ],
      }),
      { status: 200 }
    );
  };

  const info = await getMaxChat(-1, 'token', 'https://max.example/messages', { fetchImpl });
  assert.equal(info.title, 'ОБЪЯВЛЕНИЯ');
  assert.equal(info.type, 'channel');

  const subscriptions = await listMaxSubscriptions('token', 'https://max.example/messages', {
    fetchImpl,
  });
  assert.deepEqual(subscriptions, [
    { url: 'https://other.example/webhook', updateTypes: ['bot_added'] },
  ]);

  await subscribeMaxWebhook(
    'token',
    'https://max.example/messages',
    { url: 'https://app.example/api/max/webhook', secret: 'secret-123' },
    { fetchImpl }
  );

  assert.match(requests[0].url, /^https:\/\/max\.example\/chats\/-1$/);
  assert.equal(requests[0].options.headers.Authorization, 'token');
  assert.match(requests[1].url, /^https:\/\/max\.example\/subscriptions$/);
  const postBody = JSON.parse(requests[2].options.body);
  assert.equal(postBody.url, 'https://app.example/api/max/webhook');
  assert.equal(postBody.secret, 'secret-123');
  assert.ok(postBody.update_types.includes('bot_added'));
  assert.ok(postBody.update_types.includes('message_created'));
});
