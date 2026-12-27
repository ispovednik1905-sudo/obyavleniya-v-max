import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getMaxChat,
  getMaxSelfMembership,
  getPinnedMaxMessage,
  pinMaxMessage,
  publishMaxMessage,
  unpinMaxMessage,
  uploadImage,
  uploadVideo,
} from '../max.js';
import { isPathInside } from '../upload.js';
import { localDateTime } from '../recurring.js';
import { isValidTimezone, parseTime, zonedTimeToUtc } from './scheduling.js';

const DEFAULT_TIMEZONE = 'Asia/Krasnoyarsk';
const AD_SLOT_WINDOW_MINUTES = 10;
const AD_MAX_ATTEMPTS = 3;
const AD_CHANNEL_CACHE_MS = 60_000;
const CHAT_ID_PATTERN = /^-?\d{1,30}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const MAX_AD_IMAGES = 10;
export const MAX_AD_VIDEOS = 2;
export const MAX_AD_MEDIA = 12;
export const MAX_AD_VIDEO_BYTES = 250 * 1024 * 1024;
export const AD_CATEGORIES = new Set([
  'real_estate',
  'education',
  'finance',
  'medicine',
  'bad',
  'goods',
  'services',
  'it',
  'partner',
]);
export const AD_VIDEO_EXTENSIONS = new Map([
  ['mp4', 'video/mp4'],
  ['mov', 'video/quicktime'],
  ['mkv', 'video/x-matroska'],
  ['webm', 'video/webm'],
]);

export function normalizeAdMedia(value) {
  let source = value;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      source = [];
    }
  }
  if (!Array.isArray(source)) return [];
  return source
    .filter((item) => item && typeof item === 'object' && typeof item.path === 'string' && item.path.trim())
    .slice(0, MAX_AD_MEDIA)
    .map((item) => {
      const kind = item.kind === 'video' ? 'video' : 'image';
      return {
        kind,
        path: item.path,
        mime:
          typeof item.mime === 'string' && item.mime
            ? item.mime
            : kind === 'video'
              ? 'video/mp4'
              : 'image/jpeg',
        width: Number(item.width) || null,
        height: Number(item.height) || null,
        size: Number(item.size) || null,
        originalName: typeof item.originalName === 'string' ? item.originalName.slice(0, 255) : '',
      };
    });
}

export function mediaCounts(value) {
  const media = normalizeAdMedia(value);
  return {
    total: media.length,
    images: media.filter((item) => item.kind === 'image').length,
    videos: media.filter((item) => item.kind === 'video').length,
  };
}

export function publicAdMedia(value) {
  return normalizeAdMedia(value).map((item, index) => ({
    index,
    kind: item.kind,
    mime: item.mime,
    width: item.width,
    height: item.height,
    size: item.size,
    originalName: item.originalName,
  }));
}

export function normalizeAdChatIds(value) {
  const input = Array.isArray(value) ? value : [];
  const out = [];
  for (const item of input) {
    const id = String(item ?? '').trim();
    if (!CHAT_ID_PATTERN.test(id)) continue;
    if (out.includes(id)) continue;
    out.push(id);
    if (out.length >= 50) break;
  }
  return out;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

export function normalizeRecurrence(input) {
  const source = input && typeof input === 'object' ? input : {};
  const frequency = ['daily', 'weekly', 'monthly', 'interval', 'dates'].includes(String(source.frequency))
    ? String(source.frequency)
    : 'weekly';
  const time = TIME_PATTERN.test(String(source.time || '').trim()) ? String(source.time).trim() : '';
  const rawDays = Array.isArray(source.days) ? source.days : [];
  const days = [...new Set(rawDays.map(Number).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7))].sort(
    (a, b) => a - b
  );
  const rawDayOfMonth = Number(source.dayOfMonth);
  const dayOfMonth =
    Number.isInteger(rawDayOfMonth) && rawDayOfMonth >= 1 && rawDayOfMonth <= 31 ? rawDayOfMonth : null;
  const rawIntervalDays = Number(source.intervalDays);
  const intervalDays =
    Number.isInteger(rawIntervalDays) && rawIntervalDays >= 1 && rawIntervalDays <= 365 ? rawIntervalDays : null;
  const startDate = DATE_PATTERN.test(String(source.startDate || '').trim()) ? String(source.startDate).trim() : '';
  const rawDates = Array.isArray(source.dates) ? source.dates : [];
  const dates = [...new Set(rawDates.map((item) => String(item || '').trim()).filter((item) => LOCAL_DATETIME_PATTERN.test(item)))]
    .sort()
    .slice(0, 60);
  return { frequency, time, days, dayOfMonth, intervalDays, startDate, dates };
}

