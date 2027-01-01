import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  consumeQueuedVideo,
  ensureQueuedVideoUsable,
  queuedVideoFileExists,
} from '../src/content/video-first.js';

function fakePool(items) {
  return {
    async query(sql, params) {
      if (/SET status = 'assigned'/.test(sql)) {
        const [channelId, postId, , attempted = []] = params;
        const candidates = items
          .filter(
            (row) =>
              Number(row.channel_id) === Number(channelId) &&
              (row.status === 'ready' || (row.status === 'assigned' && Number(row.post_id) === Number(postId))) &&
              !attempted.includes(Number(row.id))
          )
          .sort((a, b) => {
            const aAssigned = a.status === 'assigned' ? 0 : 1;
            const bAssigned = b.status === 'assigned' ? 0 : 1;
            return aAssigned - bAssigned || Number(a.id) - Number(b.id);
          });
        const item = candidates[0];
        if (!item) return { rows: [] };
        item.status = 'assigned';
        item.post_id = postId;
        return { rows: [item] };
      }
      if (/SET status = 'missing'/.test(sql)) {
        const [id] = params;
        const item = items.find((row) => Number(row.id) === Number(id));
        if (item) item.status = 'missing';
        return { rows: [], rowCount: item ? 1 : 0 };
      }
      return { rows: [] };
    },
  };
}

test('queuedVideoFileExists checks file inside media directory', async (t) => {
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'video-queue-recovery-'));
  await t.after(() => fs.rm(mediaDirectory, { recursive: true, force: true }));
  const existing = path.join(mediaDirectory, 'exists.mp4');
  await fs.writeFile(existing, 'video');
  const ctx = { storage: { mediaDirectory } };
  assert.equal(await queuedVideoFileExists(ctx, { media_path: existing }), true);
  assert.equal(await queuedVideoFileExists(ctx, { media_path: path.join(mediaDirectory, 'missing.mp4') }), false);
  assert.equal(await queuedVideoFileExists(ctx, { media_path: path.join(os.tmpdir(), 'outside.mp4') }), false);
  assert.equal(await queuedVideoFileExists(ctx, { media_path: '' }), false);
});

test('ensureQueuedVideoUsable marks item missing when file is gone and cannot be restored', async () => {
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'video-queue-usable-'));
  const item = {
    id: 1,
    channel_id: 5,
    post_id: 10,
    status: 'assigned',
    source_url: '',
    media_path: path.join(mediaDirectory, 'gone.mp4'),
  };
  const ctx = { pool: fakePool([item]), storage: { mediaDirectory, removeFile: async () => {} } };
  const result = await ensureQueuedVideoUsable(ctx, item);
  assert.equal(result, null);
  assert.equal(item.status, 'missing');
  await fs.rm(mediaDirectory, { recursive: true, force: true });
});

test('consumeQueuedVideo skips broken item and assigns next ready video in order', async () => {
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'video-queue-next-'));
  const existing = path.join(mediaDirectory, 'second.mp4');
  await fs.writeFile(existing, 'video');
  const broken = { id: 7, channel_id: 1, post_id: 638, status: 'assigned', source_url: '', media_path: path.join(mediaDirectory, 'gone.mp4') };
  const next = { id: 9, channel_id: 1, post_id: 649, status: 'ready', source_url: '', media_path: existing };
  const items = [broken, next];
  const removed = [];
  const ctx = {
    pool: fakePool(items),
    storage: { mediaDirectory, removeFile: async (filePath) => removed.push(filePath) },
  };
  const picked = await consumeQueuedVideo(ctx, { id: 638, channel_id: 1 });
  assert.equal(picked.id, 9);
  assert.equal(broken.status, 'missing');
  assert.equal(next.status, 'assigned');
  assert.equal(next.post_id, 638);
  assert.deepEqual(removed, [broken.media_path]);
  await fs.rm(mediaDirectory, { recursive: true, force: true });
});

test('consumeQueuedVideo returns assigned video when its file still exists', async () => {
  const mediaDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'video-queue-kept-'));
  const existing = path.join(mediaDirectory, 'kept.mp4');
  await fs.writeFile(existing, 'video');
  const item = { id: 4, channel_id: 1, post_id: 20, status: 'assigned', source_url: '', media_path: existing };
  const ctx = { pool: fakePool([item]), storage: { mediaDirectory, removeFile: async () => {} } };
  const picked = await consumeQueuedVideo(ctx, { id: 20, channel_id: 1 });
  assert.equal(picked.id, 4);
  assert.equal(item.status, 'assigned');
  await fs.rm(mediaDirectory, { recursive: true, force: true });
});
