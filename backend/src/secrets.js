import crypto from 'node:crypto';

const KEY_BYTES = 32;
const IV_BYTES = 12;

export function decodeSecretsKey(base64) {
  if (typeof base64 !== 'string' || !base64) {
    throw new Error('SECRETS_KEY is required to store VK credentials');
  }
  const key = Buffer.from(base64, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error('SECRETS_KEY must be 32 bytes encoded as base64');
  }
  return key;
}

export function createSecrets({ keyBase64, keyVersion = 1 }) {
  const key = decodeSecretsKey(keyBase64);

  function encrypt(plaintext) {
    if (typeof plaintext !== 'string' || plaintext === '') {
      throw new Error('Cannot encrypt an empty value');
    }
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, ciphertext]).toString('base64');
  }

  function decrypt(payload) {
    if (typeof payload !== 'string' || payload === '') return null;
    const raw = Buffer.from(payload, 'base64');
    if (raw.length <= IV_BYTES + 16) return null;
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + 16);
    const ciphertext = raw.subarray(IV_BYTES + 16);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  return { keyVersion, encrypt, decrypt };
}

export function createSecretsFromEnv(env = process.env, { required = false } = {}) {
  const keyBase64 = env.SECRETS_KEY;
  if (!keyBase64) {
    if (required) throw new Error('SECRETS_KEY is required');
    return null;
  }
  const version = Number(env.SECRETS_KEY_VERSION || 1);
  return createSecrets({ keyBase64, keyVersion: Number.isInteger(version) ? version : 1 });
}

export function maskSecret(value) {
  if (!value) return null;
  return `••••${String(value).slice(-4)}`;
}