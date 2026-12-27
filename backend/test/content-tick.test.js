import test from 'node:test';
import assert from 'node:assert/strict';
import { contentTick } from '../src/content/service.js';

test('contentTick recovers stale generating posts back to planned and re-enqueues generation', async () => {
  const queries = [];
  const added = [];
  const pool = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (/FROM content_channels/.test(sql)) {
        return { rows: [{ id: 1, stale_after_minutes: 120, generation_lead_hours: 36 }] };
      }
      if (/error = 'content\.stale_sending'/.test(sql)) return { rows: [] };
      if (/error = 'content\.stale_generating'/.test(sql)) return { rows: [{ id: 330, topic: 'Stuck post' }] };
      if (/status = 'planned'/.test(sql) && /SELECT id FROM content_posts/.test(sql)) return { rows: [{ id: 330 }] };
      if (/SELECT id FROM content_posts[\s\S]*status = 'ready'/.test(sql)) return { rows: [] };
      return { rows: [] };
    },
  };
  const queue = {
    async getJob() { return null; },
    async add(name, data, options) { added.push({ name, data, options }); return { id: options.jobId }; },
  };
  const summary = await contentTick({ pool, queue });
  assert.equal(summary.recovered, 1);
  const recovery = queries.find((q) => /content\.stale_generating/.test(q.sql));
  assert.ok(recovery);
  assert.match(recovery.sql, /SET status = 'planned'/);
  assert.equal(recovery.params[1], 30);
  assert.equal(added.length, 1);
  assert.equal(added[0].data.postId, 330);
});
