import crypto from 'node:crypto';
import { appErrors, fail } from '../errors.js';
import { backendMessages } from '../i18n/ru.js';
import {
  buildVkAuthorizeUrl,
  createPkcePair,
  escapeHtml,
  exchangeVkCode,
  isVkOAuthConfigured,
  listVkAdminCommunities,
  resolveVkRedirectUri,
} from '../vk-oauth.js';
import { getEffectivePublishChatId } from '../settings.js';

const MESSAGES = backendMessages.vkOauth;

function page(title, body) {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: Inter, system-ui, sans-serif; background: #f6f7f9; color: #1b1b1f; margin: 0; padding: 24px; }
    main { max-width: 640px; margin: 0 auto; background: #fff; border-radius: 12px; padding: 20px; box-shadow: 0 1px 6px rgb(31 35 48 / 8%); }
    h1 { font-size: 20px; margin: 0 0 12px; }
    .row { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid #eceff3; }
    .row img { width: 44px; height: 44px; border-radius: 50%; object-fit: cover; }
    .row .info { flex: 1; min-width: 0; }
    .row .info span { display: block; color: #687080; font-size: 13px; }
    button { border: 0; border-radius: 10px; background: #168ce6; color: #fff; padding: 10px 14px; font-weight: 700; cursor: pointer; }
    button:disabled { opacity: .6; cursor: default; }
    .error { color: #bd2937; }
    .success { color: #167447; }
    a { color: #1668a8; }
  </style>
</head>
<body><main>${body}</main></body>
</html>`;
}

function selectionPage({ state, communities, appUrl }) {
  const payload = JSON.stringify({
    state,
    appUrl,
    communities: communities.map((community) => ({
      ...community,
      membersLabel: MESSAGES.members(community.members),
    })),
    messages: {
      connect: MESSAGES.connect,
      success: MESSAGES.success,
      ruleCreated: MESSAGES.ruleCreated,
      needsMaxChat: MESSAGES.needsMaxChat,
      syncDisabled: MESSAGES.syncDisabled,
      selectFailed: MESSAGES.selectFailed,
    },
  }).replace(/</g, '\\u003c');

  const body = `
<h1>${escapeHtml(MESSAGES.choose)}</h1>
<p id="msg" class="muted"></p>
<div id="list"></div>
<p><a href="${escapeHtml(appUrl)}">${escapeHtml(MESSAGES.back)}</a></p>
<script>
const data = ${payload};
const list = document.getElementById('list');
const msg = document.getElementById('msg');
for (const community of data.communities) {
  const row = document.createElement('div');
  row.className = 'row';
  if (community.photo) {
    const img = document.createElement('img');
    img.src = community.photo;
    img.alt = '';
    row.appendChild(img);
  }
  const info = document.createElement('div');
  info.className = 'info';
  const name = document.createElement('strong');
  name.textContent = community.name;
  const meta = document.createElement('span');
  meta.textContent = community.membersLabel;
  info.appendChild(name);
  info.appendChild(meta);
  row.appendChild(info);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = data.messages.connect;
  button.addEventListener('click', async () => {
    button.disabled = true;
    msg.className = '';
    try {
      const response = await fetch('/api/admin/vk/oauth/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: data.state, vkGroupId: community.id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || data.messages.selectFailed);
      msg.className = 'success';
      msg.textContent = data.messages.success + ': ' + community.name + '. ' +
        (body.ruleCreated ? data.messages.ruleCreated : data.messages.needsMaxChat) +
        (body.syncEnabled ? '' : ' ' + data.messages.syncDisabled);
      list.textContent = '';
    } catch (error) {
      msg.className = 'error';
      msg.textContent = data.messages.selectFailed + ': ' + error.message;
      button.disabled = false;
    }
  });
  row.appendChild(button);
  list.appendChild(row);
}
</script>`;
  return page(MESSAGES.title, body);
}

export function registerVkOAuthRoutes(app, ctx) {
  const { pool, config, auth, secrets } = ctx;
  const appUrl = config.miniAppUrl || '/';
  const configured = () =>
    isVkOAuthConfigured(config) && Boolean(secrets) && config.vkOAuthLoginEnabled;

  app.post('/api/admin/vk/oauth/start', async (request) => {
    const authInfo = await auth.requireRole(request, ['admin']);
    if (!configured()) {
      throw fail('vk.oauth_not_configured', 503, 'VK OAuth is not configured');
    }
    const state = crypto.randomBytes(24).toString('hex');
    const pkce = createPkcePair();
    await pool.query(
      `INSERT INTO vk_oauth_states (state, admin_user_id, redirect_uri, code_verifier, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '15 minutes')`,
      [state, authInfo.maxUserId || 'admin-token', resolveVkRedirectUri(config), pkce.verifier]
    );
    return {
      url: buildVkAuthorizeUrl(config, { state, codeChallenge: pkce.challenge }),
    };
  });

  app.get('/api/admin/vk/oauth/callback', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
    const errorPage = (message) =>
      reply
        .code(400)
        .type('text/html; charset=utf-8')
        .send(
          page(
            MESSAGES.title,
            `<h1>${escapeHtml(MESSAGES.title)}</h1><p class="error">${escapeHtml(message)}</p><p><a href="${escapeHtml(appUrl)}">${escapeHtml(MESSAGES.back)}</a></p>`
          )
        );

    const query = request.query || {};
    const state = String(query.state || '');
    if (!state) return errorPage(MESSAGES.invalidState);
    if (query.error) return errorPage(String(query.error_description || query.error));
    if (!configured()) return errorPage(MESSAGES.configMissing);

    const stateResult = await pool.query(
      `SELECT * FROM vk_oauth_states
       WHERE state = $1 AND used_at IS NULL AND expires_at > NOW()`,
      [state]
    );
    const row = stateResult.rows[0];
    if (!row || !row.code_verifier) return errorPage(MESSAGES.invalidState);
    const code = String(query.code || '');
    const deviceId = String(query.device_id || '');
    if (!code || !deviceId) return errorPage(MESSAGES.exchangeFailed);

    let tokenResult;
    try {
      tokenResult = await exchangeVkCode(config, {
        code,
        codeVerifier: row.code_verifier,
        deviceId,
        state,
      });
    } catch (error) {
      return errorPage(`${MESSAGES.exchangeFailed} ${error.message}`);
    }
    let communities;
    try {
      communities = await listVkAdminCommunities(config, tokenResult.accessToken);
    } catch (error) {
      return errorPage(`${MESSAGES.groupsFailed} ${error.message}`);
    }
    if (!communities.length) {
      await pool.query(
        `UPDATE vk_oauth_states
         SET used_at = NOW(), token_encrypted = NULL, communities = NULL
         WHERE state = $1`,
        [state]
      );
      return reply
        .type('text/html; charset=utf-8')
        .send(
          page(
            MESSAGES.title,
            `<h1>${escapeHtml(MESSAGES.title)}</h1><p>${escapeHtml(MESSAGES.noGroups)}</p><p><a href="${escapeHtml(appUrl)}">${escapeHtml(MESSAGES.back)}</a></p>`
          )
        );
    }

    const tokenEncrypted = secrets.encrypt(tokenResult.accessToken);
    const refreshEncrypted = tokenResult.refreshToken
      ? secrets.encrypt(tokenResult.refreshToken)
      : null;
    await pool.query(
      `UPDATE vk_oauth_states
       SET token_encrypted = $2, refresh_token_encrypted = $3, vk_user_id = $4,
           communities = $5::jsonb, device_id = $6, token_expires_at = $7,
           expires_at = NOW() + INTERVAL '15 minutes'
       WHERE state = $1`,
      [
        state,
        tokenEncrypted,
        refreshEncrypted,
        tokenResult.userId,
        JSON.stringify(communities),
        deviceId,
        tokenResult.expiresAt,
      ]
    );
    return reply
      .type('text/html; charset=utf-8')
      .send(selectionPage({ state, communities, appUrl }));
  });

  app.post(
    '/api/admin/vk/oauth/select',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['state', 'vkGroupId'],
          properties: {
            state: { type: 'string', minLength: 16, maxLength: 128 },
            vkGroupId: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!configured()) throw fail('vk.oauth_not_configured', 503, 'VK OAuth is not configured');
      const { state, vkGroupId } = request.body;
      const stateResult = await pool.query(
        `SELECT * FROM vk_oauth_states
         WHERE state = $1 AND used_at IS NULL AND expires_at > NOW() AND token_encrypted IS NOT NULL`,
        [state]
      );
      const row = stateResult.rows[0];
      if (!row) throw fail('vk.oauth_invalid_state', 400, MESSAGES.invalidState);

      const communities = Array.isArray(row.communities) ? row.communities : [];
      const community = communities.find((item) => Number(item.id) === vkGroupId);
      if (!community) throw appErrors.validationField('vk_group', MESSAGES.selectFailed);

      const publishChatId = await getEffectivePublishChatId(pool, config);
      const client = await pool.connect();
      let groupRow;
      let ruleId = null;
      try {
        await client.query('BEGIN');
        const groupResult = await client.query(
          `INSERT INTO vk_groups
             (vk_group_id, name, token_encrypted, refresh_token_encrypted,
              token_expires_at, device_id, key_version, enabled)
           VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
           ON CONFLICT (vk_group_id) DO UPDATE
             SET name = EXCLUDED.name,
                 token_encrypted = EXCLUDED.token_encrypted,
                 refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
                 token_expires_at = EXCLUDED.token_expires_at,
                 device_id = EXCLUDED.device_id,
                 key_version = EXCLUDED.key_version,
                 enabled = TRUE,
                 updated_at = NOW()
           RETURNING *`,
          [
            vkGroupId,
            community.name,
            row.token_encrypted,
            row.refresh_token_encrypted || null,
            row.token_expires_at || null,
            row.device_id || null,
            secrets.keyVersion,
          ]
        );
        groupRow = groupResult.rows[0];

        if (publishChatId) {
          const ruleResult = await client.query(
            `INSERT INTO sync_rules (max_chat_id, vk_group_id, direction, vk_hashtag, enabled)
             VALUES ($1, $2, 'max_to_vk', $3, TRUE)
             ON CONFLICT (max_chat_id, vk_group_id) DO UPDATE
               SET direction = 'max_to_vk', vk_hashtag = EXCLUDED.vk_hashtag,
                   enabled = TRUE, updated_at = NOW()
             RETURNING id`,
            [publishChatId, vkGroupId, MESSAGES.defaultHashtag]
          );
          ruleId = Number(ruleResult.rows[0].id);
        }

        await client.query(
          `UPDATE vk_oauth_states
           SET used_at = NOW(), token_encrypted = NULL, refresh_token_encrypted = NULL,
               communities = NULL
           WHERE state = $1`,
          [state]
        );
        await client.query(
          `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
           VALUES ($1, 'vk_group.oauth_connected', 'vk_group', $2, $3)`,
          [
            row.admin_user_id || 'admin-token',
            String(vkGroupId),
            JSON.stringify({ vkGroupId, ruleCreated: Boolean(ruleId), syncEnabled: config.syncEnabled }),
          ]
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }

      return reply.code(200).send({
        ok: true,
        group: {
          id: Number(groupRow.id),
          vkGroupId: Number(groupRow.vk_group_id),
          name: groupRow.name,
          enabled: groupRow.enabled,
          hasToken: true,
          hasSecret: Boolean(groupRow.callback_secret_encrypted),
          confirmationCode: groupRow.confirmation_code || '',
          keyVersion: groupRow.key_version,
        },
        ruleId,
        ruleCreated: Boolean(ruleId),
        needsMaxChat: !publishChatId,
        syncEnabled: Boolean(config.syncEnabled),
      });
    }
  );
}
