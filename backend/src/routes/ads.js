import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { appErrors, fail } from '../errors.js';
import {
  adScheduleBodySchema,
  adSchedulePatchSchema,
  adTemplateBodySchema,
  adTemplatePatchSchema,
  advertiserBodySchema,
  advertiserPatchSchema,
} from '../schemas.js';
import { isPathInside } from '../upload.js';
import { isValidTimezone } from '../content/scheduling.js';
import { AD_STUDIO_GUIDE } from '../content/ad-studio-guide.js';
import { renderAdGuidePdf } from '../content/ad-guide-pdf.js';
import {
  AD_CATEGORIES,
  AD_VIDEO_EXTENSIONS,
  MAX_AD_IMAGES,
  MAX_AD_MEDIA,
  MAX_AD_VIDEOS,
  MAX_AD_VIDEO_BYTES,
  buildLegalBlock,
  formatLocalDateTimeInput,
  isValidRecurrence,
  listAdChannels,
  mediaCounts,
  normalizeAdChatIds,
  normalizeAdMedia,
  normalizeRecurrence,
  parsePublishAtLocal,
  publicAdMedia,
  publishAdScheduleNow,
  validateAdCompliance,
} from '../content/ads.js';

function templateResponse(row) {
  return {
    id: Number(row.id),
    name: row.name || '',
    text: row.text || '',
    linksText: row.links_text || '',
    legalText: row.legal_text || '',
    advertiserId: row.advertiser_id ? Number(row.advertiser_id) : null,
    category: row.category || 'goods',
    subcategory: row.subcategory || '',
    erid: row.erid || '',
    disclaimers: row.disclaimers || '',
    licenseInfo: row.license_info || '',
    registrationInfo: row.registration_info || '',
    offerConditions: row.offer_conditions || '',
    partnerMaterial: Boolean(row.partner_material),
    media: publicAdMedia(row.media),
    mediaCounts: mediaCounts(row.media),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function scheduleResponse(row) {
  return {
    id: Number(row.id),
    templateId: row.template_id ? Number(row.template_id) : null,
    name: row.name || '',
    text: row.text || '',
    linksText: row.links_text || '',
    legalText: row.legal_text || '',
    advertiserId: row.advertiser_id ? Number(row.advertiser_id) : null,
    category: row.category || 'goods',
    subcategory: row.subcategory || '',
    erid: row.erid || '',
    disclaimers: row.disclaimers || '',
    licenseInfo: row.license_info || '',
    registrationInfo: row.registration_info || '',
    offerConditions: row.offer_conditions || '',
    partnerMaterial: Boolean(row.partner_material),
    media: publicAdMedia(row.media),
    mediaCounts: mediaCounts(row.media),
    maxChatIds: Array.isArray(row.max_chat_ids) ? row.max_chat_ids.map(String) : [],
    timezone: row.timezone || 'Asia/Krasnoyarsk',
    scheduleType: row.schedule_type,
    publishAt: row.publish_at || null,
    publishAtLocal: row.publish_at ? formatLocalDateTimeInput(row.publish_at, row.timezone) : '',
    recurrence: normalizeRecurrence(row.recurrence),
    pinDurationMinutes: Number(row.pin_duration_minutes) || 0,
    pinUntil: row.pin_until || null,
    pinUntilLocal: row.pin_until ? formatLocalDateTimeInput(row.pin_until, row.timezone) : '',
    enabled: Boolean(row.enabled),
    status: row.status,
    lastSlotKey: row.last_slot_key || null,
    lastPublishedAt: row.last_published_at || null,
    lastError: row.last_error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function publicationResponse(row) {
  return {
    id: Number(row.id),
    scheduleId: Number(row.schedule_id),
    templateId: row.template_id ? Number(row.template_id) : null,
    maxChatId: String(row.max_chat_id),
    scheduledFor: row.scheduled_for,
    status: row.status,
    attempts: Number(row.attempts) || 0,
    maxMessageId: row.max_message_id || null,
    pinnedUntil: row.pinned_until || null,
    unpinnedAt: row.unpinned_at || null,
    error: row.error || null,
    sentAt: row.sent_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function advertiserResponse(row) {
  return {
    id: Number(row.id),
    type: row.type || 'legal',
    name: row.name || '',
    inn: row.inn || '',
    ogrn: row.ogrn || '',
    site: row.site || '',
    address: row.address || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function ensureMediaUnused(pool, storage, mediaPath) {
  if (!mediaPath) return;
  const used = await pool
    .query(
      `SELECT 1 FROM ad_schedules
       WHERE EXISTS (
         SELECT 1 FROM jsonb_array_elements(media) AS item
         WHERE item->>'path' = $1
       )
       LIMIT 1`,
      [mediaPath]
    )
    .catch(() => ({ rows: [] }));
  if (!used.rows.length) {
    await storage?.removeFile?.(mediaPath).catch(() => {});
  }
}

async function loadAdvertiser(pool, advertiserId) {
  if (!advertiserId) return null;
  const result = await pool.query('SELECT * FROM advertisers WHERE id = $1', [advertiserId]);
  return result.rows[0] || null;
}

function templateInputFromBody(body, current = {}) {
  return {
    name: body.name !== undefined ? String(body.name).trim() : current.name || '',
    text: body.text !== undefined ? String(body.text).trim() : current.text || '',
    links_text: body.linksText !== undefined ? String(body.linksText).trim() : current.links_text || '',
    advertiser_id: body.advertiserId !== undefined ? body.advertiserId : current.advertiser_id || null,
    category: body.category !== undefined ? body.category : current.category || 'goods',
    subcategory: body.subcategory !== undefined ? String(body.subcategory).trim() : current.subcategory || '',
    erid: body.erid !== undefined ? String(body.erid).trim() : current.erid || '',
    disclaimers: body.disclaimers !== undefined ? String(body.disclaimers).trim() : current.disclaimers || '',
    license_info: body.licenseInfo !== undefined ? String(body.licenseInfo).trim() : current.license_info || '',
    registration_info:
      body.registrationInfo !== undefined ? String(body.registrationInfo).trim() : current.registration_info || '',
    offer_conditions:
      body.offerConditions !== undefined ? String(body.offerConditions).trim() : current.offer_conditions || '',
    partner_material:
      body.partnerMaterial !== undefined ? Boolean(body.partnerMaterial) : Boolean(current.partner_material),
  };
}

function withLegalText(input, advertiser) {
  return { ...input, legal_text: buildLegalBlock(advertiser, input.erid) };
}

export function registerAdsRoutes(app, ctx) {
  const { pool, config, auth, storage } = ctx;

  async function admin(request) {
    return auth.requireRole(request, ['admin']);
  }

  async function logAction(authInfo, action, entity, entityId, payload = {}) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          authInfo.maxUserId || 'admin-token',
          action,
          entity,
          entityId ? String(entityId) : null,
          JSON.stringify(payload),
        ]
      )
      .catch(() => {});
  }

  app.get('/api/admin/ads/channels', async (request) => {
    await admin(request);
    const refresh = request.query?.refresh === '1' || request.query?.refresh === 'true';
    const channels = await listAdChannels(ctx, { refresh });
    return { channels };
  });

  app.get('/api/admin/ads/guide', async (request) => {
    await admin(request);
    return { title: 'Инструкция по рекламной студии', markdown: AD_STUDIO_GUIDE };
  });

  async function sendGuidePdf(reply) {
    const pdf = await renderAdGuidePdf(AD_STUDIO_GUIDE);
    reply.header('Content-Disposition', 'attachment; filename="ad-studio-guide.pdf"');
    reply.type('application/pdf');
    return reply.send(pdf);
  }

  app.get('/api/admin/ads/guide/download.pdf', async (request, reply) => {
    await admin(request);
    return sendGuidePdf(reply);
  });

  app.get('/api/admin/ads/guide/download', async (request, reply) => {
    await admin(request);
    if (request.query?.format === 'pdf') return sendGuidePdf(reply);
    reply.header('Content-Disposition', 'attachment; filename="ad-studio-guide.md"');
    reply.type('text/markdown; charset=utf-8');
    return reply.send(AD_STUDIO_GUIDE);
  });

  app.get('/api/admin/ads/advertisers', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM advertisers ORDER BY id DESC');
    return { advertisers: result.rows.map(advertiserResponse) };
  });

  app.post(
    '/api/admin/ads/advertisers',
    { schema: { body: advertiserBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      const result = await pool.query(
        `INSERT INTO advertisers (type, name, inn, ogrn, site, address)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          body.type || 'legal',
          String(body.name || '').trim(),
          String(body.inn || '').trim(),
          String(body.ogrn || '').trim(),
          String(body.site || '').trim(),
          String(body.address || '').trim(),
        ]
      );
      await logAction(authInfo, 'ads.advertiser.created', 'advertiser', result.rows[0].id);
      return reply.code(201).send({ advertiser: advertiserResponse(result.rows[0]) });
    }
  );

  app.patch(
    '/api/admin/ads/advertisers/:id',
    { schema: { body: advertiserPatchSchema } },
    async (request) => {
      const authInfo = await admin(request);
      const id = Number(request.params.id);
      const body = request.body;
      const current = await pool.query('SELECT * FROM advertisers WHERE id = $1', [id]);
      if (!current.rows.length) throw fail('ads.advertiser_not_found', 404, 'Advertiser not found');
      const fields = [];
      const values = [];
      const add = (column, value) => {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      };
      if (body.type !== undefined) add('type', body.type);
      if (body.name !== undefined) add('name', String(body.name).trim());
      if (body.inn !== undefined) add('inn', String(body.inn).trim());
      if (body.ogrn !== undefined) add('ogrn', String(body.ogrn).trim());
      if (body.site !== undefined) add('site', String(body.site).trim());
      if (body.address !== undefined) add('address', String(body.address).trim());
      if (!fields.length) throw appErrors.validation();
      fields.push('updated_at = NOW()');
      values.push(id);
      const result = await pool.query(
        `UPDATE advertisers SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      await logAction(authInfo, 'ads.advertiser.updated', 'advertiser', id, { fields: Object.keys(body) });
      return { advertiser: advertiserResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/ads/advertisers/:id', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const existing = await pool.query('SELECT id FROM advertisers WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('ads.advertiser_not_found', 404, 'Advertiser not found');
    await pool.query('DELETE FROM advertisers WHERE id = $1', [id]);
    await logAction(authInfo, 'ads.advertiser.deleted', 'advertiser', id);
    return { ok: true };
  });

  app.get('/api/admin/ads/templates', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM ad_templates ORDER BY id DESC');
    return { templates: result.rows.map(templateResponse) };
  });

  app.post(
    '/api/admin/ads/templates',
    { schema: { body: adTemplateBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const input = templateInputFromBody(request.body);
      if (!AD_CATEGORIES.has(input.category)) {
        throw appErrors.validationField('category', 'Invalid category');
      }
      const advertiser = await loadAdvertiser(pool, input.advertiser_id);
      const withLegal = withLegalText(input, advertiser);
      const result = await pool.query(
        `INSERT INTO ad_templates
           (name, text, links_text, legal_text, advertiser_id, category, subcategory, erid,
            disclaimers, license_info, registration_info, offer_conditions, partner_material)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *`,
        [
          withLegal.name,
          withLegal.text,
          withLegal.links_text,
          withLegal.legal_text,
          withLegal.advertiser_id,
          withLegal.category,
          withLegal.subcategory,
          withLegal.erid,
          withLegal.disclaimers,
          withLegal.license_info,
          withLegal.registration_info,
          withLegal.offer_conditions,
          withLegal.partner_material,
        ]
      );
      await logAction(authInfo, 'ads.template.created', 'ad_template', result.rows[0].id);
      return reply.code(201).send({ template: templateResponse(result.rows[0]) });
    }
  );

  app.patch(
    '/api/admin/ads/templates/:id',
    { schema: { body: adTemplatePatchSchema } },
    async (request) => {
      const authInfo = await admin(request);
      const id = Number(request.params.id);
      const body = request.body;
      const currentResult = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [id]);
      const current = currentResult.rows[0];
      if (!current) throw fail('ads.template_not_found', 404, 'Ad template not found');
      const input = templateInputFromBody(body, current);
      if (!AD_CATEGORIES.has(input.category)) {
        throw appErrors.validationField('category', 'Invalid category');
      }
      const advertiser = await loadAdvertiser(pool, input.advertiser_id);
      const withLegal = withLegalText(input, advertiser);
      const result = await pool.query(
        `UPDATE ad_templates
         SET name = $2, text = $3, links_text = $4, legal_text = $5, advertiser_id = $6,
             category = $7, subcategory = $8, erid = $9, disclaimers = $10, license_info = $11,
             registration_info = $12, offer_conditions = $13, partner_material = $14, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [
          id,
          withLegal.name,
          withLegal.text,
          withLegal.links_text,
          withLegal.legal_text,
          withLegal.advertiser_id,
          withLegal.category,
          withLegal.subcategory,
          withLegal.erid,
          withLegal.disclaimers,
          withLegal.license_info,
          withLegal.registration_info,
          withLegal.offer_conditions,
          withLegal.partner_material,
        ]
      );
      await logAction(authInfo, 'ads.template.updated', 'ad_template', id, { fields: Object.keys(body) });
      return { template: templateResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/ads/templates/:id', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const existing = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('ads.template_not_found', 404, 'Ad template not found');
    const media = normalizeAdMedia(existing.rows[0].media);
    await pool.query('DELETE FROM ad_templates WHERE id = $1', [id]);
    for (const item of media) await ensureMediaUnused(pool, storage, item.path);
    await logAction(authInfo, 'ads.template.deleted', 'ad_template', id);
    return { ok: true };
  });

  app.post('/api/admin/ads/templates/:id/media', async (request, reply) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const existing = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('ads.template_not_found', 404, 'Ad template not found');
    const media = normalizeAdMedia(existing.rows[0].media);
    const counts = mediaCounts(media);
    const kind = request.query?.kind === 'video' ? 'video' : 'image';
    if (kind === 'video') {
      if (counts.videos >= MAX_AD_VIDEOS) throw fail('ads.video_limit', 409, 'At most 2 videos are allowed');
      if (counts.total >= MAX_AD_MEDIA) throw fail('ads.media_limit', 409, 'At most 12 media files are allowed');
    } else {
      if (counts.images >= MAX_AD_IMAGES) throw fail('ads.photo_limit', 409, 'At most 10 photos are allowed');
      if (counts.total >= MAX_AD_MEDIA) throw fail('ads.media_limit', 409, 'At most 12 media files are allowed');
    }
    const limitBytes = kind === 'video' ? MAX_AD_VIDEO_BYTES : config.mediaMaxBytes;
    const file = await request.file({ limits: { fileSize: limitBytes } });
    if (!file || !file.file) {
      return reply.code(400).send({ code: 'media.type', message: 'File is required' });
    }
    let item;
    if (kind === 'video') {
      const originalName = path.basename(String(file.filename || 'video.mp4'));
      const ext = path.extname(originalName).slice(1).toLowerCase();
      const mime = AD_VIDEO_EXTENSIONS.get(ext);
      if (!mime) throw fail('ads.video_format', 400, 'Allowed video formats: MP4, MOV, MKV, WEBM');
      await storage.ensureDirectories();
      const filePath = path.join(storage.mediaDirectory, `${crypto.randomUUID()}.${ext}`);
      try {
        await pipeline(file.file, fs.createWriteStream(filePath, { mode: 0o600 }));
        if (file.file.truncated) throw appErrors.mediaSize();
        const stat = await fsp.stat(filePath);
        if (stat.size > MAX_AD_VIDEO_BYTES) throw appErrors.mediaSize();
        item = {
          kind: 'video',
          path: filePath,
          mime,
          width: null,
          height: null,
          size: stat.size,
          originalName,
        };
      } catch (error) {
        await fsp.rm(filePath, { force: true }).catch(() => {});
        throw error;
      }
    } else {
      const processed = await storage.processImage(file.file);
      item = {
        kind: 'image',
        path: processed.filePath,
        mime: processed.mimeType,
        width: processed.width,
        height: processed.height,
        size: processed.bytes,
        originalName: path.basename(String(file.filename || 'image')),
      };
    }
    media.push(item);
    const result = await pool.query(
      `UPDATE ad_templates SET media = $2::jsonb, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(media)]
    );
    await logAction(authInfo, 'ads.template.media', 'ad_template', id, { count: media.length, kind });
    return { template: templateResponse(result.rows[0]) };
  });

  app.delete('/api/admin/ads/templates/:id/media/:index', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const index = Number(request.params.index);
    const existing = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('ads.template_not_found', 404, 'Ad template not found');
    const media = normalizeAdMedia(existing.rows[0].media);
    if (!Number.isInteger(index) || index < 0 || index >= media.length) {
      throw fail('ads.media_not_found', 404, 'Ad media not found');
    }
    const [removed] = media.splice(index, 1);
    const result = await pool.query(
      `UPDATE ad_templates SET media = $2::jsonb, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(media)]
    );
    await ensureMediaUnused(pool, storage, removed.path);
    await logAction(authInfo, 'ads.template.media_deleted', 'ad_template', id, { index });
    return { template: templateResponse(result.rows[0]) };
  });

  app.get('/api/admin/ads/templates/:id/media/:index', async (request, reply) => {
    await admin(request);
    const id = Number(request.params.id);
    const index = Number(request.params.index);
    const existing = await pool.query('SELECT media FROM ad_templates WHERE id = $1', [id]);
    const row = existing.rows[0];
    const media = normalizeAdMedia(row?.media);
    const item = Number.isInteger(index) ? media[index] : null;
    if (!item || !isPathInside(config.mediaDirectory, item.path)) {
      throw appErrors.mediaMissing();
    }
    let stat;
    try {
      stat = await fsp.stat(item.path);
    } catch {
      throw appErrors.mediaMissing();
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=0, no-store');
    reply.header('Accept-Ranges', 'bytes');
    reply.type(item.mime || (item.kind === 'video' ? 'video/mp4' : 'image/jpeg'));
    const range = String(request.headers.range || '');
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        reply.code(416).header('Content-Range', `bytes */${stat.size}`);
        return reply.send();
      }
      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      reply.header('Content-Length', String(end - start + 1));
      return reply.send(fs.createReadStream(item.path, { start, end }));
    }
    reply.header('Content-Length', String(stat.size));
    return reply.send(fs.createReadStream(item.path));
  });

  app.get('/api/admin/ads/schedules', async (request) => {
    await admin(request);
    const schedules = await pool.query('SELECT * FROM ad_schedules ORDER BY id DESC');
    const publications = await pool.query('SELECT * FROM ad_publications ORDER BY id DESC LIMIT 100');
    return {
      schedules: schedules.rows.map(scheduleResponse),
      publications: publications.rows.map(publicationResponse),
    };
  });

  function resolveScheduleTiming(body, current = null) {
    const timezone = body.timezone !== undefined ? String(body.timezone) : current?.timezone || 'Asia/Krasnoyarsk';
    if (!isValidTimezone(timezone)) throw appErrors.validationField('timezone', 'Invalid timezone');
    const scheduleType = body.scheduleType !== undefined ? body.scheduleType : current?.schedule_type || 'once';
    const out = {
      timezone,
      scheduleType,
      publishAt: current?.publish_at || null,
      recurrence: current?.recurrence || {},
      pinUntil: current?.pin_until || null,
    };
    if (scheduleType === 'once') {
      if (body.publishAtLocal !== undefined) {
        const parsed = parsePublishAtLocal(body.publishAtLocal, timezone);
        if (!parsed) throw appErrors.validationField('publishAtLocal', 'Invalid date and time');
        out.publishAt = parsed;
      } else if (!current?.publish_at) {
        throw appErrors.validationField('publishAtLocal', 'Date and time are required');
      }
      out.recurrence = {};
    } else {
      const nextRecurrence = body.recurrence !== undefined ? body.recurrence : current?.recurrence;
      if (!isValidRecurrence(nextRecurrence)) throw appErrors.validationField('recurrence', 'Invalid recurrence');
      out.recurrence = normalizeRecurrence(nextRecurrence);
      out.publishAt = null;
    }
    if (body.pinUntilLocal !== undefined) {
      if (!body.pinUntilLocal) out.pinUntil = null;
      else {
        const parsed = parsePublishAtLocal(body.pinUntilLocal, timezone);
        if (!parsed) throw appErrors.validationField('pinUntilLocal', 'Invalid pin date and time');
        out.pinUntil = parsed;
      }
    }
    return out;
  }

  async function assertCompliant(input, advertiser) {
    const compliance = validateAdCompliance(input, advertiser);
    if (!compliance.ok) {
      throw fail('ads.compliance_failed', 422, compliance.errors.join(', '));
    }
    return compliance;
  }

  app.post(
    '/api/admin/ads/schedules',
    { schema: { body: adScheduleBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      const templateResult = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [body.templateId]);
      const template = templateResult.rows[0];
      if (!template) throw fail('ads.template_not_found', 404, 'Ad template not found');
      const maxChatIds = normalizeAdChatIds(body.maxChatIds);
      if (!maxChatIds.length) throw appErrors.validationField('maxChatIds', 'At least one channel is required');
      const timing = resolveScheduleTiming(body);
      const advertiser = await loadAdvertiser(pool, template.advertiser_id);
      await assertCompliant(template, advertiser);
      const legalText = buildLegalBlock(advertiser, template.erid);
      const pinDurationMinutes = Number.isInteger(body.pinDurationMinutes) ? body.pinDurationMinutes : 0;
      const result = await pool.query(
        `INSERT INTO ad_schedules
           (template_id, name, text, links_text, legal_text, media, max_chat_ids, timezone,
            schedule_type, publish_at, recurrence, pin_duration_minutes, pin_until, enabled, status,
            advertiser_id, category, subcategory, erid, disclaimers, license_info, registration_info,
            offer_conditions, partner_material)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8, $9, $10, $11::jsonb, $12, $13, $14, $15,
                 $16, $17, $18, $19, $20, $21, $22, $23, $24)
         RETURNING *`,
        [
          template.id,
          String(body.name || '').trim() || template.name || '',
          template.text || '',
          template.links_text || '',
          legalText,
          JSON.stringify(normalizeAdMedia(template.media)),
          maxChatIds,
          timing.timezone,
          timing.scheduleType,
          timing.publishAt,
          JSON.stringify(timing.recurrence),
          pinDurationMinutes,
          timing.pinUntil,
          body.enabled ?? true,
          body.enabled === false ? 'paused' : 'active',
          template.advertiser_id,
          template.category || 'goods',
          template.subcategory || '',
          template.erid || '',
          template.disclaimers || '',
          template.license_info || '',
          template.registration_info || '',
          template.offer_conditions || '',
          Boolean(template.partner_material),
        ]
      );
      const saved = result.rows[0];
      await logAction(authInfo, 'ads.schedule.created', 'ad_schedule', saved.id, {
        templateId: template.id,
        maxChatIds,
        scheduleType: timing.scheduleType,
      });
      return reply.code(201).send({ schedule: scheduleResponse(saved) });
    }
  );

  app.patch(
    '/api/admin/ads/schedules/:id',
    { schema: { body: adSchedulePatchSchema } },
    async (request) => {
      const authInfo = await admin(request);
      const id = Number(request.params.id);
      const body = request.body;
      const currentResult = await pool.query('SELECT * FROM ad_schedules WHERE id = $1', [id]);
      const current = currentResult.rows[0];
      if (!current) throw fail('ads.schedule_not_found', 404, 'Ad schedule not found');
      const fields = [];
      const values = [];
      const add = (column, value) => {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      };
      let nextAdvertiserId = current.advertiser_id;
      let nextErid = current.erid;
      const candidate = { ...current };
      if (body.templateId !== undefined && Number(body.templateId) !== Number(current.template_id)) {
        const templateResult = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [body.templateId]);
        const template = templateResult.rows[0];
        if (!template) throw fail('ads.template_not_found', 404, 'Ad template not found');
        nextAdvertiserId = template.advertiser_id;
        nextErid = template.erid || '';
        Object.assign(candidate, {
          template_id: template.id,
          text: template.text || '',
          links_text: template.links_text || '',
          legal_text: template.legal_text || '',
          media: template.media || [],
          advertiser_id: template.advertiser_id,
          category: template.category || 'goods',
          subcategory: template.subcategory || '',
          erid: template.erid || '',
          disclaimers: template.disclaimers || '',
          license_info: template.license_info || '',
          registration_info: template.registration_info || '',
          offer_conditions: template.offer_conditions || '',
          partner_material: Boolean(template.partner_material),
        });
        add('template_id', template.id);
        add('text', template.text || '');
        add('links_text', template.links_text || '');
        add('legal_text', template.legal_text || '');
        add('media', JSON.stringify(normalizeAdMedia(template.media)));
        add('advertiser_id', template.advertiser_id);
        add('category', template.category || 'goods');
        add('subcategory', template.subcategory || '');
        add('erid', nextErid);
        add('disclaimers', template.disclaimers || '');
        add('license_info', template.license_info || '');
        add('registration_info', template.registration_info || '');
        add('offer_conditions', template.offer_conditions || '');
        add('partner_material', Boolean(template.partner_material));
        if (body.name === undefined) add('name', template.name || current.name || '');
      }
      if (body.name !== undefined) add('name', String(body.name).trim());
      if (body.maxChatIds !== undefined) {
        const maxChatIds = normalizeAdChatIds(body.maxChatIds);
        if (!maxChatIds.length) throw appErrors.validationField('maxChatIds', 'At least one channel is required');
        add('max_chat_ids', maxChatIds);
      }
      const timingTouched =
        body.scheduleType !== undefined ||
        body.publishAtLocal !== undefined ||
        body.recurrence !== undefined ||
        body.timezone !== undefined ||
        body.pinUntilLocal !== undefined;
      if (timingTouched) {
        const timing = resolveScheduleTiming(body, current);
        const currentPublishAt = current.publish_at ? new Date(current.publish_at).getTime() : null;
        const nextPublishAt = timing.publishAt ? new Date(timing.publishAt).getTime() : null;
        const publishAtChanged = currentPublishAt !== nextPublishAt;
        const recurrenceChanged =
          JSON.stringify(normalizeRecurrence(current.recurrence)) !==
          JSON.stringify(normalizeRecurrence(timing.recurrence));
        const scheduleTypeChanged = timing.scheduleType !== current.schedule_type;
        add('timezone', timing.timezone);
        add('schedule_type', timing.scheduleType);
        add('publish_at', timing.publishAt);
        add('recurrence', JSON.stringify(timing.recurrence));
        add('pin_until', timing.pinUntil);
        if (publishAtChanged || recurrenceChanged || scheduleTypeChanged) {
          add('last_slot_key', null);
          if (current.status === 'done') add('status', 'active');
        }
      }
      if (body.pinDurationMinutes !== undefined) add('pin_duration_minutes', body.pinDurationMinutes);
      if (body.enabled !== undefined) {
        add('enabled', body.enabled);
        if (body.enabled === true && current.status === 'paused') add('status', 'active');
        if (body.enabled === false && current.status === 'active') add('status', 'paused');
      }
      if (!fields.length) throw appErrors.validation();
      fields.push('updated_at = NOW()');
      values.push(id);
      candidate.advertiser_id = nextAdvertiserId;
      candidate.erid = nextErid;
      const advertiser = await loadAdvertiser(pool, nextAdvertiserId);
      await assertCompliant(candidate, advertiser);
      const result = await pool.query(
        `UPDATE ad_schedules SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      await logAction(authInfo, 'ads.schedule.updated', 'ad_schedule', id, { fields: Object.keys(body) });
      return { schedule: scheduleResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/ads/schedules/:id', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    const existing = await pool.query('SELECT id FROM ad_schedules WHERE id = $1', [id]);
    if (!existing.rows.length) throw fail('ads.schedule_not_found', 404, 'Ad schedule not found');
    await pool.query('DELETE FROM ad_schedules WHERE id = $1', [id]);
    await logAction(authInfo, 'ads.schedule.deleted', 'ad_schedule', id);
    return { ok: true };
  });

  app.post('/api/admin/ads/schedules/:id/run', async (request) => {
    const authInfo = await admin(request);
    const id = Number(request.params.id);
    let result;
    try {
      result = await publishAdScheduleNow(ctx, id);
    } catch (error) {
      throw fail(error?.message === 'ads.no_channels' ? 'ads.no_channels' : 'ads.run_failed', 502, String(error?.message || error));
    }
    if (!result) throw fail('ads.schedule_not_found', 404, 'Ad schedule not found');
    await logAction(authInfo, 'ads.schedule.run', 'ad_schedule', id, {
      ok: result.results.every((item) => item.ok),
    });
    return { ok: result.results.every((item) => item.ok), results: result.results };
  });
}
