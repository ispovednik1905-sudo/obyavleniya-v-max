import { Queue } from 'bullmq';
import IORedis from 'ioredis';

export const QUEUE_NAME = 'obyavleniya-max';
export const HEAVY_QUEUE_NAME = 'obyavleniya-max-heavy';

export const JOB_NAMES = {
  publishListing: 'publish_listing',
  maxToVk: 'max_to_vk',
  maxChannelToVk: 'max_channel_to_vk',
  maxMessageSync: 'max_message_sync',
  pollMaxChannel: 'poll_max_channel',
  reconcileMirror: 'reconcile_mirror',
  vkToMax: 'vk_to_max',
  markSold: 'mark_sold',
  hideListing: 'hide_listing',
  deleteListing: 'delete_listing',
  cleanupMedia: 'cleanup_media',
  retention: 'retention',
  contentPlan: 'content_plan',
  contentGenerate: 'content_generate',
  contentRegenerateImage: 'content_regenerate_image',
  contentPublish: 'content_publish',
  contentTick: 'content_tick',
  recurringTick: 'recurring_tick',
  adTick: 'ad_tick',
  videoQueueTick: 'video_queue_tick',
  videoRefill: 'video_refill',
  compressVideo: 'compress_video',
  ingestTorrent: 'ingest_torrent',
};

export function createRedisConnection(config, options = {}) {
  return new IORedis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    ...options,
  });
}

export function computeRetryDelay(attemptsMade, error) {
  const attempt = Math.max(1, Number(attemptsMade) || 1);
  const base = Math.min(2000 * 2 ** Math.min(attempt - 1, 5), 60_000);
  const retryAfterSeconds = Number(error?.retryAfter);
  const retryAfterMs =
    Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? Math.min(retryAfterSeconds * 1000, 3_600_000)
      : 0;
  return Math.max(base, retryAfterMs);
}

export function createHeavyQueue(connection) {
  return new Queue(HEAVY_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  });
}

export function createQueue(connection) {
  return new Queue(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'custom', delay: 2000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  });
}

async function replaceIfFinished(queue, jobId) {
  if (!queue || typeof queue.getJob !== 'function') return;
  const existing = await queue.getJob(jobId);
  if (!existing) return;
  const state = await existing.getState();
  if (state === 'completed' || state === 'failed') {
    await existing.remove().catch(() => {});
  }
}

export async function enqueueListingPublish(queue, listingId) {
  const jobId = `publish-${listingId}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(JOB_NAMES.publishListing, { listingId: Number(listingId) }, { jobId });
}

export async function enqueueListingPublishAt(queue, listingId, scheduledAt) {
  const timestamp = scheduledAt instanceof Date ? scheduledAt.getTime() : new Date(scheduledAt).getTime();
  if (!Number.isFinite(timestamp)) throw new Error('Invalid scheduled publish time');
  const delay = Math.max(0, timestamp - Date.now());
  const jobId = `publish-${listingId}-at-${timestamp}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.publishListing,
    { listingId: Number(listingId) },
    { jobId, delay }
  );
}

export async function enqueueMaxToVk(queue, { listingId, ruleId }, options = {}) {
  const suffix = options.suffix ? `-${options.suffix}` : '';
  const jobId = `max-${listingId}-rule-${ruleId}${suffix}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.maxToVk,
    { listingId: Number(listingId), ruleId: Number(ruleId) },
    { jobId, ...(options.delay ? { delay: options.delay } : {}) }
  );
}

export async function enqueueMaxChannelToVk(queue, { chatId, mid, text, images = [] }, options = {}) {
  const safeMid = String(mid).replace(/[^a-zA-Z0-9_-]/g, '_');
  const suffix = options.suffix ? `-${options.suffix}` : '';
  const jobId = `max-channel-${String(chatId).replace(/[^a-zA-Z0-9_-]/g, '_')}-${safeMid}${suffix}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.maxChannelToVk,
    {
      chatId: String(chatId),
      mid: String(mid),
      text: String(text || ''),
      images: images.slice(0, 10).map((item) => ({
        url: String(item.url || ''),
        photoId: item.photoId ? String(item.photoId) : null,
      })),
    },
    { jobId, ...(options.delay ? { delay: options.delay } : {}) }
  );
}

