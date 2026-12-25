import 'dotenv/config';

const ALLOWED_ENVS = new Set(['development', 'test', 'staging', 'production']);

function required(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Environment variable ${name} is required`);
  }
  return value.trim();
}

function optional(env, name, fallback = '') {
  const value = env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return value === 'true' || value === '1';
}

function parseInteger(env, name, { min, max, fallback }) {
  const raw = optional(env, name, '');
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Environment variable ${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseTrustProxy(value) {
  if (!value || value === 'false') return false;
  if (value === 'true') return true;
  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : value;
}

export function loadConfig(env = process.env) {
  const nodeEnv = required(env, 'NODE_ENV');
  if (!ALLOWED_ENVS.has(nodeEnv)) {
    throw new Error(`NODE_ENV must be one of: ${[...ALLOWED_ENVS].join(', ')}`);
  }
  const isProduction = nodeEnv === 'production';
  const allowDevAuth = parseBool(env.ALLOW_DEV_AUTH);
  if (allowDevAuth && isProduction) {
    throw new Error('ALLOW_DEV_AUTH cannot be enabled in production');
  }

  const databaseUrl = required(env, 'DATABASE_URL');
  const redisUrl = required(env, 'REDIS_URL');

  if (isProduction) {
    for (const name of [
      'MAX_BOT_TOKEN',
      'MAX_BOT_USERNAME',
      'PUBLISH_CHAT_ID',
      'MINI_APP_URL',
      'ADMIN_TOKEN',
      'SECRETS_KEY',
      'CORS_ORIGINS',
    ]) {
      required(env, name);
    }
  }

  const secretsKey = optional(env, 'SECRETS_KEY');
  if (!secretsKey) {
    console.warn('SECRETS_KEY is empty: VK secrets cannot be stored until it is configured');
  } else if (Buffer.from(secretsKey, 'base64').length !== 32) {
    throw new Error('SECRETS_KEY must be 32 bytes encoded as base64');
  }
  const adminToken = optional(env, 'ADMIN_TOKEN');
  if (isProduction && adminToken && adminToken.length < 32) {
    throw new Error('ADMIN_TOKEN must contain at least 32 characters in production');
  }

  const corsOrigins = optional(
    env,
    'CORS_ORIGINS',
    isProduction ? '' : 'http://localhost:5173'
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    nodeEnv,
    isProduction,
    port: parseInteger(env, 'PORT', { min: 1, max: 65535, fallback: 3000 }),
    logLevel: optional(env, 'LOG_LEVEL', 'info'),
    databaseUrl,
    redisUrl,
    botToken: optional(env, 'MAX_BOT_TOKEN'),
    botUsername: optional(env, 'MAX_BOT_USERNAME'),
    maxWebhookSecret: optional(env, 'MAX_WEBHOOK_SECRET'),
    publishChatId: optional(env, 'PUBLISH_CHAT_ID'),
    miniAppUrl: optional(env, 'MINI_APP_URL'),
    uploadUrl: optional(env, 'MAX_UPLOAD_URL', 'https://platform-api2.max.ru/uploads?type=image'),
    messagesUrl: optional(env, 'MAX_MESSAGES_URL', 'https://platform-api2.max.ru/messages'),
    adminToken,
    maxAlertChatId: optional(env, 'MAX_ALERT_CHAT_ID'),
    maxAuthMaxAgeSeconds: parseInteger(env, 'MAX_AUTH_MAX_AGE_SECONDS', {
      min: 1,
      max: 3600,
      fallback: 600,
    }),
    allowDevAuth,
    secretsKey,
    secretsKeyVersion: parseInteger(env, 'SECRETS_KEY_VERSION', { min: 1, max: 1_000_000, fallback: 1 }),
    corsOrigins,
    trustProxy: parseTrustProxy(optional(env, 'TRUST_PROXY', 'false')),
    mediaDirectory: optional(env, 'MEDIA_DIRECTORY', './data/media'),
    mediaMaxBytes: parseInteger(env, 'MEDIA_MAX_BYTES', {
      min: 1024,
      max: 50 * 1024 * 1024,
      fallback: 10 * 1024 * 1024,
    }),
    mediaMaxWidth: parseInteger(env, 'MEDIA_MAX_WIDTH', { min: 200, max: 5000, fallback: 2000 }),
    privacyVersion: optional(env, 'PRIVACY_VERSION', '2026-12-01'),
    syncEnabled: parseBool(env.SYNC_ENABLED),
    plusvibeApiKey: optional(env, 'PLUSVIBE_API_KEY'),
    plusvibeBaseUrl: optional(env, 'PLUSVIBE_BASE_URL', 'https://plusvibeapi.ru/v1').replace(/\/+$/, ''),
    plusvibePlanModel: optional(env, 'PLUSVIBE_PLAN_MODEL', 'deepseek-v4-flash-0731:free'),
    plusvibeTextModel: optional(env, 'PLUSVIBE_TEXT_MODEL', 'deepseek-v4.1-flash-1214'),
    plusvibeImageModel: optional(env, 'PLUSVIBE_IMAGE_MODEL', 'nano-banana-3'),
    plusvibeVisionModel: optional(env, 'PLUSVIBE_VISION_MODEL', 'google/gemini-3.1-flash-lite'),
    vkAccessToken: optional(env, 'VK_ACCESS_TOKEN'),
    vkServiceKey: optional(env, 'VK_SERVICE_KEY'),
    vkApiVersion: optional(env, 'VK_API_VERSION', '5.199'),
    vkApiUrl: optional(env, 'VK_API_URL', 'https://api.vk.com/method'),
    vkConfirmationCode: optional(env, 'VK_CONFIRMATION_CODE'),
    vkCallbackSecret: optional(env, 'VK_CALLBACK_SECRET'),
    vkClientId: optional(env, 'VK_CLIENT_ID'),
    vkClientSecret: optional(env, 'VK_CLIENT_SECRET'),
    vkRedirectUri: optional(env, 'VK_REDIRECT_URI'),
    vkOAuthLoginEnabled: parseBool(env.VK_OAUTH_LOGIN_ENABLED, true),
    imageTag: optional(env, 'IMAGE_TAG', 'dev'),
    quotas: {
      listingsPerDay: parseInteger(env, 'LISTINGS_PER_DAY', { min: 1, max: 1000, fallback: 20 }),
      uploadsPerDay: parseInteger(env, 'UPLOADS_PER_DAY', { min: 1, max: 10_000, fallback: 100 }),
      uploadsPerHour: parseInteger(env, 'UPLOADS_PER_HOUR', { min: 1, max: 10_000, fallback: 20 }),
      listingsPerMinute: parseInteger(env, 'LISTINGS_PER_MINUTE', { min: 1, max: 10_000, fallback: 5 }),
      requestsPerMinute: parseInteger(env, 'REQUESTS_PER_MINUTE', { min: 10, max: 100_000, fallback: 100 }),
    },
  };
}

