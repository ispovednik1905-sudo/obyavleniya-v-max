import { appErrors, isAppError } from '../errors.js';
import { createSlidingWindowLimiter } from '../rate-limiter.js';
import { consumeListingQuota, consumeUploadQuota, releaseUploadQuota } from '../quotas.js';
import { evaluateListingModeration } from '../moderation.js';
import { normalizePhone } from '../phone.js';
import { LISTING_SELECT, mapListingRow } from '../listing-view.js';
import { enqueueDeleteListing, enqueueListingPublish, enqueueMarkSold } from '../queue.js';
import { createListingBodySchema } from '../schemas.js';
import { getPublicationWindow } from '../settings.js';
import { expectedPublicationAt } from '../publication-window.js';

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function registerListingRoutes(app, ctx) {
  const { pool, config, auth, storage, queue } = ctx;
  const listingRate = createSlidingWindowLimiter({
    limit: config.quotas.listingsPerMinute,
    windowMs: 60_000,
  });
  const uploadRate = createSlidingWindowLimiter({
    limit: config.quotas.uploadsPerHour,
    windowMs: 60 * 60_000,
  });

  app.post(
    '/api/listings',
    {
      schema: {
        body: createListingBodySchema,
        response: {
          202: {
            type: 'object',
            properties: { id: { type: 'integer' }, status: { type: 'string' } },
            required: ['id', 'status'],
          },
          200: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              status: { type: 'string' },
              moderation_status: { type: 'string' },
            },
            required: ['id', 'status'],
          },
        },
      },
    },
    async (request, reply) => {
      const { maxUser } = await auth.requireUser(request);
      if (!listingRate.allow(maxUser.id)) throw appErrors.quotaExceeded('listings_rate');

      const body = request.body;
      const title = String(body.title).trim();
      const description = String(body.description).trim();
      if (!title || !description) {
        throw appErrors.validationField('listing', 'Title and description are required');
      }
      if (body.phoneConsent !== true) {
        throw appErrors.validationField('phone_consent', 'Phone publishing consent is required');
      }
      if (body.privacyVersion !== config.privacyVersion) {
        throw appErrors.validationField('privacy_version', 'Privacy policy version mismatch');
      }
      const phone = String(body.phone).trim();
      const phoneNormalized = normalizePhone(phone);
      if (!phoneNormalized) throw appErrors.validationField('phone', 'Invalid phone number');

      const categoryResult = await pool.query('SELECT * FROM categories WHERE code = $1 AND enabled = TRUE', [
        body.categoryCode,
      ]);
      const category = categoryResult.rows[0];
      if (!category || category.parent_code) throw appErrors.categoryNotFound();

      let subcategory = null;
      if (body.subcategoryCode) {
        const subResult = await pool.query(
          'SELECT * FROM categories WHERE code = $1 AND enabled = TRUE AND parent_code = $2',
          [body.subcategoryCode, category.code]
        );
        subcategory = subResult.rows[0] || null;
        if (!subcategory) throw appErrors.validationField('category', 'Unknown subcategory');
      }

      const existing = await pool.query(
        `SELECT id, status, moderation_status, category_code, max_message_id FROM listings
         WHERE user_id = $1 AND client_request_id = $2`,
        [maxUser.id, body.clientRequestId]
      );
      if (existing.rows.length) {
        const row = existing.rows[0];
        const retryable =
          (row.status === 'pending' || row.status === 'failed') &&
          !row.max_message_id &&
          !['rejected', 'hidden'].includes(row.moderation_status) &&
          Boolean(queue);
        if (retryable) {
          const categoryMode = await pool.query(
            'SELECT moderation_mode FROM categories WHERE code = $1',
            [row.category_code]
          );
          const strictHold =
            categoryMode.rows[0]?.moderation_mode === 'strict' && row.moderation_status !== 'approved';
          if (!strictHold) {
            if (row.status === 'failed') {
              const reset = await pool.query(
                `UPDATE listings SET status = 'pending', publish_error = NULL
                 WHERE id = $1 AND status = 'failed' RETURNING status`,
                [row.id]
              );
              if (reset.rows.length) row.status = 'pending';
            }
            await enqueueListingPublish(queue, row.id);
          }
        }
        return reply.code(200).send({
          id: Number(row.id),
          status: row.status,
          moderation_status: row.moderation_status,
        });
      }

      const imageAssetIds = Array.isArray(body.imageAssetIds) ? body.imageAssetIds : [];
      if (imageAssetIds.some((id) => !UUID_PATTERN.test(id))) {
        throw appErrors.validationField('images', 'Invalid image asset id');
      }

      const moderation = await evaluateListingModeration(pool, {
        title,
        description,
        category_code: category.code,
        phone_normalized: phoneNormalized,
      });

      if (moderation.decision === 'reject') {
        const inserted = await pool.query(
          `INSERT INTO listings
             (user_id, title, description, price, phone, phone_normalized, category_code, subcategory_code,
              client_request_id, status, moderation_status, moderation_reason, age_rating,
              phone_consent_at, phone_consent_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'blocked', 'rejected', $10, $11, NOW(), $12)
           RETURNING id`,
          [
            maxUser.id,
            title,
            description,
            body.price ?? null,
            phone,
            phoneNormalized,
            category.code,
            subcategory?.code || null,
            body.clientRequestId,
            moderation.reason,
            category.age_rating,
            config.privacyVersion,
          ]
        );
        void inserted;
        throw appErrors.listingRejected(moderation.reason);
      }

      const moderationStatus =
        moderation.decision === 'review' || category.moderation_mode === 'strict'
          ? 'pending'
          : 'approved';

      const client = await pool.connect();
      let listingId;
      try {
        await client.query('BEGIN');
        await consumeListingQuota(client, maxUser.id, config.quotas.listingsPerDay);

        const inserted = await client.query(
          `INSERT INTO listings
             (user_id, title, description, price, phone, phone_normalized, category_code, subcategory_code,
              client_request_id, status, moderation_status, moderation_reason, age_rating,
              phone_consent_at, phone_consent_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', $10, $11, $12, NOW(), $13)
           RETURNING id, status`,
          [
            maxUser.id,
            title,
            description,
            body.price ?? null,
            phone,
            phoneNormalized,
            category.code,
            subcategory?.code || null,
            body.clientRequestId,
            moderationStatus,
            moderation.decision === 'review' ? moderation.reason : null,
            category.age_rating,
            config.privacyVersion,
          ]
        );
        listingId = inserted.rows[0].id;

        if (imageAssetIds.length) {
          const assets = await client.query(
            'SELECT id FROM media_assets WHERE user_id = $1 AND id = ANY($2::uuid[])',
            [maxUser.id, imageAssetIds]
          );
          if (assets.rows.length !== imageAssetIds.length) {
            throw appErrors.validationField('images', 'Images do not belong to this user');
          }
          for (const [position, assetId] of imageAssetIds.entries()) {
            await client.query(
              'INSERT INTO listing_media (listing_id, asset_id, position) VALUES ($1, $2, $3)',
              [listingId, assetId, position]
            );
          }
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error?.code === '23505' && String(error.constraint || '').includes('client_request')) {
          const duplicate = await pool.query(
            'SELECT id, status, moderation_status FROM listings WHERE user_id = $1 AND client_request_id = $2',
            [maxUser.id, body.clientRequestId]
          );
          if (duplicate.rows.length) {
            return reply.code(200).send({
              id: Number(duplicate.rows[0].id),
              status: duplicate.rows[0].status,
              moderation_status: duplicate.rows[0].moderation_status,
            });
          }
        }
        throw error;
      } finally {
        client.release();
      }

      if (category.moderation_mode !== 'strict' && queue) {
        await enqueueListingPublish(queue, listingId);
      }

      return reply.code(202).send({ id: Number(listingId), status: 'pending' });
    }
  );

  app.post('/api/upload', async (request) => {
    const { maxUser } = await auth.requireUser(request);
    if (!uploadRate.allow(maxUser.id)) throw appErrors.quotaExceeded('uploads_rate');
    await consumeUploadQuota(pool, maxUser.id, config.quotas.uploadsPerDay);

    let processed = null;
    try {
      const part = await request.file();
      if (!part) throw appErrors.validationField('file', 'File is required');
      processed = await storage.processImage(part.file);
      await pool.query(
        `INSERT INTO media_assets (id, user_id, file_path, mime_type, original_name, width, height, bytes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          processed.id,
          maxUser.id,
          processed.filePath,
          processed.mimeType,
          String(part.filename || 'photo').slice(0, 255),
          processed.width,
          processed.height,
          processed.bytes,
        ]
      );
      return { assetId: processed.id, width: processed.width, height: processed.height };
    } catch (error) {
      await releaseUploadQuota(pool, maxUser.id).catch(() => {});
      if (processed?.filePath) await storage.removeFile(processed.filePath).catch(() => {});
      if (isAppError(error)) throw error;
      if (error?.code === 'FST_REQ_FILE_TOO_LARGE' || error?.code === 'FST_FILES_LIMIT') {
        throw appErrors.mediaSize();
      }
      throw error;
    }
  });

  app.patch(
    '/api/listings/:id/sold',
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
      const { maxUser } = await auth.requireUser(request);
      const updated = await pool.query(
        'UPDATE listings SET is_sold = TRUE WHERE id = $1 AND user_id = $2 RETURNING id',
        [request.params.id, maxUser.id]
      );
      if (!updated.rows.length) throw appErrors.listingNotFound();
      if (queue) await enqueueMarkSold(queue, updated.rows[0].id);
      const row = await pool.query(`${LISTING_SELECT} WHERE l.id = $1`, [updated.rows[0].id]);
      return reply.code(202).send({ listing: mapListingRow(row.rows[0]) });
    }
  );

  app.delete(
    '/api/listings/:id',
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
      const { maxUser } = await auth.requireUser(request);
      const found = await pool.query(
        'SELECT id, max_message_id FROM listings WHERE id = $1 AND user_id = $2',
        [request.params.id, maxUser.id]
      );
      const listing = found.rows[0];
      if (!listing) throw appErrors.listingNotFound();

      const media = await pool.query(
        `SELECT m.id FROM listing_media lm
         JOIN media_assets m ON m.id = lm.asset_id
         WHERE lm.listing_id = $1`,
        [listing.id]
      );

      const client = await pool.connect();
      let removedFiles = [];
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM listing_media WHERE listing_id = $1', [listing.id]);
        await client.query('DELETE FROM listings WHERE id = $1 AND user_id = $2', [
          listing.id,
          maxUser.id,
        ]);
        if (media.rows.length) {
          const removed = await client.query(
            `DELETE FROM media_assets m
             WHERE m.id = ANY($1::uuid[])
               AND NOT EXISTS (SELECT 1 FROM listing_media lm WHERE lm.asset_id = m.id)
             RETURNING m.file_path`,
            [media.rows.map((row) => row.id)]
          );
          removedFiles = removed.rows.map((row) => row.file_path).filter(Boolean);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      for (const filePath of removedFiles) {
        await storage.removeFile(filePath).catch(() => {});
      }
      if (listing.max_message_id && queue) {
        await enqueueDeleteListing(queue, {
          listingId: Number(listing.id),
          maxMessageId: listing.max_message_id,
        });
      }
      return reply.code(204).send();
    }
  );

  app.get(
    '/api/listings/:id/status',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
      },
    },
    async (request) => {
    const { maxUser } = await auth.requireUser(request);
    const result = await pool.query(
      `SELECT id, status, moderation_status, moderation_reason, max_message_id, scheduled_publish_at
       FROM listings WHERE id = $1 AND user_id = $2`,
      [request.params.id, maxUser.id]
    );
    if (!result.rows.length) throw appErrors.listingNotFound();
    const row = result.rows[0];
    const window = await getPublicationWindow(pool);
    const scheduled = expectedPublicationAt(row, new Date(), window);
    return {
      id: Number(row.id),
      status: row.status,
      moderation_status: row.moderation_status,
      moderation_reason: row.moderation_reason || null,
      published: Boolean(row.max_message_id),
      scheduled_publish_at: scheduled ? scheduled.toISOString() : null,
    };
    }
  );
}