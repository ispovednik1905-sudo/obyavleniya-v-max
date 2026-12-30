import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createHeavyQueue, createQueue, createRedisConnection } from './queue.js';
import { buildApp } from './app.js';

const config = loadConfig();
const pool = createPool(config);
const readyRedis = createRedisConnection(config, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 2000,
});
const queueConnection = createRedisConnection(config);
const queue = createQueue(queueConnection);
const heavyQueue = createHeavyQueue(queueConnection);

const app = await buildApp({ config, pool, queue, heavyQueue, redis: readyRedis });

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    await queue.close();
    await queueConnection.quit();
    await readyRedis.quit();
    await pool.end();
  } finally {
    process.exit(0);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

try {
  await app.listen({ port: config.port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}