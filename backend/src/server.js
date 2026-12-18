import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { CATEGORIES } from './categories.js';
import { publishListing, uploadImage, verifyInitData } from './max.js';
import { initializeSyncQueue } from './sync-queue.js';
import { matchesHashtag } from './sync-platforms.js';

if (!config.databaseUrl) throw new Error('DATABASE_URL is required');

const fastify = Fastify({ logger: true });
await fastify.register(cors, { origin: true });
await fastify.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 10 } });

const pool = new pg.Pool({ connectionString: config.databaseUrl });
const mediaDirectory = path.resolve(config.mediaDirectory);
const syncService = await initializeSyncQueue(pool, config);
fastify.addHook('onClose', async () => {
  if (syncService) await syncService.close();
  await pool.end();
});

function getUser(request) {
  const initData = request.headers['x-max-init-data'];
  return verifyInitData(Array.isArray(initData) ? initData[0] : initData, config.botToken, config.nodeEnv);
}

function secureStringEqual(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

function isAdmin(request) {
  const authorization = request.headers.authorization || '';
  const match = /^Bearer (.+)$/.exec(authorization);
  return Boolean(match && secureStringEqual(match[1], config.adminToken));
}

function validRuleInput(input, partial = false) {
  const errors = [];
  if (!partial || input.maxChatId !== undefined) {
    if (typeof input.maxChatId !== 'string' || !/^\d{1,30}$/.test(input.maxChatId)) errors.push('maxChatId должен быть числовым ID MAX-чата');
  }
  if (!partial || input.vkGroupId !== undefined) {
    const id = Number(input.vkGroupId);
    if (!Number.isSafeInteger(id) || id <= 0) errors.push('vkGroupId должен быть положительным числом');
  }
  if (!partial || input.direction !== undefined) {
    if (!['max_to_vk', 'vk_to_max', 'both'].includes(input.direction)) errors.push('Недопустимое направление синхронизации');
  }
  if (input.vkHashtag !== undefined && (typeof input.vkHashtag !== 'string' || !/^#[\p{L}\p{N}_]{1,64}$/u.test(input.vkHashtag))) {
    errors.push('Хэштег должен состоять из # и букв, цифр или подчёркивания');
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') errors.push('enabled должен быть boolean');
  return errors;
}

function ruleResponse(row) {
  return {
    id: row.id,
    maxChatId: row.max_chat_id,
    vkGroupId: row.vk_group_id,
    direction: row.direction,
    vkHashtag: row.vk_hashtag,
    enabled: row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

fastify.get('/api/health', async () => ({ ok: true }));
fastify.get('/api/categories', async () => CATEGORIES);

fastify.get('/api/sync-rules', async (request, reply) => {
  if (!isAdmin(request)) return reply.code(401).send({ error: 'Требуется токен администратора' });
  const result = await pool.query('SELECT * FROM sync_rules ORDER BY created_at DESC');
  return { rules: result.rows.map(ruleResponse), syncEnabled: Boolean(syncService) };
});

fastify.post('/api/sync-rules', async (request, reply) => {
  if (!isAdmin(request)) return reply.code(401).send({ error: 'Требуется токен администратора' });
  const body = request.body || {};
  const errors = validRuleInput(body);
  if (errors.length) return reply.code(400).send({ error: errors.join('; ') });
  try {
    const result = await pool.query(
      `INSERT INTO sync_rules (max_chat_id, vk_group_id, direction, vk_hashtag)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [body.maxChatId, Number(body.vkGroupId), body.direction, body.vkHashtag || '#объявление']
    );
    return reply.code(201).send({ rule: ruleResponse(result.rows[0]) });
  } catch (error) {
    if (error.code === '23505') return reply.code(409).send({ error: 'Правило для этой пары групп уже существует' });
    throw error;
  }
});

fastify.patch('/api/sync-rules/:id', async (request, reply) => {
  if (!isAdmin(request)) return reply.code(401).send({ error: 'Требуется токен администратора' });
  const id = String(request.params.id);
  if (!/^\d+$/.test(id)) return reply.code(400).send({ error: 'Некорректный ID правила' });
  const body = request.body || {};
  const allowedFields = new Set(['direction', 'vkHashtag', 'enabled']);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    return reply.code(400).send({ error: 'Разрешено изменять только направление, хэштег и статус правила' });
  }
  const errors = validRuleInput(body, true);
  if (errors.length) return reply.code(400).send({ error: errors.join('; ') });

  const fields = [];
  const values = [];
  const add = (name, value) => {
    values.push(value);
    fields.push(`${name} = $${values.length}`);
  };
  if (body.direction !== undefined) add('direction', body.direction);
  if (body.vkHashtag !== undefined) add('vk_hashtag', body.vkHashtag);
  if (body.enabled !== undefined) add('enabled', body.enabled);
  if (!fields.length) return reply.code(400).send({ error: 'Нет полей для изменения' });
  fields.push('updated_at = NOW()');
  values.push(id);
  const result = await pool.query(
    `UPDATE sync_rules SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values
  );
  if (!result.rows.length) return reply.code(404).send({ error: 'Правило не найдено' });
  return { rule: ruleResponse(result.rows[0]) };
});

fastify.delete('/api/sync-rules/:id', async (request, reply) => {
  if (!isAdmin(request)) return reply.code(401).send({ error: 'Требуется токен администратора' });
  const id = String(request.params.id);
  if (!/^\d+$/.test(id)) return reply.code(400).send({ error: 'Некорректный ID правила' });
  const result = await pool.query('DELETE FROM sync_rules WHERE id = $1 RETURNING id', [id]);
  if (!result.rows.length) return reply.code(404).send({ error: 'Правило не найдено' });
  return reply.code(204).send();
});

fastify.get('/api/sync-logs', async (request, reply) => {
  if (!isAdmin(request)) return reply.code(401).send({ error: 'Требуется токен администратора' });
  const result = await pool.query(
    `SELECT id, rule_id, source_platform, source_id, target_platform, target_id,
            status, error_message, created_at
     FROM sync_logs ORDER BY created_at DESC LIMIT 100`
  );
  return { logs: result.rows };
});

fastify.post('/webhook/vk', async (request, reply) => {
  const event = request.body || {};
  if (event.type === 'confirmation') {
    if (!config.vkConfirmationCode) return reply.code(503).type('text/plain').send('VK_CONFIRMATION_CODE is not configured');
    return reply.type('text/plain').send(config.vkConfirmationCode);
  }
  if (!secureStringEqual(event.secret, config.vkCallbackSecret)) {
    return reply.code(403).type('text/plain').send('forbidden');
  }
  if (!config.syncEnabled || !syncService) {
    return reply.code(503).type('text/plain').send('sync queue is not available');
  }
  if (event.type !== 'wall_post_new') return reply.type('text/plain').send('ok');
  const eventId = String(event.event_id || '');
  const post = event.object?.post || event.object;
  const groupId = Number(event.group_id || Math.abs(Number(post?.owner_id || 0)));
  if (!eventId || !post?.id || !Number.isSafeInteger(groupId) || groupId <= 0) {
    return reply.code(400).type('text/plain').send('invalid event');
  }

  const rulesResult = await pool.query(
    `SELECT * FROM sync_rules
     WHERE vk_group_id = $1 AND enabled = TRUE AND direction IN ('vk_to_max', 'both')`,
    [groupId]
  );
  const matchingRules = rulesResult.rows.filter((rule) => matchesHashtag(String(post.text || ''), rule.vk_hashtag));
  const eventInsert = await pool.query(
    `INSERT INTO processed_webhook_events (provider, provider_event_id, payload, status)
     VALUES ('vk', $1, $2, 'received')
     ON CONFLICT (provider, provider_event_id) DO NOTHING
     RETURNING provider_event_id`,
    [eventId, JSON.stringify({
      type: event.type,
      group_id: groupId,
      post_id: String(post.id),
    })]
  );
  if (!eventInsert.rows.length) {
    const existing = await pool.query(
      'SELECT status FROM processed_webhook_events WHERE provider = $1 AND provider_event_id = $2',
      ['vk', eventId]
    );
    if (existing.rows[0]?.status === 'queued' || existing.rows[0]?.status === 'processed') {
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

    const jobId = `vk-${rule.id}-${String(post.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
    jobsToEnqueue.push({ rule, jobId });
  }
  await pool.query(
    `UPDATE processed_webhook_events
     SET status = CASE WHEN $3 = 0 THEN 'processed' ELSE 'received' END,
         expected_jobs = $3, completed_jobs = 0, updated_at = NOW()
     WHERE provider = $1 AND provider_event_id = $2`,
    ['vk', eventId, jobsToEnqueue.length]
  );
  try {
    for (const { rule, jobId } of jobsToEnqueue) {
      const existingJob = await syncService.queue.getJob(jobId);
      if (existingJob && await existingJob.getState() === 'failed') await existingJob.remove();
      await syncService.queue.add('vk_to_max', {
        type: 'vk_to_max',
        ruleId: rule.id,
        eventId,
        post,
      }, { jobId });
    }
  } catch (error) {
    await pool.query(
      `UPDATE processed_webhook_events SET status = 'failed', updated_at = NOW()
       WHERE provider = 'vk' AND provider_event_id = $1`,
      [eventId]
    );
    throw error;
  }
  if (jobsToEnqueue.length) {
    await pool.query(
      `UPDATE processed_webhook_events
       SET status = CASE WHEN status IN ('processed', 'failed') THEN status ELSE 'queued' END, updated_at = NOW()
       WHERE provider = 'vk' AND provider_event_id = $1`,
      [eventId]
    );
  }
  return reply.type('text/plain').send('ok');
});

fastify.post('/api/upload', async (request, reply) => {
  if (!getUser(request)) return reply.code(401).send({ error: 'Не удалось проверить пользователя MAX' });
  const file = await request.file();
  if (!file) return reply.code(400).send({ error: 'Файл не передан' });
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) {
    return reply.code(400).send({ error: 'Разрешены JPEG, PNG, WebP и GIF' });
  }
  const buffer = await file.toBuffer();
  const token = await uploadImage(buffer, file.filename, file.mimetype, config.botToken, config.uploadUrl);
  const assetId = crypto.randomUUID();
  await fs.mkdir(mediaDirectory, { recursive: true });
  const extension = file.mimetype === 'image/png' ? '.png'
    : file.mimetype === 'image/webp' ? '.webp'
      : file.mimetype === 'image/gif' ? '.gif' : '.jpg';
  const filePath = path.join(mediaDirectory, `${assetId}${extension}`);
  try {
    await fs.writeFile(filePath, buffer, { flag: 'wx', mode: 0o600 });
    await pool.query(
      `INSERT INTO media_assets (id, user_id, file_path, mime_type, original_name, max_token)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [assetId, user.id, filePath, file.mimetype, path.basename(file.filename), token]
    );
  } catch (error) {
    await fs.rm(filePath, { force: true });
    throw error;
  }
  return { token, assetId };
});

fastify.post('/api/listings', async (request, reply) => {
  const user = getUser(request);
  if (!user) return reply.code(401).send({ error: 'Не удалось проверить пользователя MAX' });
  const body = request.body || {};
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim();
  const phone = String(body.phone || '').trim();
  const category = CATEGORIES.find((item) => item.value === body.category || item.label === body.category);
  if (!title || title.length > 200) return reply.code(400).send({ error: 'Укажите заголовок до 200 символов' });
  if (!description || description.length > 5000) return reply.code(400).send({ error: 'Укажите описание до 5000 символов' });
  if (!phone) return reply.code(400).send({ error: 'Укажите телефон' });
  if (!category) return reply.code(400).send({ error: 'Выберите категорию' });
  const subcategory = category.children.includes(body.subcategory) ? body.subcategory : null;
  if (body.price != null && (!Number.isFinite(Number(body.price)) || Number(body.price) < 0)) {
    return reply.code(400).send({ error: 'Некорректная цена' });
  }
  const assetIds = Array.isArray(body.imageAssets) ? body.imageAssets : [];
  if (assetIds.length > 10 || assetIds.some((id) => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    return reply.code(400).send({ error: 'Разрешено не более 10 загруженных изображений' });
  }
  const uniqueAssetIds = [...new Set(assetIds)];
  if (uniqueAssetIds.length !== assetIds.length) {
    return reply.code(400).send({ error: 'Список изображений содержит повторы' });
  }

  const client = await pool.connect();
  let listing;
  try {
    await client.query('BEGIN');
    const assets = assetIds.length
      ? await client.query(
        `SELECT id, max_token FROM media_assets
         WHERE user_id = $1 AND id = ANY($2::uuid[])
         ORDER BY array_position($2::uuid[], id)`,
        [user.id, assetIds]
      )
      : { rows: [] };
    if (assets.rows.length !== assetIds.length) {
      await client.query('ROLLBACK');
      return reply.code(400).send({ error: 'Одно или несколько изображений не принадлежат этому пользователю' });
    }

    const imageTokens = assets.rows.map((asset) => asset.max_token);
    const result = await client.query(
      `INSERT INTO listings
        (user_id, username, first_name, photo_url, title, description, price, category, subcategory, phone, image_tokens)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [user.id, user.username, user.first_name, user.photo_url, title, description,
        body.price == null ? null : Number(body.price), category.label, subcategory, phone,
        JSON.stringify(imageTokens)]
    );
    listing = result.rows[0];
    for (const [position, assetId] of assetIds.entries()) {
      await client.query(
        'INSERT INTO listing_media (listing_id, asset_id, position) VALUES ($1, $2, $3)',
        [listing.id, assetId, position]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const publishResult = await publishListing(
    listing,
    config.botToken,
    config.messagesUrl,
    config.miniAppUrl,
    config.publishChatId,
    config.botUsername
  );
  const messageId = publishResult?.message?.body?.mid
    || publishResult?.message?.mid
    || publishResult?.mid
    || null;
  const syncWarnings = [];
  const syncRules = syncService
    ? await pool.query(
      `SELECT id FROM sync_rules
       WHERE max_chat_id = $1 AND enabled = TRUE AND direction IN ('max_to_vk', 'both')`,
      [String(config.publishChatId)]
    )
    : { rows: [] };
  if (messageId) {
    listing.max_message_id = String(messageId);
    await pool.query('UPDATE listings SET max_message_id = $1 WHERE id = $2', [String(messageId), listing.id]);
    for (const rule of syncRules.rows) {
      try {
        await syncService.queue.add('max_to_vk', {
          type: 'max_to_vk',
          ruleId: rule.id,
          listingId: listing.id,
        }, { jobId: `max-${listing.id}-rule-${rule.id}` });
      } catch (error) {
        const message = String(error?.message || 'Queue rejected the job').slice(0, 1000);
        await pool.query(
          `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, status, error_message)
           VALUES ($1, 'max', $2, 'vk', 'error', $3)`,
          [rule.id, String(messageId), `Could not enqueue MAX→VK sync: ${message}`]
        );
        syncWarnings.push(`Правило ${rule.id}: объявление опубликовано в MAX, но не попало в очередь VK.`);
      }
    }
  } else if (syncRules.rows.length) {
    syncWarnings.push('Объявление опубликовано в MAX, но MAX API не вернул ID сообщения для синхронизации.');
    for (const rule of syncRules.rows) {
      await pool.query(
        `INSERT INTO sync_logs (rule_id, source_platform, source_id, target_platform, status, error_message)
         VALUES ($1, 'max', $2, 'vk', 'error', $3)`,
        [rule.id, String(listing.id), 'MAX messages API returned no message ID; MAX→VK job was not queued']
      );
    }
  }
  return {
    ok: true,
    listing,
    ...(syncWarnings.length ? { syncWarning: syncWarnings.join(' ') } : {}),
  };
});

fastify.patch('/api/listings/:id/sold', async (request, reply) => {
  const user = getUser(request);
  if (!user) return reply.code(401).send({ error: 'Не удалось проверить пользователя MAX' });
  const id = String(request.params.id);
  if (!/^\d+$/.test(id)) return reply.code(400).send({ error: 'Некорректный ID объявления' });

  const result = await pool.query(
    'UPDATE listings SET is_sold = TRUE WHERE id = $1 AND user_id = $2 RETURNING *',
    [id, user.id]
  );
  if (!result.rows.length) {
    return reply.code(404).send({ error: 'Объявление не найдено или принадлежит другому пользователю' });
  }
  return { listing: result.rows[0] };
});

fastify.get('/api/listings', async (request) => {
  const query = request.query;
  const page = Math.max(1, Number(query.page || 1));
  const limit = Math.min(50, Math.max(1, Number(query.limit || 20)));
  const offset = (page - 1) * limit;
  const conditions = [];
  const values = [];
  const add = (value) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (query.category) conditions.push(`category = ${add(String(query.category))}`);
  if (query.subcategory) conditions.push(`subcategory = ${add(String(query.subcategory))}`);
  if (query.minPrice !== undefined) conditions.push(`price IS NOT NULL AND price >= ${add(Number(query.minPrice))}`);
  if (query.maxPrice !== undefined) conditions.push(`price IS NOT NULL AND price <= ${add(Number(query.maxPrice))}`);
  if (query.search) {
    const pattern = `%${String(query.search)}%`;
    conditions.push(`(title ILIKE ${add(pattern)} OR description ILIKE ${add(pattern)})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const count = await pool.query(`SELECT COUNT(*) FROM listings ${where}`, values);
  const data = await pool.query(
    `SELECT * FROM listings ${where} ORDER BY created_at DESC LIMIT ${add(limit)} OFFSET ${add(offset)}`,
    values
  );
  return { listings: data.rows, page, limit, total: Number(count.rows[0].count) };
});

fastify.get('/api/sellers/:userId', async (request, reply) => {
  const userId = String(request.params.userId);
  if (!/^\d+$/.test(userId)) return reply.code(400).send({ error: 'Некорректный ID продавца' });
  const seller = await pool.query(
    'SELECT user_id, username, first_name, photo_url FROM listings WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
    [userId]
  );
  if (!seller.rows.length) return reply.code(404).send({ error: 'Продавец не найден' });
  const listings = await pool.query('SELECT * FROM listings WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
  return { seller: seller.rows[0], listings: listings.rows };
});

try {
  await fastify.listen({ port: config.port, host: '0.0.0.0' });
} catch (error) {
  fastify.log.error(error);
  process.exit(1);
}
