import fs from 'node:fs/promises';
import path from 'node:path';
import { uploadImage, publishMaxMessage } from './max.js';
import { isPathInside } from './upload.js';
import { buildRecurringText, refreshRecurringLink } from './link-preview.js';

const DEFAULT_TIMEZONE = 'Asia/Krasnoyarsk';
const SLOT_WINDOW_MINUTES = 10;

export function normalizeSlots(slots) {
  const input = Array.isArray(slots) ? slots : [];
  const seen = new Set();
  const out = [];
  for (const item of input) {
    const day = Number(item?.day);
    const time = String(item?.time || '').trim();
    if (!Number.isInteger(day) || day < 1 || day > 7) continue;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) continue;
    const key = `${day}:${time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ day, time });
  }
  return out.sort((a, b) => (a.day - b.day) || a.time.localeCompare(b.time));
}

export function localDateTime(date, timeZone = DEFAULT_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const hour = Number(parts.hour) % 24;
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  const weekday = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day))).getUTCDay();
  return {
    dateKey,
    hour,
    minute: Number(parts.minute),
    isoWeekday: weekday === 0 ? 7 : weekday,
  };
}

function slotMinutes(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

async function sendRecurringPost(ctx, post) {
  const { config } = ctx;
  let current = post;
  if (current.source_url) {
    current = await refreshRecurringLink(ctx, current);
  }
  const attachments = [];
  if (current.media_path) {
    if (!isPathInside(config.mediaDirectory, current.media_path)) {
      throw new Error('recurring.media_outside_storage');
    }
    const buffer = await fs.readFile(current.media_path);
    const token = await uploadImage(
      buffer,
      path.basename(current.media_path),
      current.media_mime || 'image/jpeg',
      config.botToken,
      config.uploadUrl
    );
    attachments.push({ type: 'image', payload: { token } });
  }
  const text = buildRecurringText(current);
  if (!text) throw new Error('recurring.empty_text');
  const published = await publishMaxMessage(
    {
      chatId: current.max_chat_id,
      text,
      attachments,
      format: 'html',
    },
    config.botToken,
    config.messagesUrl
  );
  if (!published.mid) throw new Error('recurring.max_message_id_missing');
  return published.mid;
}

export async function publishRecurringNow(ctx, id) {
  const { pool } = ctx;
  const result = await pool.query('SELECT * FROM recurring_posts WHERE id = $1', [id]);
  const post = result.rows[0];
  if (!post) return null;
  try {
    const mid = await sendRecurringPost(ctx, post);
    await pool.query(
      `UPDATE recurring_posts
       SET last_message_id = $2, last_posted_at = NOW(), last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [post.id, mid]
    );
    return { mid };
  } catch (error) {
    await pool
      .query('UPDATE recurring_posts SET last_error = $2, updated_at = NOW() WHERE id = $1', [
        post.id,
        String(error?.message || error).slice(0, 500),
      ])
      .catch(() => {});
    throw error;
  }
}

export async function recurringTick(ctx, now = new Date()) {
  const { pool } = ctx;
  const rows = (await pool.query('SELECT * FROM recurring_posts WHERE enabled = TRUE ORDER BY id')).rows;
  const result = { checked: rows.length, posted: 0, skipped: 0, failed: 0 };
  for (const post of rows) {
    const local = localDateTime(now, post.timezone || DEFAULT_TIMEZONE);
    const slots = normalizeSlots(post.slots);
    const nowMinutes = local.hour * 60 + local.minute;
    let due = null;
    for (const slot of slots) {
      if (slot.day !== local.isoWeekday) continue;
      const minutes = slotMinutes(slot.time);
      if (minutes === null) continue;
      const delta = nowMinutes - minutes;
      if (delta < 0 || delta > SLOT_WINDOW_MINUTES) continue;
      const slotKey = `${local.dateKey} ${slot.time}`;
      if (post.last_slot_key === slotKey) continue;
      due = { slotKey };
      break;
    }
    if (!due) {
      result.skipped += 1;
      continue;
    }
    const claimed = await pool.query(
      `UPDATE recurring_posts
       SET last_slot_key = $2, updated_at = NOW()
       WHERE id = $1 AND (last_slot_key IS DISTINCT FROM $2)
       RETURNING id`,
      [post.id, due.slotKey]
    );
    if (!claimed.rows.length) {
      result.skipped += 1;
      continue;
    }
    try {
      const mid = await sendRecurringPost(ctx, post);
      await pool.query(
        `UPDATE recurring_posts
         SET last_message_id = $2, last_posted_at = NOW(), last_error = NULL, updated_at = NOW()
         WHERE id = $1`,
        [post.id, mid]
      );
      result.posted += 1;
    } catch (error) {
      const message = String(error?.message || error).slice(0, 500);
      await pool
        .query('UPDATE recurring_posts SET last_error = $2, updated_at = NOW() WHERE id = $1', [
          post.id,
          message,
        ])
        .catch(() => {});
      result.failed += 1;
    }
  }
  return result;
}
