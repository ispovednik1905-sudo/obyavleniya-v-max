import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearPublishChatIdOverride,
  getEffectivePublishChatId,
  recordMaxChat,
  setPublishChatIdOverride,
} from '../src/settings.js';

function stubPool(responses) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      const response = responses.shift();
      return typeof response === 'function' ? response(sql, params) : response || { rows: [] };
    },
  };
}

test('effective publish chat prefers the database override over env', async () => {
  const pool = stubPool([{ rows: [{ value: '-100777' }] }]);
  const value = await getEffectivePublishChatId(pool, { publishChatId: '777' });
  assert.equal(value, '-100777');
});

test('effective publish chat falls back to env and ignores missing settings table', async () => {
  const fallbackPool = stubPool([{ rows: [] }]);
  assert.equal(await getEffectivePublishChatId(fallbackPool, { publishChatId: '777' }), '777');

  const missingTablePool = stubPool([
    () => {
      const error = new Error('relation "app_settings" does not exist');
      error.code = '42P01';
      throw error;
    },
  ]);
  assert.equal(
    await getEffectivePublishChatId(missingTablePool, { publishChatId: '777' }),
    '777'
  );
});

test('publish chat override can be set and cleared', async () => {
  const pool = stubPool([{ rows: [] }, { rows: [] }]);
  await setPublishChatIdOverride(pool, '-75951656555061');
  assert.match(pool.calls[0].sql, /INSERT INTO app_settings/);
  assert.deepEqual(pool.calls[0].params, ['publish_chat_id', '-75951656555061']);

  await clearPublishChatIdOverride(pool);
  assert.match(pool.calls[1].sql, /DELETE FROM app_settings/);
  assert.deepEqual(pool.calls[1].params, ['publish_chat_id']);
});

test('recordMaxChat upserts valid chat ids and ignores invalid input', async () => {
  const pool = stubPool([{ rows: [] }]);
  await recordMaxChat(pool, {
    id: '-75951656555061',
    type: 'CHANNEL',
    title: '  ОБЪЯВЛЕНИЯ  ',
    updateType: 'bot_added',
  });
  assert.match(pool.calls[0].sql, /INSERT INTO max_chats/);
  assert.deepEqual(pool.calls[0].params, [
    '-75951656555061',
    'channel',
    'ОБЪЯВЛЕНИЯ',
    'bot_added',
  ]);

  await recordMaxChat(pool, { id: 'not-a-number' });
  await recordMaxChat(pool, null);
  assert.equal(pool.calls.length, 1);
});
