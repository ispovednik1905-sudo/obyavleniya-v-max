import { Worker, DelayedError } from 'bullmq';
import { loadConfig } from './config.js';
import { isQuietHours, msUntilQuietStart } from './quiet-hours.js';
import { createPool } from './db.js';
import { createMediaStorage } from './upload.js';
import { videoQueueTick, videoRefill } from './content/video-first.js';
import { ingestTorrent } from './content/torrent-ingest.js';
import {
  HEAVY_QUEUE_NAME,
  JOB_NAMES,
  computeRetryDelay,
  createHeavyQueue,
  createRedisConnection,
  scheduleHeavyJobs,
} from './queue.js';

const config = loadConfig();
if (!config.redisUrl) throw new Error('REDIS_URL is required');

const pool = createPool(config);
const storage = createMediaStorage({ config });
const queueConnection = createRedisConnection(config);
const workerConnection = createRedisConnection(config);
const heavyQueue = createHeavyQueue(queueConnection);
const ctx = { pool, config, storage };

const handlers = {
  [JOB_NAMES.videoQueueTick]: () => videoQueueTick(ctx),
  [JOB_NAMES.videoRefill]: async (job, token) => {
    if (!isQuietHours()) {
      const delay = Math.max(1000, msUntilQuietStart());
      await job.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError();
    }
    return videoRefill(ctx, Number(job?.data?.channelId) || 0);
  },
  [JOB_NAMES.ingestTorrent]: async (job, token) => {
    if (!isQuietHours()) {
      const delay = Math.max(1000, msUntilQuietStart());
      await job.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError();
    }
    return ingestTorrent(ctx, job);
  },
};

const worker = new Worker(
  HEAVY_QUEUE_NAME,
  async (job, token) => {
    const handler = handlers[job.name];
    if (!handler) throw new Error(`Unknown heavy job type: ${job.name}`);
    return handler(job, token);
  },
  {
    connection: workerConnection,
    concurrency: 1,
    settings: {
      backoffStrategy: (attemptsMade, _type, error) => computeRetryDelay(attemptsMade, error),
    },
  }
);

worker.on('failed', (job, error) => {
  console.error(`Heavy job ${job?.name || 'unknown'}#${job?.id || ''} failed: ${error?.message || error}`);
});
worker.on('error', (error) => {
  console.error('Compressor worker error:', error?.message || error);
});
heavyQueue.on('error', (error) => {
  console.error('Heavy queue error:', error?.message || error);
});

const scheduleAttempts = 3;
let scheduled = false;
for (let attempt = 1; attempt <= scheduleAttempts && !scheduled; attempt += 1) {
  try {
    await scheduleHeavyJobs(heavyQueue);
    scheduled = true;
  } catch (error) {
    console.error(
      `Could not schedule heavy jobs (attempt ${attempt}/${scheduleAttempts}): ${error?.message || error}`
    );
    if (attempt < scheduleAttempts) await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}
if (!scheduled) {
  console.error('Compressor worker could not schedule heavy jobs; exiting for restart');
  process.exit(1);
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Compressor worker received ${signal}, shutting down`);
  try {
    await worker.close();
    await heavyQueue.close();
    await queueConnection.quit();
    await workerConnection.quit();
    await pool.end();
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

console.log(`Compressor worker started for queue ${HEAVY_QUEUE_NAME}`);
