import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';

export const TEST_BOT_TOKEN = 'test-bot-token';
export const TEST_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');

export function signInitData({
  user = { id: 42, username: 'seller', first_name: 'Ivan', photo_url: 'https://example.com/a.jpg' },
  authDate = Math.floor(Date.now() / 1000),
  botToken = TEST_BOT_TOKEN,
  extra = {},
} = {}) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    user: JSON.stringify(user),
    ...extra,
  });
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const checkString = entries.map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

export function testConfig(overrides = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://ads_user:test@127.0.0.1:5432/obyavleniya_test',
    REDIS_URL: 'redis://127.0.0.1:6379',
    MAX_BOT_TOKEN: TEST_BOT_TOKEN,
    MAX_BOT_USERNAME: 'testbot',
    ADMIN_TOKEN: 'admin-token',
    SECRETS_KEY: TEST_SECRETS_KEY,
    PRIVACY_VERSION: '2026-12-01',
    CORS_ORIGINS: 'http://localhost:5173',
    ...overrides,
  });
}