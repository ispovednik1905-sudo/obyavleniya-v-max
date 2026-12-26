import { appErrors, fail } from '../errors.js';
import { invalidateCategoriesCache } from './public.js';
import { checkVkGroup, resolveVkCredentials } from '../sync-platforms.js';
import { isVkOAuthConfigured, resolveVkRedirectUri } from '../vk-oauth.js';
import { MAX_WEBHOOK_UPDATE_TYPES, listMaxSubscriptions, subscribeMaxWebhook } from '../max.js';
import {
  clearPublishChatIdOverride,
  getEffectivePublishChatId,
  getPublicationWindow,
  getPublishChatIdOverride,
  setPublicationWindow,
  setPublishChatIdOverride,
} from '../settings.js';
import {
  getScheduledPublicationTime,
  isValidTimeZone,
} from '../publication-window.js';
import {
  adminUserBodySchema,
  categoryBodySchema,
  categoryPatchSchema,
  moderationRuleBodySchema,
  moderationRulePatchSchema,
  publicationWindowBodySchema,
  publishChatBodySchema,
  syncRuleBodySchema,
  syncRulePatchSchema,
  vkGroupBodySchema,
  vkGroupPatchSchema,
} from '../schemas.js';

const HASHTAG_PATTERN = /^#[\p{L}\p{N}_]{1,64}$/u;

