import { Worker } from 'bullmq';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createSecretsFromEnv } from './secrets.js';
import { createVkClient } from './vk.js';
import { createMediaStorage } from './upload.js';
import { createJobHandlers } from './jobs.js';
import {
  QUEUE_NAME,
  computeRetryDelay,
  createQueue,
  createRedisConnection,
  scheduleRecurringJobs,
} from './queue.js';

const config = loadConfig();
if (!config.redisUrl) throw new Error('REDIS_URL is required');

const pool = createPool(config);
const secrets = createSecretsFromEnv(process.env);
const vk = createVkClient({ apiUrl: config.vkApiUrl, apiVersion: config.vkApiVersion });
const storage = createMediaStorage({ config });

const queueConnection = createRedisConnection(config);
const workerConnection = createRedisConnection(config);
const queue = createQueue(queueConnection);
const ctx = { pool, config, secrets, vk, storage, queue };

const handlers = createJobHandlers(ctx);

const worker = new Worker(
  QUEUE_NAME,
  async (job) => {
    const handler = handlers[job.name];
    if (!handler) throw new Error(`Unknown job type: ${job.name}`);
    return handler(job);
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
  console.error(`Job ${job?.name || 'unknown'}#${job?.id || ''} failed: ${error?.message || error}`);
});
worker.on('error', (error) => {
  console.error('Worker error:', error?.message || error);
});
queue.on('error', (error) => {
  console.error('Queue error:', error?.message || error);
});

await scheduleRecurringJobs(queue).catch((error) => {
  console.error('Could not schedule recurring jobs:', error?.message || error);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Worker received ${signal}, shutting down`);
  try {
    await worker.close();
    await queue.close();
    await queueConnection.quit();
    await workerConnection.quit();
    await pool.end();
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

console.log(`Worker started for queue ${QUEUE_NAME} (sync=${config.syncEnabled})`);