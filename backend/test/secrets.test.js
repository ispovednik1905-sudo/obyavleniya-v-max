import test from 'node:test';
import assert from 'node:assert/strict';
import { createSecrets, decodeSecretsKey } from '../src/secrets.js';
import { TEST_SECRETS_KEY } from './helpers.js';

test('AES-256-GCM roundtrip preserves secrets', () => {
  const secrets = createSecrets({ keyBase64: TEST_SECRETS_KEY });
  const encrypted = secrets.encrypt('vk-access-token');
  assert.notEqual(encrypted, 'vk-access-token');
  assert.equal(secrets.decrypt(encrypted), 'vk-access-token');
});

test('tampered ciphertext is rejected', () => {
  const secrets = createSecrets({ keyBase64: TEST_SECRETS_KEY });
  const encrypted = secrets.encrypt('secret');
  const raw = Buffer.from(encrypted, 'base64');
  raw[raw.length - 1] ^= 0xff;
  assert.equal(secrets.decrypt(raw.toString('base64')), null);
});

test('keys must be 32 bytes', () => {
  assert.throws(() => decodeSecretsKey(Buffer.alloc(16).toString('base64')), /32 bytes/);
  assert.throws(() => decodeSecretsKey(''), /SECRETS_KEY is required/);
});

test('different keys cannot decrypt each other', () => {
  const first = createSecrets({ keyBase64: TEST_SECRETS_KEY });
  const second = createSecrets({ keyBase64: Buffer.alloc(32, 9).toString('base64') });
  assert.equal(second.decrypt(first.encrypt('value')), null);
});