export async function enqueueMaxMessageSync(queue, { chatId, mid }) {
  const jobId = `max-sync-${String(chatId).replace(/[^a-zA-Z0-9_-]/g, '_')}-${String(mid).replace(
    /[^a-zA-Z0-9_-]/g,
    '_'
  )}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.maxMessageSync,
    { chatId: String(chatId), mid: String(mid) },
    { jobId }
  );
}

export async function enqueueVkToMax(queue, { ruleId, eventId, groupId, post }) {
  const jobId = `vk-${groupId}-${ruleId}-${String(post.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.vkToMax,
    { ruleId: Number(ruleId), eventId, groupId: String(groupId), post },
    { jobId }
  );
}

export async function enqueueMarkSold(queue, listingId) {
  const jobId = `sold-${listingId}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(JOB_NAMES.markSold, { listingId: Number(listingId) }, { jobId });
}

export async function enqueueHideListing(queue, listingId) {
  const jobId = `hide-${listingId}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(JOB_NAMES.hideListing, { listingId: Number(listingId) }, { jobId });
}

export async function enqueueDeleteListing(queue, { listingId, maxMessageId }) {
  const jobId = `delete-${listingId}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.deleteListing,
    { listingId: Number(listingId), maxMessageId: String(maxMessageId || '') },
    { jobId }
  );
}

export async function enqueueContentPlan(queue, { channelId, month }) {
  const jobId = `content-plan-${channelId}-${String(month).replace(/[^0-9-]/g, '')}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.contentPlan,
    { channelId: Number(channelId), month: String(month) },
    { jobId, attempts: 1 }
  );
}

export async function enqueueContentGenerate(queue, { postId, republish = false }) {
  const jobId = `content-gen-${postId}${republish ? '-r' : ''}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.contentGenerate,
    { postId: Number(postId), republish: Boolean(republish) },
    { jobId, attempts: 1, priority: 10 }
  );
}

export async function enqueueContentRegenerateImage(queue, { postId }) {
  const jobId = `content-image-${postId}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.contentRegenerateImage,
    { postId: Number(postId) },
    { jobId, attempts: 1, priority: 10 }
  );
}

export async function enqueueContentPublish(queue, { postId, republish = false, force = false }) {
  const jobId = `content-pub-${postId}${republish ? '-r' : ''}${force ? '-f' : ''}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(
    JOB_NAMES.contentPublish,
    { postId: Number(postId), republish: Boolean(republish), force: Boolean(force) },
    { jobId, attempts: 1, priority: 1 }
  );
}

export async function enqueueVideoRefill(queue, channelId = 0) {
  if (!queue) return null;
  const jobId = `video-refill-${Number(channelId) || 0}`;
  await replaceIfFinished(queue, jobId);
  return queue.add(JOB_NAMES.videoRefill, { channelId: Number(channelId) || 0 }, { jobId, attempts: 1 });
}

export async function scheduleHeavyJobs(queue) {
  await queue.upsertJobScheduler(
    'video-queue-tick',
    { every: 900_000 },
    {
      name: JOB_NAMES.videoQueueTick,
      data: {},
      opts: { attempts: 3, backoff: { type: 'custom', delay: 2000 } },
    }
  );
}

export async function scheduleRecurringJobs(queue) {
  if (typeof queue.removeJobScheduler === 'function') {
    await queue.removeJobScheduler('video-queue-tick').catch(() => {});
  }
  await queue.upsertJobScheduler(
    'cleanup-media-hourly',
    { pattern: '0 * * * *' },
    { name: JOB_NAMES.cleanupMedia, data: {} }
  );
  await queue.upsertJobScheduler(
    'retention-daily',
    { pattern: '30 3 * * *' },
    { name: JOB_NAMES.retention, data: {} }
  );
  await queue.upsertJobScheduler(
    'poll-max-channel',
    { every: 5_000 },
    { name: JOB_NAMES.pollMaxChannel, data: {} }
  );
  await queue.upsertJobScheduler(
    'reconcile-mirror',
    { every: 60_000 },
    { name: JOB_NAMES.reconcileMirror, data: {} }
  );
  await queue.upsertJobScheduler(
    'content-tick',
    { every: 60_000 },
    { name: JOB_NAMES.contentTick, data: {} }
  );
  await queue.upsertJobScheduler(
    'recurring-tick',
    { every: 60_000 },
    { name: JOB_NAMES.recurringTick, data: {} }
  );
  await queue.upsertJobScheduler(
    'ad-tick',
    { every: 30_000 },
    { name: JOB_NAMES.adTick, data: {} }
  );
}