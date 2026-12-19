import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'dotenv/config';
import { CATEGORY_ROWS } from './categories.js';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const migrationsDirectory = path.resolve(currentDirectory, '../migrations');
const CLEANUP_VERSION = '009';

export async function seedCategories(db) {
  for (const row of CATEGORY_ROWS) {
    await db.query(
      `INSERT INTO categories (code, label, parent_code, sort, age_rating, moderation_mode)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (code) DO NOTHING`,
      [row.code, row.label, row.parentCode, row.sort, row.ageRating, row.moderationMode]
    );
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const skipCleanup = process.env.MIGRATE_SKIP_CLEANUP === 'true';
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

  const files = (await fs.readdir(migrationsDirectory))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

  try {
    await pool.query('SELECT pg_advisory_lock(hashtext($1))', ['obyavleniya-max-migrate']);
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`
    );
    const appliedResult = await pool.query('SELECT version FROM schema_migrations');
    const applied = new Set(appliedResult.rows.map((row) => row.version));

    if (dryRun) {
      for (const file of files) {
        const version = file.split('_')[0];
        const status = applied.has(version)
          ? 'applied'
          : version === CLEANUP_VERSION && skipCleanup
            ? 'skipped (MIGRATE_SKIP_CLEANUP=true)'
            : 'pending';
        console.log(`${file}: ${status}`);
      }
      return;
    }

    for (const file of files) {
      const version = file.split('_')[0];
      if (applied.has(version)) continue;
      if (version === CLEANUP_VERSION && skipCleanup) {
        console.log(`Skipping ${file} (MIGRATE_SKIP_CLEANUP=true)`);
        continue;
      }
      const sql = await fs.readFile(path.join(migrationsDirectory, file), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
        await client.query('COMMIT');
        console.log(`Applied ${file}`);
        if (version === '002') {
          await seedCategories(pool);
          console.log('Seeded categories after 002');
        }
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
      } finally {
        client.release();
      }
    }

    await seedCategories(pool);
    console.log('Database migrations completed');
  } finally {
    try {
      await pool.query("SELECT pg_advisory_unlock(hashtext($1))", ['obyavleniya-max-migrate']);
    } catch {
      // ignore
    }
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});