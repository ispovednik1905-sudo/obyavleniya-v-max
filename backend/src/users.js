export async function upsertUser(db, user) {
  const values = [user.id, user.username || '', user.first_name || '', user.photo_url || ''];
  const upsert = await db.query(
    `INSERT INTO users (user_id, username, first_name, photo_url, last_seen_at)
     VALUES ($1, NULLIF($2, ''), $3, NULLIF($4, ''), NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET username = COALESCE(NULLIF(EXCLUDED.username, ''), users.username),
           first_name = COALESCE(NULLIF(EXCLUDED.first_name, ''), users.first_name),
           photo_url = COALESCE(EXCLUDED.photo_url, users.photo_url),
           last_seen_at = NOW(),
           updated_at = NOW()
       WHERE users.last_seen_at < NOW() - INTERVAL '5 minutes'
          OR users.username IS DISTINCT FROM COALESCE(NULLIF(EXCLUDED.username, ''), users.username)
          OR users.first_name IS DISTINCT FROM COALESCE(NULLIF(EXCLUDED.first_name, ''), users.first_name)
          OR users.photo_url IS DISTINCT FROM COALESCE(EXCLUDED.photo_url, users.photo_url)
     RETURNING *`,
    values
  );
  if (upsert.rows.length) return upsert.rows[0];

  const existing = await db.query('SELECT * FROM users WHERE user_id = $1', [user.id]);
  if (existing.rows.length) return existing.rows[0];

  const inserted = await db.query(
    `INSERT INTO users (user_id, username, first_name, photo_url, last_seen_at)
     VALUES ($1, NULLIF($2, ''), $3, NULLIF($4, ''), NOW())
     ON CONFLICT (user_id) DO NOTHING
     RETURNING *`,
    values
  );
  if (inserted.rows.length) return inserted.rows[0];
  const fallback = await db.query('SELECT * FROM users WHERE user_id = $1', [user.id]);
  return fallback.rows[0];
}

export function sellerFromRow(row) {
  if (!row) return null;
  return {
    id: String(row.seller_id ?? row.user_id ?? ''),
    username: row.seller_username ?? row.username ?? '',
    first_name: row.seller_first_name ?? row.first_name ?? '',
    photo_url: row.seller_photo_url ?? row.photo_url ?? null,
  };
}