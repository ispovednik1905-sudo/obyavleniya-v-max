export const LISTING_SELECT = `
  SELECT l.id, l.title, l.description, l.price, l.phone, l.is_sold, l.age_rating,
         l.created_at, l.status, l.moderation_status, l.moderation_reason,
         l.scheduled_publish_at,
         l.category_code, c.label AS category_label,
         l.subcategory_code, sc.label AS subcategory_label,
         l.user_id,
         u.username AS seller_username, u.first_name AS seller_first_name, u.photo_url AS seller_photo_url,
         (SELECT COALESCE(json_agg(json_build_object('id', m.id) ORDER BY lm.position), '[]'::json)
            FROM listing_media lm
            JOIN media_assets m ON m.id = lm.asset_id
           WHERE lm.listing_id = l.id) AS images
  FROM listings l
  JOIN users u ON u.user_id = l.user_id
  LEFT JOIN categories c ON c.code = l.category_code
  LEFT JOIN categories sc ON sc.code = l.subcategory_code`;

function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  return value ? String(value) : new Date(0).toISOString();
}

export function mapImage(row) {
  return { id: String(row.id), url: `/api/media/${row.id}` };
}

export function mapListingRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    title: row.title,
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    category: {
      code: row.category_code,
      label: row.category_label || row.category_code,
    },
    subcategory: row.subcategory_code
      ? { code: row.subcategory_code, label: row.subcategory_label || row.subcategory_code }
      : null,
    phone: row.phone,
    images: Array.isArray(row.images) ? row.images.map(mapImage) : [],
    is_sold: row.is_sold,
    age_rating: row.age_rating || '0+',
    created_at: toIso(row.created_at),
    seller: {
      id: String(row.user_id),
      username: row.seller_username || '',
      first_name: row.seller_first_name || '',
      photo_url: row.seller_photo_url || null,
    },
  };
}

export function mapListingDetail(row) {
  const card = mapListingRow(row);
  if (!card) return null;
  return {
    ...card,
    description: row.description,
    status: row.status,
    moderation_status: row.moderation_status,
    moderation_reason: row.moderation_reason || null,
    scheduled_publish_at: row.scheduled_publish_at ? toIso(row.scheduled_publish_at) : null,
  };
}