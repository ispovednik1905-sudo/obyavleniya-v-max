import pg from 'pg';

export function createPool(config) {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: Number(process.env.DB_POOL_MAX || 10),
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS || 15000),
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS || 30000),
    connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS || 5000),
    application_name: 'obyavleniya-max',
  });
  pool.on('error', (error) => {
    console.error('Unexpected PostgreSQL pool error', error);
  });
  return pool;
}