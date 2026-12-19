import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { appErrors } from '../errors.js';
import { isPathInside } from '../upload.js';

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function registerMediaRoutes(app, ctx) {
  const { pool, auth, config } = ctx;

  app.get(
    '/api/media/:assetId',
    {
      schema: {
        params: {
          type: 'object',
          properties: { assetId: { type: 'string' } },
          required: ['assetId'],
        },
      },
    },
    async (request, reply) => {
      const assetId = String(request.params.assetId);
      if (!UUID_PATTERN.test(assetId)) throw appErrors.mediaMissing();

      const result = await pool.query(
        `SELECT m.id, m.user_id, m.file_path, m.mime_type,
                l.status AS listing_status, l.moderation_status AS listing_moderation
         FROM media_assets m
         LEFT JOIN LATERAL (
           SELECT linked.status, linked.moderation_status
           FROM listing_media lm
           JOIN listings linked ON linked.id = lm.listing_id
           WHERE lm.asset_id = m.id
           ORDER BY lm.position
           LIMIT 1
         ) l ON TRUE
         WHERE m.id = $1`,
        [assetId]
      );
      const asset = result.rows[0];
      if (!asset) throw appErrors.mediaMissing();

      const publiclyVisible =
        asset.listing_status === 'published' &&
        ['approved', 'pending'].includes(asset.listing_moderation);
      let allowed = publiclyVisible;
      if (!allowed) {
        const viewer = await auth.optional(request);
        allowed = Boolean(viewer && viewer.maxUser.id === asset.user_id);
      }
      if (!allowed) throw appErrors.mediaMissing();
      if (!isPathInside(config.mediaDirectory, asset.file_path)) throw appErrors.mediaMissing();

      try {
        await fsp.access(asset.file_path);
      } catch {
        throw appErrors.mediaMissing();
      }

      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header(
        'Cache-Control',
        publiclyVisible
          ? 'public, max-age=31536000, immutable'
          : 'private, max-age=0, no-store'
      );
      reply.type(asset.mime_type);
      return reply.send(fs.createReadStream(asset.file_path));
    }
  );
}