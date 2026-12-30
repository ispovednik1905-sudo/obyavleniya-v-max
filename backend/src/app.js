import crypto from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import compress from '@fastify/compress';
import multipart from '@fastify/multipart';
import { createAuthService } from './auth.js';
import { createSecretsFromEnv } from './secrets.js';
import { createMediaStorage } from './upload.js';
import { createVkClient } from './vk.js';
import { createSlidingWindowLimiter } from './rate-limiter.js';
import { appErrorBody, isAppError } from './errors.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerListingRoutes } from './routes/listings.js';
import { registerWebhookRoutes } from './routes/webhook.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerModerationRoutes } from './routes/moderation.js';
import { registerVkOAuthRoutes } from './routes/vk-oauth.js';
import { registerMaxWebhookRoutes } from './routes/max-webhook.js';
import { registerContentRoutes } from './routes/content.js';
import { registerAdsRoutes } from './routes/ads.js';

const RATE_LIMIT_EXEMPT = new Set(['/api/health', '/api/ready', '/api/webhook/vk', '/api/max/webhook']);

export async function buildApp({ config, pool, queue, heavyQueue = null, redis, logger = true }) {
  const app = Fastify({
    logger: logger === false ? false : { level: config.logLevel },
    trustProxy: config.trustProxy,
    genReqId: () => crypto.randomUUID(),
    bodyLimit: 1024 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  await app.register(compress, { global: true });
  await app.register(cors, {
    origin: config.corsOrigins.length ? config.corsOrigins : false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Max-Init-Data', 'Authorization'],
    maxAge: 86400,
  });
  await app.register(multipart, {
    limits: {
      fileSize: config.mediaMaxBytes,
      files: 1,
      fields: 10,
      parts: 20,
    },
  });

  const auth = createAuthService({ pool, config });
  const secrets = createSecretsFromEnv(process.env);
  const storage = createMediaStorage({ config });
  const vk = createVkClient({ apiUrl: config.vkApiUrl, apiVersion: config.vkApiVersion });
  await storage.ensureDirectories();

  const ctx = { app, config, pool, queue, heavyQueue, redis, auth, secrets, storage, vk };
  const requestLimiter = createSlidingWindowLimiter({
    limit: config.quotas.requestsPerMinute,
    windowMs: 60_000,
  });

  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (RATE_LIMIT_EXEMPT.has(path) || path.startsWith('/api/media/')) return;
    if (!requestLimiter.allow(request.ip)) {
      return reply.code(429).send({ code: 'quota.exceeded', message: 'Too many requests' });
    }
  });

  registerPublicRoutes(app, ctx);
  registerMediaRoutes(app, ctx);
  registerListingRoutes(app, ctx);
  registerWebhookRoutes(app, ctx);
  registerMaxWebhookRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerVkOAuthRoutes(app, ctx);
  registerModerationRoutes(app, ctx);
  registerContentRoutes(app, ctx);
  registerAdsRoutes(app, ctx);

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({ code: 'not_found', message: 'Route not found' });
  });

  app.setErrorHandler((error, request, reply) => {
    if (isAppError(error)) {
      return reply.code(error.statusCode).send(appErrorBody(error));
    }
    if (error.validation) {
      return reply.code(400).send({
        code: 'validation.invalid',
        message: 'Validation failed',
        details: error.validation.map((item) => ({
          path: item.instancePath,
          message: item.message,
        })),
      });
    }
    if (error.code === 'FST_REQ_FILE_TOO_LARGE' || error.code === 'FST_FILES_LIMIT') {
      return reply.code(413).send({ code: 'media.size', message: 'Image is too large' });
    }
    if (error.statusCode === 400) {
      return reply.code(400).send({ code: 'validation.invalid', message: 'Bad request' });
    }
    request.log.error({ err: error }, 'request failed');
    return reply.code(500).send({ code: 'server.error', message: 'Internal server error' });
  });

  return app;
}