export function isValidRecurrence(input) {
  const recurrence = normalizeRecurrence(input);
  if (recurrence.frequency === 'dates') return recurrence.dates.length > 0;
  if (!recurrence.time) return false;
  if (recurrence.frequency === 'weekly' && !recurrence.days.length) return false;
  if (recurrence.frequency === 'monthly' && !recurrence.dayOfMonth) return false;
  if (recurrence.frequency === 'interval' && (!recurrence.intervalDays || !recurrence.startDate)) return false;
  return true;
}

export function recurrenceDue(recurrenceInput, timeZone, now = new Date()) {
  const recurrence = normalizeRecurrence(recurrenceInput);
  if (!isValidRecurrence(recurrence)) return null;
  const tz = isValidTimezone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  if (recurrence.frequency === 'dates') {
    for (const item of recurrence.dates) {
      const scheduledFor = parsePublishAtLocal(item, tz);
      if (!scheduledFor) continue;
      const delta = now.getTime() - scheduledFor.getTime();
      if (delta >= 0 && delta <= AD_SLOT_WINDOW_MINUTES * 60_000) {
        return { slotKey: item, scheduledFor };
      }
    }
    return null;
  }
  const local = localDateTime(now, tz);
  const parsed = parseTime(recurrence.time);
  if (!parsed) return null;
  const nowMinutes = local.hour * 60 + local.minute;
  const slotMinutes = parsed.hour * 60 + parsed.minute;
  const delta = nowMinutes - slotMinutes;
  if (delta < 0 || delta > AD_SLOT_WINDOW_MINUTES) return null;
  const [year, month, day] = local.dateKey.split('-').map(Number);
  if (recurrence.frequency === 'weekly' && !recurrence.days.includes(local.isoWeekday)) return null;
  if (recurrence.frequency === 'monthly' && day !== recurrence.dayOfMonth) return null;
  if (recurrence.frequency === 'interval') {
    const start = recurrence.startDate.split('-').map(Number);
    const startUtc = Date.UTC(start[0], start[1] - 1, start[2]);
    const nowUtc = Date.UTC(year, month - 1, day);
    const diffDays = Math.round((nowUtc - startUtc) / 86_400_000);
    if (diffDays < 0 || diffDays % recurrence.intervalDays !== 0) return null;
  }
  return {
    slotKey: `${local.dateKey} ${recurrence.time}`,
    scheduledFor: zonedTimeToUtc(year, month, day, parsed.hour, parsed.minute, tz),
  };
}

export function parsePublishAtLocal(value, timeZone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return zonedTimeToUtc(year, month, day, hour, minute, timeZone);
}

