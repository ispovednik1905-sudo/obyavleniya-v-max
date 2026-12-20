import crypto from 'node:crypto';
import { appErrors } from './errors.js';
import { verifyInitDataDetailed } from './max.js';
import { upsertUser } from './users.js';
import { recordMaxChat } from './settings.js';
import { createSlidingWindowLimiter } from './rate-limiter.js';

export function secureStringEqual(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || !expected) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

export function bearerToken(request) {
  const authorization = request.headers.authorization || '';
  const match = /^Bearer (.+)$/.exec(String(authorization));
  return match ? match[1] : null;
}

export function extractInitData(request) {
  const value = request.headers['x-max-init-data'];
  return Array.isArray(value) ? value[0] : value;
}

export function createAuthService({ pool, config, now = Date.now }) {
  const adminAttempts = createSlidingWindowLimiter({ limit: 10, windowMs: 60_000, now });

  function verify(request) {
    return verifyInitDataDetailed(extractInitData(request), config.botToken, {
      nodeEnv: config.nodeEnv,
      maxAgeSeconds: config.maxAuthMaxAgeSeconds,
      allowDevAuth: config.allowDevAuth,
    });
  }

  async function logAuthFailure(request, reason) {
    try {
      await pool.query(
        `INSERT INTO admin_actions (actor_id, action, entity, entity_id, payload)
         VALUES ('unknown', 'auth.failed', 'admin', NULL, $1)`,
        [JSON.stringify({ reason, ip: request.ip, path: request.url })]
      );
    } catch {
      // Logging must never break authentication handling.
    }
  }

  async function rememberChat(result) {
    if (result?.chat?.id) {
      await recordMaxChat(pool, { ...result.chat, updateType: 'init_data' }).catch(() => {});
    }
  }

  async function authenticate(request) {
    const result = verify(request);
    if (!result.ok) {
      if (result.reason === 'expired' || result.reason === 'future') throw appErrors.authExpired();
      throw appErrors.authInvalid();
    }
    const dbUser = await upsertUser(pool, result.user);
    await rememberChat(result);
    return { maxUser: result.user, dbUser };
  }

  async function optional(request) {
    try {
      return await authenticate(request);
    } catch {
      return null;
    }
  }

  async function requireUser(request) {
    return authenticate(request);
  }

  function isAdminToken(request) {
    const token = bearerToken(request);
    return Boolean(token && config.adminToken && secureStringEqual(token, config.adminToken));
  }

  async function requireRole(request, roles) {
    const token = bearerToken(request);
    if (token !== null) {
      if (config.adminToken && secureStringEqual(token, config.adminToken)) {
        adminAttempts.reset(request.ip);
        return { role: 'admin', via: 'token', maxUserId: null };
      }
      if (!adminAttempts.allow(request.ip)) throw appErrors.adminRateLimited();
      await logAuthFailure(request, 'invalid_admin_token');
      throw appErrors.adminForbidden(401);
    }
    if (request.headers.authorization) {
      await logAuthFailure(request, 'invalid_authorization');
      throw appErrors.adminForbidden(401);
    }

    const { maxUser } = await authenticate(request);
    const result = await pool.query('SELECT role FROM admin_users WHERE max_user_id = $1', [maxUser.id]);
    const role = result.rows[0]?.role;
    if (!role || !roles.includes(role)) throw appErrors.adminForbidden(403);
    return { role, via: 'initData', maxUserId: maxUser.id, maxUser };
  }

  async function currentRole(request) {
    if (isAdminToken(request)) {
      adminAttempts.reset(request.ip);
      return { role: 'admin', via: 'token', maxUserId: null };
    }
    if (bearerToken(request) !== null) {
      if (!adminAttempts.allow(request.ip)) throw appErrors.adminRateLimited();
      await logAuthFailure(request, 'invalid_admin_token');
      return null;
    }
    const result = verify(request);
    if (!result.ok) return null;
    await rememberChat(result);
    const row = await pool.query('SELECT role FROM admin_users WHERE max_user_id = $1', [result.user.id]);
    const role = row.rows[0]?.role;
    if (!role) return { role: null, via: 'initData', maxUserId: result.user.id };
    return { role, via: 'initData', maxUserId: result.user.id };
  }

  return { authenticate, optional, requireUser, requireRole, currentRole, isAdminToken, verify };
}