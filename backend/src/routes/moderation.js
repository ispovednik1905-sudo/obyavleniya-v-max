import { appErrors } from '../errors.js';
import { LISTING_SELECT, mapListingDetail } from '../listing-view.js';
import { enqueueHideListing, enqueueListingPublish } from '../queue.js';

export function registerModerationRoutes(app, ctx) {
  const { pool, auth, queue } = ctx;

  async function moderator(request) {
    return auth.requireRole(request, ['admin', 'moderator']);
  }

  async function logAction(authInfo, action, listingId, payload = {}) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, 'listing', $3, $4)`,
        [authInfo.maxUserId || 'admin-token', action, String(listingId), JSON.stringify(payload)]
      )
      .catch(() => {});
  }

  app.get('/api/moderation/queue', async (request) => {
    await moderator(request);
    const result = await pool.query(
      `${LISTING_SELECT}
       WHERE l.moderation_status = 'pending'
       ORDER BY l.created_at
       LIMIT 100`
    );
    return { listings: result.rows.map(mapListingDetail) };
  });

  app.post(
    '/api/moderation/:id/approve',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const authInfo = await moderator(request);
      const listingResult = await pool.query(
        'SELECT id, status, max_message_id FROM listings WHERE id = $1',
        [request.params.id]
      );
      const listing = listingResult.rows[0];
      if (!listing) throw appErrors.listingNotFound();

      await pool.query(
        `UPDATE listings
         SET moderation_status = 'approved', moderation_reason = NULL,
             moderated_by = $2, moderated_at = NOW()
         WHERE id = $1`,
        [listing.id, authInfo.maxUserId || 'admin-token']
      );

      let publishQueued = false;
      if ((listing.status === 'pending' || listing.status === 'failed') && !listing.max_message_id && queue) {
        if (listing.status === 'failed') {
          await pool.query(
            "UPDATE listings SET status = 'pending', publish_error = NULL WHERE id = $1 AND status = 'failed'",
            [listing.id]
          );
        }
        await enqueueListingPublish(queue, listing.id);
        publishQueued = true;
      }
      await logAction(authInfo, 'listing.approved', listing.id, { publishQueued });
      return reply.code(202).send({ ok: true, publish_queued: publishQueued });
    }
  );

  app.post(
    '/api/moderation/:id/reject',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
        body: {
          type: 'object',
          additionalProperties: false,
          properties: { reason: { type: 'string', maxLength: 500 } },
        },
      },
    },
    async (request, reply) => {
      const authInfo = await moderator(request);
      const result = await pool.query(
        `UPDATE listings
         SET moderation_status = 'rejected', moderation_reason = $2, status = 'blocked',
             moderated_by = $3, moderated_at = NOW()
         WHERE id = $1
         RETURNING id, max_message_id, vk_post_id`,
        [request.params.id, request.body?.reason || 'manual_reject', authInfo.maxUserId || 'admin-token']
      );
      const listing = result.rows[0];
      if (!listing) throw appErrors.listingNotFound();
      if ((listing.max_message_id || listing.vk_post_id) && queue) {
        await enqueueHideListing(queue, listing.id);
      }
      await logAction(authInfo, 'listing.rejected', listing.id, { reason: request.body?.reason || null });
      return reply.code(202).send({ ok: true });
    }
  );

  app.post(
    '/api/moderation/:id/hide',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const authInfo = await moderator(request);
      const result = await pool.query(
        `UPDATE listings
         SET moderation_status = 'hidden', status = 'blocked',
             moderated_by = $2, moderated_at = NOW()
         WHERE id = $1
         RETURNING id, max_message_id, vk_post_id`,
        [request.params.id, authInfo.maxUserId || 'admin-token']
      );
      const listing = result.rows[0];
      if (!listing) throw appErrors.listingNotFound();
      if (queue) await enqueueHideListing(queue, listing.id);
      await logAction(authInfo, 'listing.hidden', listing.id);
      return reply.code(202).send({ ok: true });
    }
  );
}