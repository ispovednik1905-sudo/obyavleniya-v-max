import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { appErrors } from '../errors.js';
import { verifyVideoPreviewToken } from '../media-links.js';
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

  app.get('/api/media/video/:id', async (request, reply) => {
    const videoId = Number(request.params.id);
    if (!Number.isInteger(videoId) || videoId <= 0) throw appErrors.mediaMissing();
    const token = String(request.query?.token || '');
    if (!verifyVideoPreviewToken(token, videoId, { secret: config.adminToken })) {
      throw appErrors.adminForbidden(401);
    }
    const result = await pool.query(
      'SELECT media_path, media_mime FROM content_video_queue WHERE id = $1',
      [videoId]
    );
    const row = result.rows[0];
    if (!row?.media_path) throw appErrors.mediaMissing();
    if (!isPathInside(config.mediaDirectory, row.media_path)) throw appErrors.mediaMissing();
    let stat;
    try {
      stat = await fsp.stat(row.media_path);
    } catch {
      throw appErrors.mediaMissing();
    }
    if (!stat.isFile()) throw appErrors.mediaMissing();

    const total = stat.size;
    const mime = row.media_mime || 'video/mp4';
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=0, no-store');
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Disposition', 'inline');
    reply.type(mime);

    const rangeHeader = request.headers.range;
    if (!rangeHeader) {
      reply.header('Content-Length', total);
      return reply.send(fs.createReadStream(row.media_path));
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
    if (!match) {
      reply.code(416).header('Content-Range', `bytes */${total}`);
      return reply.send();
    }
    let start;
    let end;
    if (match[1] === '' && match[2] === '') {
      reply.code(416).header('Content-Range', `bytes */${total}`);
      return reply.send();
    } else if (match[1] === '') {
      const suffix = Number(match[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? total - 1 : Number(match[2]);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      reply.code(416).header('Content-Range', `bytes */${total}`);
      return reply.send();
    }
    end = Math.min(end, total - 1);
    reply.code(206);
    reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
    reply.header('Content-Length', end - start + 1);
    return reply.send(fs.createReadStream(row.media_path, { start, end }));
  });
}