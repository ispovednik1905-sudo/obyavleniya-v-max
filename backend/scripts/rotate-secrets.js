import 'dotenv/config';
import pg from 'pg';
import { createSecrets } from '../src/secrets.js';

const currentBase64 = process.env.SECRETS_KEY;
const currentVersion = Number(process.env.SECRETS_KEY_VERSION || 1);
const previousBase64 = process.env.SECRETS_KEY_PREVIOUS;
const dryRun = process.argv.includes('--dry-run');

if (!currentBase64) throw new Error('SECRETS_KEY is required');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

const current = createSecrets({ keyBase64: currentBase64, keyVersion: currentVersion });
const previous = previousBase64
  ? createSecrets({ keyBase64: previousBase64, keyVersion: Math.max(currentVersion - 1, 1) })
  : null;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

function decryptWithAvailableKeys(payload, groupId) {
  if (!payload) return null;
  const fromCurrent = current.decrypt(payload);
  if (fromCurrent !== null) return fromCurrent;
  if (previous) {
    const fromPrevious = previous.decrypt(payload);
    if (fromPrevious !== null) return fromPrevious;
  }
  throw new Error(`Cannot decrypt credentials of vk_group id=${groupId} with available keys`);
}

try {
  const result = await pool.query(
    `SELECT id, vk_group_id, key_version, token_encrypted, callback_secret_encrypted
     FROM vk_groups
     WHERE key_version < $1
     ORDER BY id`,
    [currentVersion]
  );

  if (!result.rows.length) {
    console.log(`Nothing to rotate: all vk_groups use key_version ${currentVersion}`);
  } else if (dryRun) {
    console.log(`Would rotate ${result.rows.length} vk_groups to key_version ${currentVersion}`);
  } else {
    for (const row of result.rows) {
      const token = decryptWithAvailableKeys(row.token_encrypted, row.id);
      const callbackSecret = decryptWithAvailableKeys(row.callback_secret_encrypted, row.id);
      await pool.query(
        `UPDATE vk_groups
         SET token_encrypted = $2, callback_secret_encrypted = $3, key_version = $4, updated_at = NOW()
         WHERE id = $1`,
        [
          row.id,
          token ? current.encrypt(token) : null,
          callbackSecret ? current.encrypt(callbackSecret) : null,
          currentVersion,
        ]
      );
      console.log(`Rotated vk_group id=${row.id} (vk_group_id=${row.vk_group_id})`);
    }
    console.log(`Rotated ${result.rows.length} vk_groups to key_version ${currentVersion}`);
  }
} finally {
  await pool.end();
}