export function formatLocalDateTimeInput(value, timeZone) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const tz = isValidTimezone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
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
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`;
}

const CREDIT_RE = /(кредит|займ|займа|ипотек|рассрочк|ставк|процентн|полная стоимость кредита|ПСК)/i;
const INVEST_RE = /(инвест|доходност|облигац|ценные бумаги|акци[ийя]|форекс|доверительное управление)/i;
const DDU_RE = /(долев\w*\s+строительств|ДДУ|новостройк|квартир\w*\s+.*(строй|сдач))/i;
const PROMO_RE = /(акци[яию]|скидк|промокод|конкурс|розыгрыш|приз)/i;
const PROHIBITED_RE =
  /(алкогол|спиртн|пивн|водк|табак|никотин|вейп|кальян|казино|букмекер|ставки на спорт|криптовалют|биткоин|цифров\w*\s+валют|наркотик|психотроп|оружи|взрывчат|написан\w*\s+диплом|дипломн\w*\s+работ|диссертац)/i;
const FORBIDDEN_CLAIM_RE =
  /(100\s*%|гарантир\w*\s+(доход|результат|эффект|трудоустройств|излеч)|гаранти\w*\s+(трудоустройств|доход|результат)|лечит|излечива|вылечива|без противопоказаний|полностью безопас|лучш\w*\s+на рынке)/i;
const FOREIGN_PRICE_RE = /(\d[\d\s]*\s*(\$|€|usd|eur|доллар|евро))/i;
const RUB_PRICE_RE = /(₽|руб|рубл)/i;

export function isPartnerMaterial(row) {
  return row?.partner_material === true || row?.partnerMaterial === true;
}

export function buildLegalBlock(advertiser, erid) {
  if (!advertiser || !String(advertiser.name || '').trim()) return '';
  const parts = [String(advertiser.name).trim()];
  if (String(advertiser.inn || '').trim()) parts.push(`ИНН ${String(advertiser.inn).trim()}`);
  if (String(advertiser.ogrn || '').trim()) {
    parts.push(`${advertiser.type === 'legal' ? 'ОГРН' : 'ОГРНИП'} ${String(advertiser.ogrn).trim()}`);
  }
  if (String(erid || '').trim()) parts.push(`erid: ${String(erid).trim()}`);
  return `Реклама. ${parts.join(', ')}`;
}

export function mandatoryDisclaimers(row) {
  const text = [
    row?.text,
    row?.offer_conditions ?? row?.offerConditions,
    row?.license_info ?? row?.licenseInfo,
    row?.registration_info ?? row?.registrationInfo,
  ]
    .map((part) => String(part ?? ''))
    .join('\n');
  const list = [];
  const category = String(row?.category || 'goods');
  if (category === 'medicine') list.push('Имеются противопоказания. Необходима консультация специалиста.');
  if (category === 'bad') list.push('Не является лекарственным средством.');
  if (category === 'finance' && CREDIT_RE.test(text)) {
    list.push('Изучите все условия кредита (займа). Оценивайте свои финансовые возможности и риски.');
  } else if (category === 'finance') {
    if (INVEST_RE.test(text)) list.push('Инвестиции связаны с риском потери денежных средств.');
    list.push('Оценивайте свои финансовые возможности и риски.');
  }
  if (isPartnerMaterial(row)) list.push('Материал содержит партнёрские ссылки.');
  return list;
}

export function buildAdText(row) {
  const parts = [
    row?.text,
    row?.links_text ?? row?.linksText,
    row?.disclaimers,
    ...mandatoryDisclaimers(row),
    row?.license_info ?? row?.licenseInfo,
    row?.registration_info ?? row?.registrationInfo,
    row?.offer_conditions ?? row?.offerConditions,
    row?.legal_text ?? row?.legalText,
  ]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean);
  const unique = [];
  for (const part of parts) {
    if (!unique.includes(part)) unique.push(part);
  }
  return unique.join('\n\n');
}

export function validateAdCompliance(row, advertiser = null) {
  const errors = [];
  const warnings = [];
  const text = String(row?.text ?? '');
  const category = String(row?.category ?? '');
  const erid = String(row?.erid ?? '').trim();
  const licenseInfo = String(row?.license_info ?? row?.licenseInfo ?? '').trim();
  const registrationInfo = String(row?.registration_info ?? row?.registrationInfo ?? '').trim();
  const offerConditions = String(row?.offer_conditions ?? row?.offerConditions ?? '').trim();
  if (!text.trim()) errors.push('missing_text');
  if (!AD_CATEGORIES.has(category)) errors.push('missing_category');
  if (!advertiser || !String(advertiser.name || '').trim()) errors.push('missing_advertiser');
  else if (!String(advertiser.inn || '').trim()) errors.push('missing_advertiser_inn');
  if (!erid) warnings.push('missing_erid');
  if (PROHIBITED_RE.test(text)) errors.push('prohibited_goods');
  if (FOREIGN_PRICE_RE.test(text) && !RUB_PRICE_RE.test(text)) errors.push('currency_not_rub');
  const forbidden = FORBIDDEN_CLAIM_RE.test(text);
  if (forbidden && ['medicine', 'bad', 'finance', 'education'].includes(category)) {
    errors.push('forbidden_claim');
  } else if (forbidden) {
    warnings.push('forbidden_claim');
  }
  if ((category === 'medicine' || category === 'education') && !licenseInfo) {
    errors.push('missing_license');
  }
  if (category === 'bad' && !registrationInfo) errors.push('missing_registration');
  if (category === 'finance' && CREDIT_RE.test(text) && !offerConditions) {
    errors.push('missing_offer_conditions');
  }
  if (category === 'real_estate' && DDU_RE.test(text) && !offerConditions) {
    errors.push('missing_offer_conditions');
  }
  if (category === 'partner' && !isPartnerMaterial(row)) errors.push('missing_partner_flag');
  if (PROMO_RE.test(text) && !offerConditions) errors.push('missing_offer_conditions');
  return { ok: errors.length === 0, errors, warnings };
}

export async function listAdChannels(ctx, { refresh = false } = {}) {
  const { pool, config } = ctx;
  if (
    !refresh &&
    ctx._adChannelsCache &&
    Date.now() - ctx._adChannelsCache.at < AD_CHANNEL_CACHE_MS
  ) {
    return ctx._adChannelsCache.value;
  }
  const channels = new Map();
  const contentRows = (
    await pool.query('SELECT id, title, max_chat_id, enabled FROM content_channels ORDER BY id ASC')
  ).rows;
  for (const row of contentRows) {
    const chatId = String(row.max_chat_id || '').trim();
    if (!CHAT_ID_PATTERN.test(chatId)) continue;
    channels.set(chatId, {
      chatId,
      title: row.title || chatId,
      source: 'content',
      isAdmin: true,
      enabled: row.enabled !== false,
    });
  }
  let knownRows;
  try {
    knownRows = (
      await pool.query(
        `SELECT chat_id, chat_type, title FROM max_chats
         WHERE chat_type IN ('channel', 'chat') OR chat_id LIKE '-%'
         ORDER BY last_seen_at DESC LIMIT 200`
      )
    ).rows;
  } catch {
    knownRows = [];
  }
  for (const row of knownRows) {
    const chatId = String(row.chat_id || '').trim();
    if (!CHAT_ID_PATTERN.test(chatId) || channels.has(chatId)) continue;
    let membership;
    try {
      membership = await getMaxSelfMembership(chatId, config.botToken, config.messagesUrl);
    } catch {
      membership = null;
    }
    if (membership && membership.isAdmin === false) continue;
    let title = row.title || '';
    if (!title) {
      try {
        const chat = await getMaxChat(chatId, config.botToken, config.messagesUrl);
        title = chat?.title || '';
      } catch {
        title = '';
      }
    }
    channels.set(chatId, {
      chatId,
      title: title || chatId,
      source: 'max_chat',
      isAdmin: membership ? membership.isAdmin === true : null,
      enabled: true,
    });
  }
  const list = [...channels.values()].sort((a, b) => {
    if (a.source !== b.source) return a.source === 'content' ? -1 : 1;
    return a.title.localeCompare(b.title, 'ru');
  });
  ctx._adChannelsCache = { at: Date.now(), value: list };
  return list;
}

export async function publishAdPublication(ctx, publication) {
  const { pool, config } = ctx;
  const scheduleResult = await pool.query('SELECT * FROM ad_schedules WHERE id = $1', [
    publication.schedule_id,
  ]);
  const schedule = scheduleResult.rows[0];
  if (!schedule) throw new Error('ads.schedule_not_found');
  let advertiser = null;
  if (schedule.advertiser_id) {
    const advertiserResult = await pool.query('SELECT * FROM advertisers WHERE id = $1', [
      schedule.advertiser_id,
    ]);
    advertiser = advertiserResult.rows[0] || null;
  }
  const compliance = validateAdCompliance(schedule, advertiser);
  if (!compliance.ok) {
    throw new Error(`ads.compliance_failed:${compliance.errors.join(',')}`);
  }
  const legalText = String(schedule.legal_text || '').trim() || buildLegalBlock(advertiser, schedule.erid);
  const attachments = [];
  for (const media of normalizeAdMedia(schedule.media)) {
    if (!isPathInside(config.mediaDirectory, media.path)) {
      throw new Error('ads.media_outside_storage');
    }
    const buffer = await fs.readFile(media.path);
    const token =
      media.kind === 'video'
        ? await uploadVideo(
            buffer,
            media.originalName || path.basename(media.path),
            media.mime || 'video/mp4',
            config.botToken,
            config.uploadUrl,
            { timeoutMs: 300_000 }
          )
        : await uploadImage(
            buffer,
            path.basename(media.path),
            media.mime || 'image/jpeg',
            config.botToken,
            config.uploadUrl
          );
    attachments.push({ type: media.kind === 'video' ? 'video' : 'image', payload: { token } });
  }
  const text = buildAdText({ ...schedule, legal_text: legalText });
  if (!text) throw new Error('ads.empty_text');
  const published = await publishMaxMessage(
    {
      chatId: publication.max_chat_id,
      text,
      attachments,
      format: 'html',
    },
    config.botToken,
    config.messagesUrl
  );
  const mid = published.mid;
  if (!mid) throw new Error('ads.max_message_id_missing');
  let pinnedUntil = null;
  let pinError = null;
  const pinMinutes = Number(schedule.pin_duration_minutes) || 0;
  const pinUntilDate = schedule.pin_until ? new Date(schedule.pin_until) : null;
  const hasPinUntil = pinUntilDate && !Number.isNaN(pinUntilDate.getTime()) && pinUntilDate.getTime() > Date.now();
  if (pinMinutes > 0 || hasPinUntil) {
    try {
      await pinMaxMessage(
        { chatId: publication.max_chat_id, messageId: mid, notify: false },
        config.botToken,
        config.messagesUrl
      );
      pinnedUntil = hasPinUntil ? pinUntilDate : new Date(Date.now() + pinMinutes * 60_000);
    } catch (error) {
      pinError = `pin_failed: ${String(error?.message || error).slice(0, 300)}`;
    }
  }
  await pool.query(
    `UPDATE ad_publications
     SET status = 'published', max_message_id = $2, sent_at = NOW(), pinned_until = $3,
         unpinned_at = NULL, error = $4, attempts = attempts + 1, updated_at = NOW()
     WHERE id = $1`,
    [publication.id, mid, pinnedUntil, pinError]
  );
  await pool
    .query(
      `UPDATE ad_schedules
       SET last_published_at = NOW(), last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [publication.schedule_id]
    )
    .catch(() => {});
  return { ok: true, mid, pinnedUntil, pinError };
}

