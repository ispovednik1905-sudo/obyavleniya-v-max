import fs from 'node:fs/promises';
import path from 'node:path';
import { isPathInside } from './upload.js';
import { MAX_IMAGES, uploadImage } from './max.js';

const MIME_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function mimeToExtension(mimeType) {
  return MIME_EXTENSIONS[String(mimeType || '').toLowerCase()] || 'jpg';
}

export async function loadListingMedia(pool, mediaDirectory, listingId) {
  const result = await pool.query(
    `SELECT m.id, m.file_path, m.mime_type, m.original_name
     FROM listing_media lm
     JOIN media_assets m ON m.id = lm.asset_id
     WHERE lm.listing_id = $1
     ORDER BY lm.position
     LIMIT ${MAX_IMAGES}`,
    [listingId]
  );
  return result.rows.map((row) => {
    if (!isPathInside(mediaDirectory, row.file_path)) {
      throw new Error('Stored media path is outside MEDIA_DIRECTORY');
    }
    return row;
  });
}

export async function uploadListingImages(pool, config, listingId) {
  const media = await loadListingMedia(pool, config.mediaDirectory, listingId);
  const imageTokens = [];
  for (const item of media) {
    const buffer = await fs.readFile(item.file_path);
    imageTokens.push(
      await uploadImage(
        buffer,
        path.basename(item.original_name || 'photo.jpg'),
        item.mime_type,
        config.botToken,
        config.uploadUrl
      )
    );
  }
  return imageTokens;
}