import test from 'node:test';
import assert from 'node:assert/strict';
import { createVkClient } from '../src/vk.js';

test('uploadWallPhoto retries transient empty VK upload responses', async () => {
  let uploads = 0;
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith('/photos.getWallUploadServer')) {
      return new Response(
        JSON.stringify({ response: { upload_url: `https://upload.example/${uploads + 1}` } }),
        { status: 200 }
      );
    }
    if (target.startsWith('https://upload.example/')) {
      uploads += 1;
      if (uploads === 1) {
        return new Response(JSON.stringify({ server: 1, photo: '', hash: 'h1' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ server: 2, photo: '[{"photo":"x"}]', hash: 'h2' }),
        { status: 200 }
      );
    }
    if (target.endsWith('/photos.saveWallPhoto')) {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('server'), '2');
      assert.equal(body.get('hash'), 'h2');
      return new Response(JSON.stringify({ response: [{ owner_id: 42, id: 7 }] }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected fetch ${target}`);
  };
  const vk = createVkClient({
    apiUrl: 'https://vk.example/method',
    fetchImpl,
    waitForRateLimit: async () => {},
  });
  const attachment = await vk.uploadWallPhoto(
    Buffer.from('image'),
    'image/jpeg',
    'photo.jpg',
    123,
    'token',
    { retryDelayMs: 1 }
  );
  assert.equal(attachment, 'photo42_7');
  assert.equal(uploads, 2);
});
