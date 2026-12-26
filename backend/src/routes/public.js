import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import { appErrors } from '../errors.js';
import { LISTING_SELECT, mapListingDetail, mapListingRow } from '../listing-view.js';
import { listListingsQuerySchema, listingDetailSchema, listingListSchema } from '../schemas.js';
import { getPublicationWindow } from '../settings.js';

const VISIBLE_CONDITION = "l.status = 'published' AND l.moderation_status IN ('approved', 'pending')";

let categoriesCache = { data: null, expiresAt: 0 };

export function invalidateCategoriesCache() {
  categoriesCache = { data: null, expiresAt: 0 };
}

async function loadPublicCategories(pool) {
  if (categoriesCache.data && Date.now() < categoriesCache.expiresAt) return categoriesCache.data;
  const result = await pool.query(
    `SELECT code, label, parent_code, sort, age_rating
     FROM categories
     WHERE enabled = TRUE
     ORDER BY sort, code`
  );
  const rows = result.rows;
  const categories = rows
    .filter((row) => !row.parent_code)
    .map((row) => ({
      code: row.code,
      label: row.label,
      ageRating: row.age_rating,
      children: rows
        .filter((child) => child.parent_code === row.code)
        .map((child) => ({ code: child.code, label: child.label })),
    }));
  categoriesCache = { data: categories, expiresAt: Date.now() + 60_000 };
  return categories;
}

function pageParams(query) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 20 : Number(query.limit);
  if (!Number.isFinite(page) || !Number.isInteger(page) || page < 1 || page > 10_000) {
    throw appErrors.validation('Invalid page');
  }
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw appErrors.validation('Invalid limit');
  }
  return { page, limit };
}

export function registerPublicRoutes(app, ctx) {
  const { pool, config, redis, auth } = ctx;

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/ready', async (_request, reply) => {
    const failed = [];
    try {
      await pool.query('SELECT 1');
    } catch {
      failed.push('postgres');
    }
    try {
      await redis.ping();
    } catch {
      failed.push('redis');
    }
    try {
      await fs.access(config.mediaDirectory, fsConstants.W_OK);
    } catch {
      failed.push('media');
    }
    if (failed.length) {
      return reply.code(503).send({ ok: false, failed });
    }
    return { ok: true };
  });

  app.get('/api/public-config', async () => {
    const versionResult = await pool.query('SELECT MAX(updated_at) AS version FROM categories');
    const version = versionResult.rows[0]?.version
      ? new Date(versionResult.rows[0].version).toISOString()
      : '1';
    const publicationWindow = await getPublicationWindow(pool);
    return {
      privacyVersion: config.privacyVersion,
      categoriesVersion: version,
      maxBotUsername: config.botUsername,
      publicationWindow,
      serverTime: new Date().toISOString(),
    };
  });

  app.get('/api/categories', async () => loadPublicCategories(pool));

  app.get(
    '/api/listings',
    {
      schema: {
        querystring: listListingsQuerySchema,
        response: { 200: listingListSchema },
      },
    },
    async (request) => {
      const { page, limit } = pageParams(request.query);
      const query = request.query;
      const conditions = [VISIBLE_CONDITION];
      const values = [];
      const add = (value) => {
        values.push(value);
        return `$${values.length}`;
      };

      if (query.categoryCode) conditions.push(`l.category_code = ${add(query.categoryCode)}`);
      if (query.category) conditions.push(`c.label = ${add(query.category)}`);
      if (query.subcategoryCode) conditions.push(`l.subcategory_code = ${add(query.subcategoryCode)}`);
      if (query.subcategory) conditions.push(`sc.label = ${add(query.subcategory)}`);
      if (query.minPrice !== undefined) {
        const value = Number(query.minPrice);
        if (!Number.isFinite(value)) throw appErrors.validation('Invalid minPrice');
        conditions.push(`l.price IS NOT NULL AND l.price >= ${add(value)}`);
      }
      if (query.maxPrice !== undefined) {
        const value = Number(query.maxPrice);
        if (!Number.isFinite(value)) throw appErrors.validation('Invalid maxPrice');
        conditions.push(`l.price IS NOT NULL AND l.price <= ${add(value)}`);
      }
      if (query.search) {
        const pattern = `%${String(query.search).trim()}%`;
        const placeholder = add(pattern);
        conditions.push(`(l.title ILIKE ${placeholder} OR l.description ILIKE ${placeholder})`);
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const count = await pool.query(
        `SELECT COUNT(*) FROM listings l
         LEFT JOIN categories c ON c.code = l.category_code
         LEFT JOIN categories sc ON sc.code = l.subcategory_code
         ${where}`,
        values
      );
      const data = await pool.query(
        `${LISTING_SELECT} ${where} ORDER BY l.created_at DESC LIMIT ${add(limit)} OFFSET ${add(
          (page - 1) * limit
        )}`,
        values
      );
      return {
        listings: data.rows.map(mapListingRow),
        page,
        limit,
        total: Number(count.rows[0].count),
      };
    }
  );

  app.get(
    '/api/listings/:id',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', pattern: '^\\d{1,18}$' } },
          required: ['id'],
        },
        response: { 200: listingDetailSchema },
      },
    },
    async (request, reply) => {
      const result = await pool.query(`${LISTING_SELECT} WHERE l.id = $1`, [request.params.id]);
      const row = result.rows[0];
      if (!row) return reply.code(404).send({ code: 'listing.not_found', message: 'Listing not found' });
      const viewer = await auth.optional(request);
      const isOwner = viewer?.maxUser.id === String(row.user_id);
      const visible = row.status === 'published' && ['approved', 'pending'].includes(row.moderation_status);
      if (!visible && !isOwner) {
        return reply.code(404).send({ code: 'listing.not_found', message: 'Listing not found' });
      }
      return mapListingDetail(row);
    }
  );

  app.get(
    '/api/sellers/:userId',
    {
      schema: {
        params: {
          type: 'object',
          properties: { userId: { type: 'string', pattern: '^\\d{1,30}$' } },
          required: ['userId'],
        },
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            page: { type: 'integer', minimum: 1, maximum: 10000 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request, reply) => {
      const userId = request.params.userId;
      const sellerResult = await pool.query('SELECT * FROM users WHERE user_id = $1', [userId]);
      const seller = sellerResult.rows[0];
      if (!seller) {
        return reply.code(404).send({ code: 'seller.not_found', message: 'Seller not found' });
      }
      const page = request.query.page === undefined ? 1 : Number(request.query.page);
      const limit = request.query.limit === undefined ? 100 : Number(request.query.limit);
      if (!Number.isInteger(page) || page < 1 || page > 10_000) {
        throw appErrors.validation('Invalid page');
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw appErrors.validation('Invalid limit');
      }
      const viewer = await auth.optional(request);
      const isOwner = viewer?.maxUser.id === userId;
      const filter = isOwner ? 'WHERE l.user_id = $1' : `WHERE l.user_id = $1 AND ${VISIBLE_CONDITION}`;
      const total = await pool.query(`SELECT COUNT(*) FROM listings l ${filter}`, [userId]);
      const listings = await pool.query(
        `${LISTING_SELECT} ${filter} ORDER BY l.created_at DESC LIMIT $2 OFFSET $3`,
        [userId, limit, (page - 1) * limit]
      );
      return {
        seller: {
          id: seller.user_id,
          username: seller.username || '',
          first_name: seller.first_name || '',
          photo_url: seller.photo_url || null,
        },
        listings: listings.rows.map(mapListingRow),
        total: Number(total.rows[0].count),
        page,
        limit,
        is_owner: Boolean(isOwner),
      };
    }
  );

  }