import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeListingQuota, consumeUploadQuota } from '../src/quotas.js';

test('listing quota returns usage when the limit is not exceeded', async () => {
  let captured;
  const db = {
    async query(sql, params) {
      captured = { sql, params };
      return { rows: [{ listings: 1, uploads: 0 }] };
    },
  };
  const usage = await consumeListingQuota(db, '42', 20);
  assert.equal(usage.listings, 1);
  assert.deepEqual(captured.params, ['42', 20]);
});

test('listing quota throws quota.exceeded when the database returns no row', async () => {
  const db = { async query() { return { rows: [] }; } };
  await assert.rejects(
    consumeListingQuota(db, '42', 20),
    (error) => error.code === 'quota.exceeded' && error.statusCode === 429
  );
});

test('upload quota uses the uploads counter', async () => {
  let sqlText;
  const db = {
    async query(sql) {
      sqlText = sql;
      return { rows: [{ uploads: 1 }] };
    },
  };
  await consumeUploadQuota(db, '42', 100);
  assert.match(sqlText, /uploads = usage_daily\.uploads \+ 1/);
});