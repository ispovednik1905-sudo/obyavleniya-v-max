import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyInitData, publishListing } from '../src/max.js';

test('verifyInitData accepts a correctly signed payload', () => {
  const params = new URLSearchParams({
    auth_date: '1700000000',
    user: JSON.stringify({ id: 42, username: 'seller', first_name: 'Ivan', photo_url: 'https://example.com/a.jpg' }),
  });
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const checkString = entries.map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update('test-token').digest();
  const hash = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
  params.set('hash', hash);

  const user = verifyInitData(params.toString(), 'test-token', 'production');
  assert.deepEqual(user, {
    id: '42',
    username: 'seller',
    first_name: 'Ivan',
    photo_url: 'https://example.com/a.jpg',
  });
});

test('verifyInitData rejects a bad signature', () => {
  const params = new URLSearchParams({
    user: JSON.stringify({ id: 42, first_name: 'Ivan' }),
    hash: 'bad',
  });
  assert.equal(verifyInitData(params.toString(), 'test-token', 'production'), null);
});

test('publishListing creates two open_app buttons', async () => {
  const originalFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    await publishListing({
      title: 'Телефон',
      description: 'В хорошем состоянии',
      price: null,
      category: 'Электроника',
      subcategory: 'Телефоны',
      phone: '+7 999',
      username: 'seller',
      user_id: '42',
      image_tokens: ['token-1'],
    }, 'token', 'https://example.com/messages', 'https://example.com/app', 'chat-1', '@bot');
    const keyboard = sent.attachments.find((item) => item.type === 'inline_keyboard');
    assert.equal(keyboard.payload.buttons[0].length, 2);
    assert.equal(keyboard.payload.buttons[0][0].type, 'open_app');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
