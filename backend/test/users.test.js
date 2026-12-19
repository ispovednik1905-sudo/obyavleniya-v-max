import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertUser } from '../src/users.js';

const user = { id: '42', username: 'seller', first_name: 'Ivan', photo_url: 'https://example.com/a.jpg' };

test('upsertUser throttles writes and returns the existing row when nothing changed', async () => {
  const calls = [];
  const db = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes('DO UPDATE')) return { rows: [] };
      if (sql.startsWith('SELECT * FROM users')) {
        return { rows: [{ user_id: '42', username: 'seller' }] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };

  const result = await upsertUser(db, user);
  assert.equal(result.user_id, '42');
  assert.equal(calls.length, 2);
  assert.match(calls[0], /last_seen_at < NOW\(\) - INTERVAL '5 minutes'/);
});

test('upsertUser returns the written row when the profile changed or the touch is due', async () => {
  const db = {
    async query() {
      return { rows: [{ user_id: '42', username: 'seller', first_name: 'Ivan' }] };
    },
  };
  const result = await upsertUser(db, user);
  assert.equal(result.username, 'seller');
});

test('upsertUser falls back to a plain insert on a race', async () => {
  let upserts = 0;
  const db = {
    async query(sql) {
      if (sql.includes('DO UPDATE')) {
        upserts += 1;
        return { rows: [] };
      }
      if (sql.startsWith('SELECT * FROM users')) return { rows: [] };
      if (sql.includes('DO NOTHING')) return { rows: [{ user_id: '42' }] };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };
  const result = await upsertUser(db, user);
  assert.equal(result.user_id, '42');
  assert.equal(upserts, 1);
});