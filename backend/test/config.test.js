import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

const base = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

test('NODE_ENV is mandatory', () => {
  assert.throws(() => loadConfig({ ...base }), /NODE_ENV is required/);
});

test('unknown NODE_ENV is rejected', () => {
  assert.throws(() => loadConfig({ ...base, NODE_ENV: 'prod' }), /NODE_ENV must be one of/);
});

test('production requires bot and admin configuration', () => {
  assert.throws(
    () => loadConfig({ ...base, NODE_ENV: 'production' }),
    /MAX_BOT_TOKEN is required/
  );
});

test('ALLOW_DEV_AUTH is forbidden in production', () => {
  assert.throws(
    () =>
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        MAX_BOT_TOKEN: 't',
        MAX_BOT_USERNAME: 'bot',
        PUBLISH_CHAT_ID: '1',
        MINI_APP_URL: 'https://example.com/',
        ADMIN_TOKEN: 'a',
        CORS_ORIGINS: 'https://example.com',
        ALLOW_DEV_AUTH: 'true',
      }),
    /ALLOW_DEV_AUTH cannot be enabled in production/
  );
});

test('production rejects a weak ADMIN_TOKEN and a malformed SECRETS_KEY', () => {
  const production = {
    ...base,
    NODE_ENV: 'production',
    MAX_BOT_TOKEN: 'token',
    MAX_BOT_USERNAME: 'bot',
    PUBLISH_CHAT_ID: '1',
    MINI_APP_URL: 'https://example.com/',
    ADMIN_TOKEN: 'short',
    SECRETS_KEY: 'not-a-key',
    CORS_ORIGINS: 'https://example.com',
  };
  assert.throws(() => loadConfig(production), /SECRETS_KEY must be 32 bytes/);
  assert.throws(
    () =>
      loadConfig({
        ...production,
        SECRETS_KEY: Buffer.alloc(32, 1).toString('base64'),
      }),
    /ADMIN_TOKEN must contain at least 32 characters/
  );
});

test('development config gets sane defaults', () => {
  const config = loadConfig({ ...base, NODE_ENV: 'development' });
  assert.equal(config.port, 3000);
  assert.equal(config.maxAuthMaxAgeSeconds, 600);
  assert.equal(config.privacyVersion, '2026-12-01');
  assert.equal(config.quotas.listingsPerDay, 20);
  assert.equal(config.allowDevAuth, false);
});

test('quota overrides are validated', () => {
  const config = loadConfig({ ...base, NODE_ENV: 'test', LISTINGS_PER_DAY: '3' });
  assert.equal(config.quotas.listingsPerDay, 3);
  assert.throws(
    () => loadConfig({ ...base, NODE_ENV: 'test', LISTINGS_PER_DAY: '0' }),
    /LISTINGS_PER_DAY/
  );
});