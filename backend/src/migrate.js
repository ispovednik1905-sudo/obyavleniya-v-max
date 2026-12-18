import fs from 'node:fs/promises';
import pg from 'pg';
import 'dotenv/config';

const sql = await fs.readFile(new URL('./schema.sql', import.meta.url), 'utf8');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  await pool.query(sql);
  console.log('Database migration completed');
} finally {
  await pool.end();
}