function maxChatResponse(row) {
  return {
    chatId: row.chat_id,
    type: row.chat_type,
    title: row.title || '',
    lastUpdateType: row.last_update_type || null,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

function maxWebhookUrl(config) {
  if (!config.miniAppUrl) return '';
  try {
    return new URL('/api/max/webhook', config.miniAppUrl).toString();
  } catch {
    return '';
  }
}

function ruleResponse(row) {
  return {
    id: Number(row.id),
    maxChatId: row.max_chat_id,
    vkGroupId: Number(row.vk_group_id),
    direction: row.direction,
    vkHashtag: row.vk_hashtag,
    enabled: row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function categoryResponse(row) {
  return {
    code: row.code,
    label: row.label,
    parentCode: row.parent_code,
    sort: row.sort,
    enabled: row.enabled,
    moderationMode: row.moderation_mode,
    ageRating: row.age_rating,
    updatedAt: row.updated_at,
  };
}

function vkGroupResponse(row) {
  return {
    id: Number(row.id),
    vkGroupId: Number(row.vk_group_id),
    name: row.name,
    enabled: row.enabled,
    hasToken: Boolean(row.token_encrypted),
    hasPostToken: Boolean(row.post_token_encrypted),
    hasSecret: Boolean(row.callback_secret_encrypted),
    rulesCount: Number(row.rules_count || 0),
    confirmationCode: row.confirmation_code || '',
    keyVersion: row.key_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function moderationRuleResponse(row) {
  return {
    id: Number(row.id),
    code: row.code,
    kind: row.kind,
    value: row.value,
    action: row.action,
    enabled: row.enabled,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

export function registerAdminRoutes(app, ctx) {
  const { pool, config, secrets, auth } = ctx;

  async function admin(request) {
    return auth.requireRole(request, ['admin']);
  }

  async function logAction(authInfo, request, action, entity, entityId, payload = {}) {
    await pool
      .query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        [authInfo.maxUserId || 'admin-token', action, entity, entityId || null, JSON.stringify(payload)]
      )
      .catch(() => {});
    void request;
  }

  app.get('/api/admin/me', async (request) => {
    const info = await auth.currentRole(request);
    if (!info) throw appErrors.authInvalid();
    return info;
  });

  app.get('/api/sync-rules', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM sync_rules ORDER BY created_at DESC');
    return { rules: result.rows.map(ruleResponse), syncEnabled: Boolean(config.syncEnabled) };
  });

  app.post('/api/sync-rules', { schema: { body: syncRuleBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const body = request.body;
    if (body.vkHashtag !== undefined && !HASHTAG_PATTERN.test(body.vkHashtag)) {
      throw appErrors.validationField('hashtag', 'Invalid hashtag');
    }
    try {
      const result = await pool.query(
        `INSERT INTO sync_rules (max_chat_id, vk_group_id, direction, vk_hashtag, enabled)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [
          body.maxChatId,
          body.vkGroupId,
          body.direction,
          body.vkHashtag || '#объявление',
          body.enabled ?? true,
        ]
      );
      await logAction(authInfo, request, 'sync_rule.created', 'sync_rule', result.rows[0].id, {
        vkGroupId: body.vkGroupId,
      });
      return reply.code(201).send({ rule: ruleResponse(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({ code: 'validation.duplicate', message: 'Rule already exists' });
      }
      if (error.code === '23503') {
        return reply
          .code(400)
          .send({ code: 'validation.vk_group', message: 'VK community is not configured' });
      }
      throw error;
    }
  });

  app.patch(
    '/api/sync-rules/:id',
    { schema: { body: syncRulePatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      if (body.vkHashtag !== undefined && !HASHTAG_PATTERN.test(body.vkHashtag)) {
        throw appErrors.validationField('hashtag', 'Invalid hashtag');
      }
      const fields = [];
      const values = [];
      const add = (name, value) => {
        values.push(value);
        fields.push(`${name} = $${values.length}`);
      };
      if (body.direction !== undefined) add('direction', body.direction);
      if (body.vkHashtag !== undefined) add('vk_hashtag', body.vkHashtag);
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (!fields.length) throw appErrors.validation('Nothing to update');
      fields.push('updated_at = NOW()');
      values.push(request.params.id);
      const result = await pool.query(
        `UPDATE sync_rules SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) {
        return reply.code(404).send({ code: 'sync.not_found', message: 'Rule not found' });
      }
      await logAction(authInfo, request, 'sync_rule.updated', 'sync_rule', result.rows[0].id, {
        fields: Object.keys(body),
      });
      return { rule: ruleResponse(result.rows[0]) };
    }
  );

  app.delete('/api/sync-rules/:id', async (request, reply) => {
    const authInfo = await admin(request);
    const result = await pool.query('DELETE FROM sync_rules WHERE id = $1 RETURNING id', [
      request.params.id,
    ]);
    if (!result.rows.length) {
      return reply.code(404).send({ code: 'sync.not_found', message: 'Rule not found' });
    }
    await logAction(authInfo, request, 'sync_rule.deleted', 'sync_rule', result.rows[0].id);
    return reply.code(204).send();
  });

  app.get('/api/sync-logs', async (request) => {
    await admin(request);
    const result = await pool.query(
      `SELECT id, rule_id, source_platform, source_id, target_platform, target_id,
              status, error_message, created_at
       FROM sync_logs ORDER BY created_at DESC LIMIT 100`
    );
    return { logs: result.rows };
  });

  app.get('/api/admin/actions', async (request) => {
    await admin(request);
    const result = await pool.query(
      `SELECT id, actor_id, action, entity, entity_id, payload, created_at
       FROM admin_actions ORDER BY created_at DESC LIMIT 100`
    );
    return { actions: result.rows };
  });

  app.get('/api/admin/categories', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM categories ORDER BY parent_code NULLS FIRST, sort, code');
    return { categories: result.rows.map(categoryResponse) };
  });

  app.post('/api/admin/categories', { schema: { body: categoryBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const body = request.body;
    if (body.parentCode) {
      const parent = await pool.query('SELECT code, parent_code FROM categories WHERE code = $1', [
        body.parentCode,
      ]);
      if (!parent.rows.length || parent.rows[0].parent_code) {
        throw appErrors.validationField('category', 'Parent category must exist and be top-level');
      }
    }
    try {
      const result = await pool.query(
        `INSERT INTO categories (code, label, parent_code, sort, enabled, moderation_mode, age_rating)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [
          body.code,
          body.label,
          body.parentCode || null,
          body.sort ?? 0,
          body.enabled ?? true,
          body.moderationMode || 'normal',
          body.ageRating || '0+',
        ]
      );
      invalidateCategoriesCache();
      await logAction(authInfo, request, 'category.created', 'category', body.code);
      return reply.code(201).send({ category: categoryResponse(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({ code: 'validation.duplicate', message: 'Category already exists' });
      }
      throw error;
    }
  });

  app.patch(
    '/api/admin/categories/:code',
    { schema: { body: categoryPatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const code = String(request.params.code);
      const body = request.body;
      if (body.parentCode === code) {
        throw appErrors.validationField('category', 'Category cannot be its own parent');
      }
      if (body.parentCode) {
        const parent = await pool.query('SELECT code, parent_code FROM categories WHERE code = $1', [
          body.parentCode,
        ]);
        if (!parent.rows.length || parent.rows[0].parent_code) {
          throw appErrors.validationField('category', 'Parent category must exist and be top-level');
        }
      }
      const fields = [];
      const values = [];
      const add = (name, value) => {
        values.push(value);
        fields.push(`${name} = $${values.length}`);
      };
      if (body.label !== undefined) add('label', body.label);
      if (body.parentCode !== undefined) add('parent_code', body.parentCode);
      if (body.sort !== undefined) add('sort', body.sort);
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (body.moderationMode !== undefined) add('moderation_mode', body.moderationMode);
      if (body.ageRating !== undefined) add('age_rating', body.ageRating);
      if (!fields.length) throw appErrors.validation('Nothing to update');
      fields.push('updated_at = NOW()');
      values.push(code);
      const result = await pool.query(
        `UPDATE categories SET ${fields.join(', ')} WHERE code = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) {
        return reply.code(404).send({ code: 'category.not_found', message: 'Category not found' });
      }
      invalidateCategoriesCache();
      await logAction(authInfo, request, 'category.updated', 'category', code, {
        fields: Object.keys(body),
      });
      return { category: categoryResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/categories/:code', async (request, reply) => {
    const authInfo = await admin(request);
    const code = String(request.params.code);
    const used = await pool.query(
      `SELECT 1 FROM listings WHERE category_code = $1 OR subcategory_code = $1 LIMIT 1`,
      [code]
    );
    if (used.rows.length) {
      return reply.code(409).send({
        code: 'category.in_use',
        message: 'Category has listings; disable it instead',
      });
    }
    let result;
    try {
      result = await pool.query('DELETE FROM categories WHERE code = $1 RETURNING code', [code]);
    } catch (error) {
      if (error.code === '23503') {
        return reply.code(409).send({
          code: 'category.in_use',
          message: 'Category has subcategories; disable it instead',
        });
      }
      throw error;
    }
    if (!result.rows.length) {
      return reply.code(404).send({ code: 'category.not_found', message: 'Category not found' });
    }
    invalidateCategoriesCache();
    await logAction(authInfo, request, 'category.deleted', 'category', code);
    return reply.code(204).send();
  });

  app.get('/api/admin/vk-groups', async (request) => {
    await admin(request);
    const result = await pool.query(
      `SELECT g.*,
              (SELECT COUNT(*)::int FROM sync_rules r WHERE r.vk_group_id = g.vk_group_id) AS rules_count
       FROM vk_groups g
       ORDER BY g.vk_group_id`
    );
    return {
      groups: result.rows.map(vkGroupResponse),
      oauthConfigured: Boolean(isVkOAuthConfigured(config) && secrets && config.vkOAuthLoginEnabled),
      oauthLoginDisabled: !config.vkOAuthLoginEnabled,
      oauthRedirectUri: resolveVkRedirectUri(config),
    };
  });

  app.post('/api/admin/vk-groups', { schema: { body: vkGroupBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const body = request.body;
    if ((body.token || body.postToken || body.callbackSecret) && !secrets) {
      throw appErrors.serviceUnavailable('SECRETS_KEY is not configured');
    }
    let name = body.name || '';
    if (body.token) {
      try {
        const group = await checkVkGroup(ctx, body.vkGroupId, body.token);
        name = name || group.name;
      } catch (error) {
        throw appErrors.validationField('vk_group', `VK check failed: ${error.message}`);
      }
    }
    try {
      const result = await pool.query(
        `INSERT INTO vk_groups (vk_group_id, name, token_encrypted, post_token_encrypted,
                                callback_secret_encrypted, confirmation_code, key_version, enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          body.vkGroupId,
          name,
          body.token ? secrets.encrypt(body.token) : null,
          body.postToken ? secrets.encrypt(body.postToken) : null,
          body.callbackSecret ? secrets.encrypt(body.callbackSecret) : null,
          body.confirmationCode || null,
          secrets?.keyVersion || 1,
          body.enabled ?? true,
        ]
      );
      await logAction(authInfo, request, 'vk_group.created', 'vk_group', body.vkGroupId);
      return reply.code(201).send({ group: vkGroupResponse(result.rows[0]) });
    } catch (error) {
      if (error.code === '23505') {
        return reply.code(409).send({ code: 'validation.duplicate', message: 'Community already exists' });
      }
      throw error;
    }
  });

  app.patch(
    '/api/admin/vk-groups/:id',
    { schema: { body: vkGroupPatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      if ((body.token || body.postToken || body.callbackSecret) && !secrets) {
        throw appErrors.serviceUnavailable('SECRETS_KEY is not configured');
      }
      const fields = [];
      const values = [];
      const add = (name, value) => {
        values.push(value);
        fields.push(`${name} = $${values.length}`);
      };
      if (body.name !== undefined) add('name', body.name);
      if (body.token !== undefined) {
        add('token_encrypted', body.token ? secrets.encrypt(body.token) : null);
        add('key_version', secrets?.keyVersion || 1);
      }
      if (body.postToken !== undefined) {
        add('post_token_encrypted', body.postToken ? secrets.encrypt(body.postToken) : null);
        add('key_version', secrets?.keyVersion || 1);
      }
      if (body.callbackSecret !== undefined) {
        add('callback_secret_encrypted', body.callbackSecret ? secrets.encrypt(body.callbackSecret) : null);
        add('key_version', secrets?.keyVersion || 1);
      }
      if (body.confirmationCode !== undefined) add('confirmation_code', body.confirmationCode || null);
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (!fields.length) throw appErrors.validation('Nothing to update');
      fields.push('updated_at = NOW()');
      values.push(request.params.id);
      const result = await pool.query(
        `UPDATE vk_groups SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) {
        return reply.code(404).send({ code: 'vk_group.not_found', message: 'Community not found' });
      }
      await logAction(authInfo, request, 'vk_group.updated', 'vk_group', result.rows[0].vk_group_id, {
        fields: Object.keys(body),
      });
      return { group: vkGroupResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/vk-groups/:id', async (request, reply) => {
    const authInfo = await admin(request);
    const used = await pool.query(
      'SELECT 1 FROM sync_rules WHERE vk_group_id = (SELECT vk_group_id FROM vk_groups WHERE id = $1)',
      [request.params.id]
    );
    if (used.rows.length) {
      return reply.code(409).send({
        code: 'vk_group.in_use',
        message: 'Community has sync rules; delete them first',
      });
    }
    const result = await pool.query('DELETE FROM vk_groups WHERE id = $1 RETURNING vk_group_id', [
      request.params.id,
    ]);
    if (!result.rows.length) {
      return reply.code(404).send({ code: 'vk_group.not_found', message: 'Community not found' });
    }
    await logAction(authInfo, request, 'vk_group.deleted', 'vk_group', result.rows[0].vk_group_id);
    return reply.code(204).send();
  });

  app.post('/api/admin/vk-groups/:id/check', async (request, reply) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM vk_groups WHERE id = $1', [request.params.id]);
    const group = result.rows[0];
    if (!group) {
      return reply.code(404).send({ code: 'vk_group.not_found', message: 'Community not found' });
    }
    const credentials = await resolveVkCredentials(pool, config, secrets, group.vk_group_id);
    const effectiveToken = credentials.token || config.vkAccessToken || config.vkServiceKey;
    if (!effectiveToken) {
      return reply
        .code(400)
        .send({ code: 'validation.vk_token', message: 'VK access token is not configured' });
    }
    try {
      const checked = await checkVkGroup(ctx, group.vk_group_id, effectiveToken);
      const updated = await pool.query(
        'UPDATE vk_groups SET name = $2, updated_at = NOW() WHERE id = $1 RETURNING *',
        [group.id, checked.name || group.name]
      );
      return { group: vkGroupResponse(updated.rows[0]) };
    } catch (error) {
      return reply
        .code(400)
        .send({ code: 'vk_group.check_failed', message: `VK check failed: ${error.message}` });
    }
  });

  app.post('/api/admin/vk-groups/:id/disconnect', async (request, reply) => {
    const authInfo = await admin(request);
    const found = await pool.query('SELECT * FROM vk_groups WHERE id = $1', [request.params.id]);
    const group = found.rows[0];
    if (!group) {
      return reply.code(404).send({ code: 'vk_group.not_found', message: 'Community not found' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM sync_rules WHERE vk_group_id = $1', [group.vk_group_id]);
      await client.query('DELETE FROM vk_groups WHERE id = $1', [group.id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logAction(authInfo, request, 'vk_group.disconnected', 'vk_group', group.vk_group_id);
    return reply.code(204).send();
  });

  app.get('/api/admin/max-chats', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM max_chats ORDER BY last_seen_at DESC LIMIT 100');
    const override = await getPublishChatIdOverride(pool);
    const publishChatId = await getEffectivePublishChatId(pool, config);
    return {
      chats: result.rows.map(maxChatResponse),
      publishChatId,
      publishChatIdSource: override ? 'override' : config.publishChatId ? 'env' : 'none',
      webhookConfigured: Boolean(config.maxWebhookSecret),
      webhookUrl: maxWebhookUrl(config),
    };
  });

  app.put(
    '/api/admin/publish-chat',
    { schema: { body: publishChatBodySchema } },
    async (request) => {
      const authInfo = await admin(request);
      const chatId = String(request.body.chatId);
      const known = await pool.query('SELECT chat_id FROM max_chats WHERE chat_id = $1', [chatId]);
      if (!known.rows.length) {
        throw appErrors.validationField('chatId', 'MAX chat has not been observed yet');
      }
      await setPublishChatIdOverride(pool, chatId);
      await logAction(authInfo, request, 'max.publish_chat_set', 'max_chat', chatId);
      return { publishChatId: chatId };
    }
  );

  app.delete('/api/admin/publish-chat', async (request) => {
    const authInfo = await admin(request);
    await clearPublishChatIdOverride(pool);
    await logAction(authInfo, request, 'max.publish_chat_reset', 'max_chat', null);
    return { publishChatId: config.publishChatId || '' };
  });

  app.get('/api/admin/publication-window', async (request) => {
    await admin(request);
    const window = await getPublicationWindow(pool);
    const now = new Date();
    return {
      window,
      nextPublicationAt: getScheduledPublicationTime(now, window).toISOString(),
      serverTime: now.toISOString(),
    };
  });

  app.put(
    '/api/admin/publication-window',
    { schema: { body: publicationWindowBodySchema } },
    async (request) => {
      const authInfo = await admin(request);
      const body = request.body;
      if (!isValidTimeZone(body.timezone)) {
        throw appErrors.validationField('timezone', 'Invalid timezone');
      }
      const window = await setPublicationWindow(pool, {
        enabled: Boolean(body.enabled),
        start: body.start,
        end: body.end,
        timezone: body.timezone,
      });
      await logAction(authInfo, request, 'publication_window.updated', 'app_settings', 'publication_window', window);
      const now = new Date();
      return {
        window,
        nextPublicationAt: getScheduledPublicationTime(now, window).toISOString(),
        serverTime: now.toISOString(),
      };
    }
  );

  app.get('/api/admin/max-webhook', async (request) => {
    await admin(request);
    const webhookUrl = maxWebhookUrl(config);
    let subscriptions = [];
    let error = null;
    if (config.botToken) {
      try {
        subscriptions = await listMaxSubscriptions(config.botToken, config.messagesUrl);
      } catch (cause) {
        error = String(cause?.message || cause);
      }
    }
    return {
      configured: Boolean(config.maxWebhookSecret),
      webhookUrl,
      subscribed: Boolean(webhookUrl) && subscriptions.some((item) => item.url === webhookUrl),
      subscriptions,
      error,
    };
  });

  app.post('/api/admin/max-webhook/subscribe', async (request, reply) => {
    const authInfo = await admin(request);
    if (!config.botToken) throw appErrors.serviceUnavailable('MAX_BOT_TOKEN is not configured');
    if (!config.maxWebhookSecret) {
      throw fail('max_webhook.not_configured', 503, 'MAX_WEBHOOK_SECRET is not configured');
    }
    const url = maxWebhookUrl(config);
    if (!url) throw fail('max_webhook.no_url', 503, 'MINI_APP_URL is required');
    try {
      await subscribeMaxWebhook(config.botToken, config.messagesUrl, {
        url,
        secret: config.maxWebhookSecret,
        updateTypes: MAX_WEBHOOK_UPDATE_TYPES,
      });
    } catch (cause) {
      return reply
        .code(502)
        .send({ code: 'max_webhook.subscribe_failed', message: String(cause?.message || cause) });
    }
    await logAction(authInfo, request, 'max_webhook.subscribed', 'max_chat', null, { url });
    return { ok: true, url };
  });

  app.get('/api/admin/moderation-rules', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM moderation_rules ORDER BY id');
    return { rules: result.rows.map(moderationRuleResponse) };
  });

  app.post(
    '/api/admin/moderation-rules',
    { schema: { body: moderationRuleBodySchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      try {
        const result = await pool.query(
          `INSERT INTO moderation_rules (code, kind, value, action, enabled)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [body.code, body.kind, body.value, body.action, body.enabled ?? true]
        );
        await logAction(authInfo, request, 'moderation_rule.created', 'moderation_rule', body.code);
        return reply.code(201).send({ rule: moderationRuleResponse(result.rows[0]) });
      } catch (error) {
        if (error.code === '23505') {
          return reply.code(409).send({ code: 'validation.duplicate', message: 'Rule already exists' });
        }
        throw error;
      }
    }
  );

  app.patch(
    '/api/admin/moderation-rules/:id',
    { schema: { body: moderationRulePatchSchema } },
    async (request, reply) => {
      const authInfo = await admin(request);
      const body = request.body;
      const fields = [];
      const values = [];
      const add = (name, value) => {
        values.push(value);
        fields.push(`${name} = $${values.length}`);
      };
      if (body.kind !== undefined) add('kind', body.kind);
      if (body.value !== undefined) add('value', body.value);
      if (body.action !== undefined) add('action', body.action);
      if (body.enabled !== undefined) add('enabled', body.enabled);
      if (!fields.length) throw appErrors.validation('Nothing to update');
      fields.push('version = version + 1', 'updated_at = NOW()');
      values.push(request.params.id);
      const result = await pool.query(
        `UPDATE moderation_rules SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING *`,
        values
      );
      if (!result.rows.length) {
        return reply.code(404).send({ code: 'moderation_rule.not_found', message: 'Rule not found' });
      }
      await logAction(authInfo, request, 'moderation_rule.updated', 'moderation_rule', result.rows[0].code, {
        fields: Object.keys(body),
      });
      return { rule: moderationRuleResponse(result.rows[0]) };
    }
  );

  app.delete('/api/admin/moderation-rules/:id', async (request, reply) => {
    const authInfo = await admin(request);
    const result = await pool.query('DELETE FROM moderation_rules WHERE id = $1 RETURNING code', [
      request.params.id,
    ]);
    if (!result.rows.length) {
      return reply.code(404).send({ code: 'moderation_rule.not_found', message: 'Rule not found' });
    }
    await logAction(authInfo, request, 'moderation_rule.deleted', 'moderation_rule', result.rows[0].code);
    return reply.code(204).send();
  });

  app.get('/api/admin/users', async (request) => {
    await admin(request);
    const result = await pool.query('SELECT * FROM admin_users ORDER BY created_at');
    return {
      users: result.rows.map((row) => ({
        maxUserId: row.max_user_id,
        role: row.role,
        addedBy: row.added_by,
        createdAt: row.created_at,
      })),
    };
  });

  app.post('/api/admin/users', { schema: { body: adminUserBodySchema } }, async (request, reply) => {
    const authInfo = await admin(request);
    const body = request.body;
    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('admin_users_roles'))");
      const existing = await client.query('SELECT role FROM admin_users WHERE max_user_id = $1', [
        body.maxUserId,
      ]);
      if (existing.rows[0]?.role === 'admin' && body.role !== 'admin') {
        const admins = await client.query("SELECT COUNT(*)::int AS count FROM admin_users WHERE role = 'admin'");
        if (Number(admins.rows[0].count) <= 1) {
          await client.query('ROLLBACK');
          return reply.code(409).send({
            code: 'admin_user.last_admin',
            message: 'Cannot demote the last administrator',
          });
        }
      }
      result = await client.query(
        `INSERT INTO admin_users (max_user_id, role, added_by) VALUES ($1, $2, $3)
         ON CONFLICT (max_user_id) DO UPDATE SET role = EXCLUDED.role
         RETURNING *`,
        [body.maxUserId, body.role, authInfo.maxUserId || 'admin-token']
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logAction(authInfo, request, 'admin_user.upserted', 'admin_user', body.maxUserId, {
      role: body.role,
    });
    return reply.code(201).send({
      user: { maxUserId: result.rows[0].max_user_id, role: result.rows[0].role },
    });
  });

  app.delete('/api/admin/users/:maxUserId', async (request, reply) => {
    const authInfo = await admin(request);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('admin_users_roles'))");
      const target = await client.query('SELECT role FROM admin_users WHERE max_user_id = $1', [
        request.params.maxUserId,
      ]);
      if (!target.rows.length) {
        await client.query('ROLLBACK');
        return reply.code(404).send({ code: 'admin_user.not_found', message: 'User not found' });
      }
      if (target.rows[0].role === 'admin') {
        const admins = await client.query("SELECT COUNT(*)::int AS count FROM admin_users WHERE role = 'admin'");
        if (Number(admins.rows[0].count) <= 1) {
          await client.query('ROLLBACK');
          return reply.code(409).send({
            code: 'admin_user.last_admin',
            message: 'Cannot delete the last administrator',
          });
        }
      }
      await client.query('DELETE FROM admin_users WHERE max_user_id = $1', [request.params.maxUserId]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logAction(authInfo, request, 'admin_user.deleted', 'admin_user', request.params.maxUserId);
    return reply.code(204).send();
  });
}