async function markAdPublicationFailed(ctx, publication, error, { immediate = false } = {}) {
  const attempt = Number(publication.attempts || 0) + 1;
  const message = String(error?.message || error).slice(0, 500);
  const failed = immediate || attempt >= AD_MAX_ATTEMPTS;
  await ctx.pool
    .query(
      `UPDATE ad_publications
       SET status = $2, attempts = $3, error = $4, updated_at = NOW()
       WHERE id = $1`,
      [publication.id, failed ? 'failed' : 'scheduled', attempt, message]
    )
    .catch(() => {});
  await ctx.pool
    .query('UPDATE ad_schedules SET last_error = $2, updated_at = NOW() WHERE id = $1', [
      publication.schedule_id,
      message,
    ])
    .catch(() => {});
  return { ok: false, error: message };
}

export async function publishAdScheduleNow(ctx, scheduleId, now = new Date()) {
  const { pool } = ctx;
  const scheduleResult = await pool.query('SELECT * FROM ad_schedules WHERE id = $1', [scheduleId]);
  const schedule = scheduleResult.rows[0];
  if (!schedule) return null;
  const chatIds = normalizeAdChatIds(schedule.max_chat_ids);
  if (!chatIds.length) throw new Error('ads.no_channels');
  const results = [];
  for (const chatId of chatIds) {
    let publication = null;
    try {
      const inserted = await pool.query(
        `INSERT INTO ad_publications (schedule_id, template_id, max_chat_id, scheduled_for, status, attempts)
         VALUES ($1, $2, $3, $4, 'sending', 0)
         ON CONFLICT (schedule_id, max_chat_id, scheduled_for) DO NOTHING
         RETURNING *`,
        [schedule.id, schedule.template_id, chatId, now]
      );
      publication = inserted.rows[0] || null;
      if (!publication) {
        const existing = await pool.query(
          `SELECT * FROM ad_publications
           WHERE schedule_id = $1 AND max_chat_id = $2 AND scheduled_for = $3`,
          [schedule.id, chatId, now]
        );
        publication = existing.rows[0] || null;
        if (!publication || publication.status !== 'sending') {
          results.push({ chatId, ok: false, error: 'ads.duplicate_publication' });
          continue;
        }
      }
      const result = await publishAdPublication(ctx, publication);
      results.push({ chatId, ...result });
    } catch (error) {
      if (publication) {
        await markAdPublicationFailed(ctx, publication, error);
      }
      results.push({ chatId, ok: false, error: String(error?.message || error).slice(0, 500) });
    }
  }
  if (schedule.schedule_type === 'once') {
    await pool
      .query(
        `UPDATE ad_schedules
         SET status = 'done', last_slot_key = COALESCE(last_slot_key, $2), updated_at = NOW()
         WHERE id = $1`,
        [schedule.id, `manual:${now.toISOString()}`]
      )
      .catch(() => {});
  }
  return { results };
}

