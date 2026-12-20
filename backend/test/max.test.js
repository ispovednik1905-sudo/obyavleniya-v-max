import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TEXT_LIMIT,
  buildListingAttachments,
  escapeMarkdown,
  publishMaxMessage,
  uploadImage,
} from '../src/max.js';

const noLimiter = async () => {};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('publishMaxMessage sends chat_id in the query and markdown format in the body', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return jsonResponse({ message: { mid: 'mid-1' } });
  };

  const result = await publishMaxMessage(
    { chatId: '123', text: 'hello', attachments: [] },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter }
  );

  assert.equal(result.mid, 'mid-1');
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('chat_id'), '123');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.chat_id, undefined);
  assert.equal(body.format, 'markdown');
  assert.equal(body.text, 'hello');
});

test('publishMaxMessage reads the message id from message.body.mid', async () => {
  const fetchImpl = async () =>
    jsonResponse({
      message: {
        recipient: { chat_id: -75951656555061, chat_type: 'channel' },
        body: { mid: 'mid.body.1', seq: 1, text: 'hello' },
      },
    });

  const result = await publishMaxMessage(
    { chatId: '-75951656555061', text: 'hello' },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter }
  );
  assert.equal(result.mid, 'mid.body.1');
});

test('publishMaxMessage retries attachment.not.ready responses', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) return jsonResponse({ code: 'attachment.not.ready' }, 400);
    return jsonResponse({ message: { mid: 'mid-2' } });
  };

  const result = await publishMaxMessage(
    { chatId: '1', text: 'text' },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter, retryDelays: [0] }
  );
  assert.equal(result.mid, 'mid-2');
  assert.equal(attempts, 2);
});

test('message text above the MAX limit is rejected before sending', async () => {
  await assert.rejects(
    publishMaxMessage(
      { chatId: '1', text: 'x'.repeat(MAX_TEXT_LIMIT + 1) },
      'token',
      'https://platform.example/messages',
      { limiter: noLimiter }
    ),
    /exceeds/
  );
});

test('up to ten images are attached in order together with the keyboard', () => {
  const tokens = Array.from({ length: 10 }, (_, index) => `token-${index}`);
  const attachments = buildListingAttachments({ imageTokens: tokens, botUsername: '@bot', sellerId: '42' });
  assert.equal(attachments.length, 11);
  assert.deepEqual(
    attachments.slice(0, 10).map((item) => item.payload.token),
    tokens
  );
  const keyboard = attachments[10];
  const [profileButton, createButton] = keyboard.payload.buttons[0];
  assert.equal(profileButton.type, 'open_app');
  assert.equal(profileButton.web_app, '@bot');
  assert.equal(profileButton.payload, 'user_42');
  assert.equal(createButton.payload, undefined);
});

test('markdown special characters in user fields are escaped', () => {
  assert.equal(escapeMarkdown('a*b_c~d`e[f]g'), 'a\\*b\\_c\\~d\\`e\\[f\\]g');
});

test('uploadImage prepares an upload, posts the data field and returns a token', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/uploads')) return jsonResponse({ url: 'https://upload.example/image' });
    return jsonResponse({ token: 'attachment-token' });
  };

  const token = await uploadImage(
    Buffer.from('image-bytes'),
    'photo.jpg',
    'image/jpeg',
    'bot-token',
    'https://platform.example/uploads?type=image',
    { fetchImpl }
  );

  assert.equal(token, 'attachment-token');
  assert.equal(calls[1].url, 'https://upload.example/image');
  const form = calls[1].options.body;
  assert.ok(form instanceof FormData);
  assert.ok(form.get('data'));
});

test('publishMaxMessage exposes Retry-After on 429 errors', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ code: 'rate.limit' }), {
      status: 429,
      headers: { 'retry-after': '7' },
    });

  await assert.rejects(
    publishMaxMessage(
      { chatId: '1', text: 'hello' },
      'token',
      'https://platform.example/messages',
      { fetchImpl, limiter: noLimiter, retryDelays: [] }
    ),
    (error) => error.status === 429 && error.retryAfter === 7
  );
});

test('uploadImage extracts the token from the nested MAX photos response', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/uploads')) return jsonResponse({ url: 'https://upload.example/image' });
    return jsonResponse({ photos: { 0: { token: 'nested-token' } } });
  };

  const token = await uploadImage(
    Buffer.from('image-bytes'),
    'photo.jpg',
    'image/jpeg',
    'bot-token',
    'https://platform.example/uploads?type=image',
    { fetchImpl }
  );

  assert.equal(token, 'nested-token');
});