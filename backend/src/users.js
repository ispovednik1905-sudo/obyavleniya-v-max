export async function upsertUser(db, user) {
  const result = await db.query(
    `INSERT INTO users (user_id, username, first_name, photo_url, last_seen_at)
     VALUES ($1, NULLIF($2, ''), $3, NULLIF($4, ''), NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET username = COALESCE(NULLIF(EXCLUDED.username, ''), users.username),
           first_name = COALESCE(NULLIF(EXCLUDED.first_name, ''), users.first_name),
           photo_url = COALESCE(EXCLUDED.photo_url, users.photo_url),
           last_seen_at = NOW(),
           updated_at = NOW()
     RETURNING *`,
    [user.id, user.username || '', user.first_name || '', user.photo_url || '']
  );
  return result.rows[0];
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