import { appErrors } from './errors.js';

export async function consumeListingQuota(db, userId, limit) {
  const result = await db.query(
    `INSERT INTO usage_daily (user_id, day, uploads, listings)
     VALUES ($1, CURRENT_DATE, 0, 1)
     ON CONFLICT (user_id, day) DO UPDATE
       SET listings = usage_daily.listings + 1, updated_at = NOW()
       WHERE usage_daily.listings + 1 <= $2
     RETURNING listings, uploads`,
    [userId, limit]
  );
  if (!result.rows.length) throw appErrors.quotaExceeded('listings');
  return result.rows[0];
}

export async function consumeUploadQuota(db, userId, limit) {
  const result = await db.query(
    `INSERT INTO usage_daily (user_id, day, uploads, listings)
     VALUES ($1, CURRENT_DATE, 1, 0)
     ON CONFLICT (user_id, day) DO UPDATE
       SET uploads = usage_daily.uploads + 1, updated_at = NOW()
       WHERE usage_daily.uploads + 1 <= $2
     RETURNING listings, uploads`,
    [userId, limit]
  );
  if (!result.rows.length) throw appErrors.quotaExceeded('uploads');
  return result.rows[0];
}

export async function releaseUploadQuota(db, userId) {
  await db.query(
    `UPDATE usage_daily
     SET uploads = GREATEST(uploads - 1, 0), updated_at = NOW()
     WHERE user_id = $1 AND day = CURRENT_DATE`,
    [userId]
  );
}

export async function getUsage(db, userId) {
  const result = await db.query(
    'SELECT uploads, listings FROM usage_daily WHERE user_id = $1 AND day = CURRENT_DATE',
    [userId]
  );
  return result.rows[0] || { uploads: 0, listings: 0 };
}