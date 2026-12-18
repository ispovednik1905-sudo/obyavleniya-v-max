import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { sendSyncAlert, syncListingToVk, syncVkPostToMax } from './sync-platforms.js';

const QUEUE_NAME = 'max-vk-sync';

function safeError(error) {
  return String(error?.message || error || 'Unknown sync error')
    .replace(/(access_token|token|secret|password)=([^&\s]+)/gi, '$1=[redacted]')
    .slice(0, 2000);
}

export async function initializeSyncQueue(pool, config) {
  if (!config.syncEnabled) return null;
  if (!config.redisUrl) throw new Error('REDIS_URL is required when SYNC_ENABLED=true');
  if (!config.adminToken) throw new Error('ADMIN_TOKEN is required when SYNC_ENABLED=true');
  const missingCredentials = [
    ['MAX_BOT_TOKEN', config.botToken],
    ['PUBLISH_CHAT_ID', config.publishChatId],
    ['MAX_ALERT_CHAT_ID', config.maxAlertChatId],
    ['VK_ACCESS_TOKEN', config.vkAccessToken],
    ['VK_CALLBACK_SECRET', config.vkCallbackSecret],
    ['VK_CONFIRMATION_CODE', config.vkConfirmationCode],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missingCredentials.length) {
    throw new Error(`Configure these variables before enabling synchronization: ${missingCredentials.join(', ')}`);
  }

  const connection = new IORedis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
  const queue = new Queue(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  });
  const worker = new Worker(QUEUE_NAME, async (job) => {
    const { type, ruleId } = job.data;
    const completeWebhook = async (status, errorMessage = null) => {
      if (type !== 'vk_to_max' || !job.data.eventId) return;
      if (status === 'skipped') {
        await pool.query(
          `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, status, error_message)
           VALUES ($1, 'vk', $2, 'max', 'skipped', $3)`,
          [ruleId, String(job.data.post?.id || ''), errorMessage]
        );
      }
      await pool.query(
        `UPDATE processed_webhook_events
         SET completed_jobs = completed_jobs + 1,
             status = CASE
               WHEN status = 'failed' THEN 'failed'
               WHEN $2 = 'failed' THEN 'failed'
               WHEN completed_jobs + 1 >= expected_jobs THEN 'processed'
               ELSE 'queued'
             END,
             updated_at = NOW()
         WHERE provider = 'vk' AND provider_event_id = $1`,
        [job.data.eventId, status]
      );
    };
    const ruleResult = await pool.query('SELECT * FROM sync_rules WHERE id = $1 AND enabled = TRUE', [ruleId]);
    const rule = ruleResult.rows[0];
    if (!rule) {
      await completeWebhook('skipped', 'Sync rule is disabled or missing');
      return { skipped: true, reason: 'sync rule is disabled or missing' };
    }

    try {
      let result;
      let sourcePlatform;
      let sourceId;
      let targetPlatform;
      if (type === 'max_to_vk') {
        if (!['max_to_vk', 'both'].includes(rule.direction)) return { skipped: true };
        sourcePlatform = 'max';
        targetPlatform = 'vk';
        sourceId = String(job.data.listingId);
      } else if (type === 'vk_to_max') {
        if (!['vk_to_max', 'both'].includes(rule.direction)) {
          await completeWebhook('skipped', 'Sync direction is disabled');
          return { skipped: true };
        }
        sourcePlatform = 'vk';
        targetPlatform = 'max';
        sourceId = String(job.data.post.id);
      } else {
        throw new Error(`Unknown sync job type: ${type}`);
      }
      if (type === 'max_to_vk') {
        result = await syncListingToVk(job.data.listingId, rule, pool, config);
      } else {
        result = await syncVkPostToMax(job.data.post, rule, pool, config);
      }
      sourceId = result?.sourceId || sourceId;

      await pool.query(
        `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, target_id, status)
         VALUES ($1, $2, $3, $4, $5, 'success')`,
        [rule.id, sourcePlatform, sourceId, targetPlatform, result?.targetId || null]
      );
      await completeWebhook('processed');
      return result;
    } catch (error) {
      const message = safeError(error);
      const status = Number(error?.status || error?.statusCode);
      await pool.query(
        `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, status, error_message)
         VALUES ($1, $2, $3, $4, 'error', $5)`,
        [rule.id, type === 'max_to_vk' ? 'max' : 'vk',
          String(type === 'max_to_vk' ? job.data.listingId : job.data.post?.id || ''),
          type === 'max_to_vk' ? 'vk' : 'max', message]
      );
      if (job.attemptsMade + 1 >= Number(job.opts.attempts || 1)) await completeWebhook('failed', message);
      if (status === 403 || status === 429) {
        try {
          await sendSyncAlert(`${status} for rule ${rule.id}: ${message}`, config);
        } catch (alertError) {
          await pool.query(
            `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, status, error_message)
             VALUES ($1, 'system', $2, 'max', 'error', $3)`,
            [rule.id, job.id, `Alert delivery failed: ${safeError(alertError)}`]
          );
        }
      }
      throw error;
    }
  }, {
    connection,
    concurrency: 1,
  });

  worker.on('error', (error) => {
    console.error('MAX↔VK sync worker error:', safeError(error));
  });
  queue.on('error', (error) => {
    console.error('MAX↔VK sync queue error:', safeError(error));
  });

  return {
    queue,
    async close() {
      await worker.close();
      await queue.close();
      await connection.quit();
    },
  };
}
