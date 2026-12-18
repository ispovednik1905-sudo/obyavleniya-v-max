import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import pg from 'pg';
import { config } from './config.js';
import { CATEGORIES } from './categories.js';
import { publishListing, uploadImage, verifyInitData } from './max.js';

if (!config.databaseUrl) throw new Error('DATABASE_URL is required');

const fastify = Fastify({ logger: true });
await fastify.register(cors, { origin: true });
await fastify.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 10 } });

const pool = new pg.Pool({ connectionString: config.databaseUrl });
fastify.addHook('onClose', async () => pool.end());

function getUser(request) {
  const initData = request.headers['x-max-init-data'];
  return verifyInitData(Array.isArray(initData) ? initData[0] : initData, config.botToken, config.nodeEnv);
}

fastify.get('/api/health', async () => ({ ok: true }));
fastify.get('/api/categories', async () => CATEGORIES);

fastify.post('/api/upload', async (request, reply) => {
  if (!getUser(request)) return reply.code(401).send({ error: 'Не удалось проверить пользователя MAX' });
  const file = await request.file();
  if (!file) return reply.code(400).send({ error: 'Файл не передан' });
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) {
    return reply.code(400).send({ error: 'Разрешены JPEG, PNG, WebP и GIF' });
  }
  const buffer = await file.toBuffer();
  const token = await uploadImage(buffer, file.filename, file.mimetype, config.botToken, config.uploadUrl);
  return { token };
});

fastify.post('/api/listings', async (request, reply) => {
  const user = getUser(request);
  if (!user) return reply.code(401).send({ error: 'Не удалось проверить пользователя MAX' });
  const body = request.body || {};
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim();
  const phone = String(body.phone || '').trim();
  const category = CATEGORIES.find((item) => item.value === body.category || item.label === body.category);
  if (!title || title.length > 200) return reply.code(400).send({ error: 'Укажите заголовок до 200 символов' });
  if (!description || description.length > 5000) return reply.code(400).send({ error: 'Укажите описание до 5000 символов' });
  if (!phone) return reply.code(400).send({ error: 'Укажите телефон' });
  if (!category) return reply.code(400).send({ error: 'Выберите категорию' });
  const subcategory = category.children.includes(body.subcategory) ? body.subcategory : null;
  if (body.price != null && (!Number.isFinite(Number(body.price)) || Number(body.price) < 0)) {
    return reply.code(400).send({ error: 'Некорректная цена' });
  }
  const imageTokens = Array.isArray(body.imageTokens) ? body.imageTokens.slice(0, 10) : [];

  const result = await pool.query(
    `INSERT INTO listings
      (user_id, username, first_name, photo_url, title, description, price, category, subcategory, phone, image_tokens)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [user.id, user.username, user.first_name, user.photo_url, title, description,
      body.price == null ? null : Number(body.price), category.label, subcategory, phone,
      JSON.stringify(imageTokens)]
  );
  const listing = result.rows[0];
  await publishListing(
    listing,
    config.botToken,
    config.messagesUrl,
    config.miniAppUrl,
    config.publishChatId,
    config.botUsername
  );
  return { ok: true, listing };
});

fastify.patch('/api/listings/:id/sold', async (request, reply) => {
  const user = getUser(request);
  if (!user) return reply.code(401).send({ error: 'Не удалось проверить пользователя MAX' });
  const id = String(request.params.id);
  if (!/^\d+$/.test(id)) return reply.code(400).send({ error: 'Некорректный ID объявления' });

  const result = await pool.query(
    'UPDATE listings SET is_sold = TRUE WHERE id = $1 AND user_id = $2 RETURNING *',
    [id, user.id]
  );
  if (!result.rows.length) {
    return reply.code(404).send({ error: 'Объявление не найдено или принадлежит другому пользователю' });
  }
  return { listing: result.rows[0] };
});

fastify.get('/api/listings', async (request) => {
  const query = request.query;
  const page = Math.max(1, Number(query.page || 1));
  const limit = Math.min(50, Math.max(1, Number(query.limit || 20)));
  const offset = (page - 1) * limit;
  const conditions = [];
  const values = [];
  const add = (value) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (query.category) conditions.push(`category = ${add(String(query.category))}`);
  if (query.subcategory) conditions.push(`subcategory = ${add(String(query.subcategory))}`);
  if (query.minPrice !== undefined) conditions.push(`price IS NOT NULL AND price >= ${add(Number(query.minPrice))}`);
  if (query.maxPrice !== undefined) conditions.push(`price IS NOT NULL AND price <= ${add(Number(query.maxPrice))}`);
  if (query.search) {
    const pattern = `%${String(query.search)}%`;
    conditions.push(`(title ILIKE ${add(pattern)} OR description ILIKE ${add(pattern)})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const count = await pool.query(`SELECT COUNT(*) FROM listings ${where}`, values);
  const data = await pool.query(
    `SELECT * FROM listings ${where} ORDER BY created_at DESC LIMIT ${add(limit)} OFFSET ${add(offset)}`,
    values
  );
  return { listings: data.rows, page, limit, total: Number(count.rows[0].count) };
});

fastify.get('/api/sellers/:userId', async (request, reply) => {
  const userId = String(request.params.userId);
  if (!/^\d+$/.test(userId)) return reply.code(400).send({ error: 'Некорректный ID продавца' });
  const seller = await pool.query(
    'SELECT user_id, username, first_name, photo_url FROM listings WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
    [userId]
  );
  if (!seller.rows.length) return reply.code(404).send({ error: 'Продавец не найден' });
  const listings = await pool.query('SELECT * FROM listings WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
  return { seller: seller.rows[0], listings: listings.rows };
});

try {
  await fastify.listen({ port: config.port, host: '0.0.0.0' });
} catch (error) {
  fastify.log.error(error);
  process.exit(1);
}
