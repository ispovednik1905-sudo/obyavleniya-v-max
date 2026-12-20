import { secureStringEqual } from '../auth.js';
import { matchesHashtag, resolveVkCredentials } from '../sync-platforms.js';
import { enqueueVkToMax } from '../queue.js';
import { createSlidingWindowLimiter } from '../rate-limiter.js';

export function registerWebhookRoutes(app, ctx) {
  const { pool, config, secrets, queue } = ctx;
  const webhookRate = createSlidingWindowLimiter({ limit: 300, windowMs: 60_000 });

  app.post('/api/webhook/vk', async (request, reply) => {
    if (!webhookRate.allow(request.ip)) {
      return reply.code(429).type('text/plain').send('rate limited');
    }
    const event = request.body || {};
    const groupId = Number(event.group_id);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) {
      return reply.code(400).type('text/plain').send('invalid event');
    }

    const credentials = await resolveVkCredentials(pool, config, secrets, groupId);
    if (!credentials.row || !credentials.enabled) {
      return reply.code(403).type('text/plain').send('forbidden');
    }

    if (event.type === 'confirmation') {
      if (!credentials.confirmationCode) {
        return reply.code(503).type('text/plain').send('confirmation code is not configured');
      }
      return reply.type('text/plain').send(credentials.confirmationCode);
    }

    if (!credentials.callbackSecret) {
      return reply.code(503).type('text/plain').send('callback secret is not configured');
    }
    if (!event.secret || !secureStringEqual(String(event.secret), credentials.callbackSecret)) {
      return reply.code(403).type('text/plain').send('forbidden');
    }

    if (!config.syncEnabled || !queue) {
      return reply.code(503).type('text/plain').send('sync queue is not available');
    }
    if (event.type !== 'wall_post_new') return reply.type('text/plain').send('ok');

    const eventId = String(event.event_id || '');
    const post = event.object?.post || event.object;
    if (!eventId || !post?.id) {
      return reply.code(400).type('text/plain').send('invalid event');
    }
    if (
      (post.post_type && post.post_type !== 'post') ||
      Number(post.is_pinned) === 1 ||
      (Array.isArray(post.copy_history) && post.copy_history.length > 0)
    ) {
      return reply.type('text/plain').send('ok');
    }

    const rulesResult = await pool.query(
      `SELECT r.* FROM sync_rules r
       LEFT JOIN vk_groups g ON g.vk_group_id = r.vk_group_id
       WHERE r.vk_group_id = $1 AND r.enabled = TRUE
         AND r.direction IN ('vk_to_max', 'both')
         AND COALESCE(g.enabled, TRUE)`,
      [groupId]
    );
    const matchingRules = rulesResult.rows.filter((rule) =>
      matchesHashtag(String(post.text || ''), rule.vk_hashtag)
    );

    const eventInsert = await pool.query(
      `INSERT INTO processed_webhook_events (provider, group_id, provider_event_id, payload, status)
       VALUES ('vk', $1, $2, $3, 'received')
       ON CONFLICT (provider, group_id, provider_event_id) DO NOTHING
       RETURNING provider_event_id`,
      [
        String(groupId),
        eventId,
        JSON.stringify({ type: event.type, group_id: groupId, post_id: String(post.id) }),
      ]
    );
    if (!eventInsert.rows.length) {
      const existing = await pool.query(
        `SELECT status FROM processed_webhook_events
         WHERE provider = 'vk' AND group_id = $1 AND provider_event_id = $2`,
        [String(groupId), eventId]
      );
      if (['queued', 'processed'].includes(existing.rows[0]?.status)) {
        return reply.type('text/plain').send('ok');
      }
    }

    const jobsToEnqueue = [];
    for (const rule of matchingRules) {
      if (Number(post.from_id) < 0 && Math.abs(Number(post.from_id)) === groupId) continue;
      const alreadySynced = await pool.query(
        `SELECT 1 FROM synced_messages
         WHERE source_platform = 'vk' AND source_message_id = $1
           AND source_chat_id = $2 AND target_platform = 'max' AND target_chat_id = $3`,
        [String(post.id), String(groupId), String(rule.max_chat_id)]
      );
      if (alreadySynced.rows.length) continue;
      jobsToEnqueue.push(rule);
    }

    await pool.query(
      `UPDATE processed_webhook_events
       SET expected_jobs = $3, completed_jobs = 0,
           status = CASE WHEN $3 = 0 THEN 'processed' ELSE 'received' END,
           updated_at = NOW()
       WHERE provider = 'vk' AND group_id = $1 AND provider_event_id = $2`,
      [String(groupId), eventId, jobsToEnqueue.length]
    );

    try {
      for (const rule of jobsToEnqueue) {
        await enqueueVkToMax(queue, {
          ruleId: rule.id,
          eventId,
          groupId,
          post,
        });
      }
    } catch (error) {
      await pool.query(
        `UPDATE processed_webhook_events SET status = 'failed', updated_at = NOW()
         WHERE provider = 'vk' AND group_id = $1 AND provider_event_id = $2`,
        [String(groupId), eventId]
      );
      throw error;
    }

    if (jobsToEnqueue.length) {
      await pool.query(
        `UPDATE processed_webhook_events
         SET status = CASE WHEN status IN ('processed', 'failed') THEN status ELSE 'queued' END,
             updated_at = NOW()
         WHERE provider = 'vk' AND group_id = $1 AND provider_event_id = $2`,
        [String(groupId), eventId]
      );
    }
    return reply.type('text/plain').send('ok');
  });
}