export async function adTick(ctx, now = new Date()) {
  const { pool, config } = ctx;
  const summary = { schedules: 0, materialized: 0, published: 0, failed: 0, unpinned: 0 };
  await pool
    .query(
      `UPDATE ad_publications
       SET status = 'failed', error = COALESCE(error, 'ads.stale_sending'), updated_at = NOW()
       WHERE status = 'sending' AND updated_at < $1::timestamptz - INTERVAL '10 minutes'`,
      [now]
    )
    .catch(() => {});

  const schedules = (
    await pool.query("SELECT * FROM ad_schedules WHERE enabled = TRUE AND status = 'active' ORDER BY id ASC")
  ).rows;
  for (const schedule of schedules) {
    summary.schedules += 1;
    const chatIds = normalizeAdChatIds(schedule.max_chat_ids);
    if (!chatIds.length) continue;
    let slot;
    if (schedule.schedule_type === 'once') {
      if (!schedule.publish_at) continue;
      const at = new Date(schedule.publish_at);
      if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime()) continue;
      slot = { slotKey: at.toISOString(), scheduledFor: at, markDone: true };
    } else {
      const due = recurrenceDue(schedule.recurrence, schedule.timezone || DEFAULT_TIMEZONE, now);
      if (!due) continue;
      slot = { ...due, markDone: false };
    }
    try {
      const claimed = await pool.query(
        `UPDATE ad_schedules
         SET last_slot_key = $2,
             status = CASE WHEN $3::boolean THEN 'done' ELSE status END,
             updated_at = NOW()
         WHERE id = $1 AND status = 'active' AND enabled = TRUE
           AND (last_slot_key IS DISTINCT FROM $2)
         RETURNING id`,
        [schedule.id, slot.slotKey, Boolean(slot.markDone)]
      );
      if (!claimed.rows.length) continue;
      for (const chatId of chatIds) {
        const inserted = await pool.query(
          `INSERT INTO ad_publications (schedule_id, template_id, max_chat_id, scheduled_for)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (schedule_id, max_chat_id, scheduled_for) DO NOTHING
           RETURNING id`,
          [schedule.id, schedule.template_id, chatId, slot.scheduledFor]
        );
        if (inserted.rows.length) summary.materialized += 1;
      }
    } catch (error) {
      const message = String(error?.message || error).slice(0, 500);
      await pool
        .query('UPDATE ad_schedules SET last_error = $2, updated_at = NOW() WHERE id = $1', [
          schedule.id,
          message,
        ])
        .catch(() => {});
    }
  }

  const duePublications = (
    await pool.query(
      `SELECT * FROM ad_publications
       WHERE status = 'scheduled' AND scheduled_for <= $1::timestamptz AND attempts < $2
         AND (attempts = 0 OR updated_at <= NOW() - INTERVAL '30 seconds')
       ORDER BY scheduled_for ASC LIMIT 20`,
      [now, AD_MAX_ATTEMPTS]
    )
  ).rows;
  for (const publication of duePublications) {
    const claimed = await pool.query(
      `UPDATE ad_publications SET status = 'sending', updated_at = NOW()
       WHERE id = $1 AND status = 'scheduled'
       RETURNING *`,
      [publication.id]
    );
    if (!claimed.rows.length) continue;
    try {
      await publishAdPublication(ctx, claimed.rows[0]);
      summary.published += 1;
    } catch (error) {
      await markAdPublicationFailed(ctx, claimed.rows[0], error);
      summary.failed += 1;
    }
  }

  const toUnpin = (
    await pool.query(
      `SELECT * FROM ad_publications
       WHERE status = 'published' AND pinned_until IS NOT NULL AND unpinned_at IS NULL
         AND pinned_until <= $1::timestamptz
       ORDER BY pinned_until ASC LIMIT 20`,
      [now]
    )
  ).rows;
  for (const publication of toUnpin) {
    try {
      const pinnedMid = await getPinnedMaxMessage(
        publication.max_chat_id,
        config.botToken,
        config.messagesUrl
      );
      if (!pinnedMid || String(pinnedMid) === String(publication.max_message_id)) {
        await unpinMaxMessage(publication.max_chat_id, config.botToken, config.messagesUrl);
      }
      await pool.query(
        'UPDATE ad_publications SET unpinned_at = NOW(), error = NULL, updated_at = NOW() WHERE id = $1',
        [publication.id]
      );
      summary.unpinned += 1;
    } catch (error) {
      await pool
        .query('UPDATE ad_publications SET error = $2, updated_at = NOW() WHERE id = $1', [
          publication.id,
          `unpin_failed: ${String(error?.message || error).slice(0, 300)}`,
        ])
        .catch(() => {});
    }
  }
  return summary;
}
