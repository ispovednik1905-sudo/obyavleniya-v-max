import fs from 'node:fs';
import { appErrors, fail } from '../errors.js';
import { adScheduleBodySchema, adSchedulePatchSchema, adTemplateBodySchema, adTemplatePatchSchema } from '../schemas.js';
import { isPathInside } from '../upload.js';
import { isValidTimezone } from '../content/scheduling.js';
import {
  MAX_AD_IMAGES,
  formatLocalDateTimeInput,
  isValidRecurrence,
  listAdChannels,
  normalizeAdChatIds,
  normalizeAdMedia,
  normalizeRecurrence,
  parsePublishAtLocal,
  publicAdMedia,
  publishAdScheduleNow,
} from '../content/ads.js';

function templateResponse(row) {
  return {
    id: Number(row.id),
    name: row.name || '',
    text: row.text || '',
    linksText: row.links_text || '',
    legalText: row.legal_text || '',
    media: publicAdMedia(row.media),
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
    media: publicAdMedia(row.media),
    maxChatIds: Array.isArray(row.max_chat_ids) ? row.max_chat_ids.map(String) : [],
    timezone: row.timezone || 'Asia/Krasnoyarsk',
    scheduleType: row.schedule_type,
    publishAt: row.publish_at || null,
    publishAtLocal: row.publish_at ? formatLocalDateTimeInput(row.publish_at, row.timezone) : '',
    recurrence: normalizeRecurrence(row.recurrence),
    pinDurationMinutes: Number(row.pin_duration_minutes) || 0,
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
      const body = request.body;
      const result = await pool.query(
        `INSERT INTO ad_templates (name, text, links_text, legal_text)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [
          String(body.name || '').trim(),
          String(body.text || '').trim(),
          String(body.linksText || '').trim(),
          String(body.legalText || '').trim(),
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
      if (!currentResult.rows.length) throw fail('ads.template_not_found', 404, 'Ad template not found');
      const fields = [];
      const values = [];
      const add = (column, value) => {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      };
      if (body.name !== undefined) add('name', String(body.name).trim());
      if (body.text !== undefined) add('text', String(body.text).trim());
      if (body.linksText !== undefined) add('links_text', String(body.linksText).trim());
      if (body.legalText !== undefined) add('legal_text', String(body.legalText).trim());
      if (!fields.length) throw appErrors.validation();
      fields.push('updated_at = NOW()');
      values.push(id);
      const result = await pool.query(
        `UPDATE ad_templates SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      await logAction(authInfo, 'ads.template.updated', 'ad_template', id, {
        fields: Object.keys(body),
      });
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
    if (media.length >= MAX_AD_IMAGES) {
      throw fail('ads.media_limit', 409, `At most ${MAX_AD_IMAGES} images are allowed`);
    }
    const file = await request.file();
    if (!file || !file.file) {
      return reply.code(400).send({ code: 'media.type', message: 'Image file is required' });
    }
    const processed = await storage.processImage(file.file);
    media.push({
      path: processed.filePath,
      mime: processed.mimeType,
      width: processed.width,
      height: processed.height,
    });
    const result = await pool.query(
      `UPDATE ad_templates SET media = $2::jsonb, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(media)]
    );
    await logAction(authInfo, 'ads.template.media', 'ad_template', id, { count: media.length });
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
    try {
      await fs.promises.access(item.path);
    } catch {
      throw appErrors.mediaMissing();
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=0, no-store');
    reply.type(item.mime || 'image/jpeg');
    return reply.send(fs.createReadStream(item.path));
  });

  app.get('/api/admin/ads/schedules', async (request) => {
    await admin(request);
    const schedules = await pool.query('SELECT * FROM ad_schedules ORDER BY id DESC');
    const publications = await pool.query(
      'SELECT * FROM ad_publications ORDER BY id DESC LIMIT 100'
    );
    return {
      schedules: schedules.rows.map(scheduleResponse),
      publications: publications.rows.map(publicationResponse),
    };
  });

  function resolveScheduleTiming(body, current = null) {
    const timezone = body.timezone !== undefined ? String(body.timezone) : current?.timezone || 'Asia/Krasnoyarsk';
    if (!isValidTimezone(timezone)) {
      throw appErrors.validationField('timezone', 'Invalid timezone');
    }
    const scheduleType =
      body.scheduleType !== undefined ? body.scheduleType : current?.schedule_type || 'once';
    const out = { timezone, scheduleType, publishAt: current?.publish_at || null, recurrence: current?.recurrence || {} };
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
      if (!isValidRecurrence(nextRecurrence)) {
        throw appErrors.validationField('recurrence', 'Invalid recurrence');
      }
      out.recurrence = normalizeRecurrence(nextRecurrence);
      out.publishAt = null;
    }
    return out;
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
      if (!maxChatIds.length) {
        throw appErrors.validationField('maxChatIds', 'At least one channel is required');
      }
      const timing = resolveScheduleTiming(body);
      const pinDurationMinutes = Number.isInteger(body.pinDurationMinutes)
        ? body.pinDurationMinutes
        : 0;
      const result = await pool.query(
        `INSERT INTO ad_schedules
           (template_id, name, text, links_text, legal_text, media, max_chat_ids, timezone,
            schedule_type, publish_at, recurrence, pin_duration_minutes, enabled, status)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8, $9, $10, $11::jsonb, $12, $13, $14)
         RETURNING *`,
        [
          template.id,
          String(body.name || '').trim() || template.name || '',
          template.text || '',
          template.links_text || '',
          template.legal_text || '',
          JSON.stringify(normalizeAdMedia(template.media)),
          maxChatIds,
          timing.timezone,
          timing.scheduleType,
          timing.publishAt,
          JSON.stringify(timing.recurrence),
          pinDurationMinutes,
          body.enabled ?? true,
          body.enabled === false ? 'paused' : 'active',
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
      if (body.templateId !== undefined && Number(body.templateId) !== Number(current.template_id)) {
        const templateResult = await pool.query('SELECT * FROM ad_templates WHERE id = $1', [body.templateId]);
        const template = templateResult.rows[0];
        if (!template) throw fail('ads.template_not_found', 404, 'Ad template not found');
        add('template_id', template.id);
        add('text', template.text || '');
        add('links_text', template.links_text || '');
        add('legal_text', template.legal_text || '');
        add('media', JSON.stringify(normalizeAdMedia(template.media)));
        if (body.name === undefined) add('name', template.name || current.name || '');
      }
      if (body.name !== undefined) add('name', String(body.name).trim());
      if (body.maxChatIds !== undefined) {
        const maxChatIds = normalizeAdChatIds(body.maxChatIds);
        if (!maxChatIds.length) {
          throw appErrors.validationField('maxChatIds', 'At least one channel is required');
        }
        add('max_chat_ids', maxChatIds);
      }
      const timingTouched =
        body.scheduleType !== undefined ||
        body.publishAtLocal !== undefined ||
        body.recurrence !== undefined ||
        body.timezone !== undefined;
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
      const result = await pool.query(
        `UPDATE ad_schedules SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      await logAction(authInfo, 'ads.schedule.updated', 'ad_schedule', id, {
        fields: Object.keys(body),
      });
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
