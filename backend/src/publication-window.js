export const DEFAULT_PUBLICATION_WINDOW = Object.freeze({
  enabled: true,
  start: '08:00',
  end: '20:00',
  timezone: 'Asia/Krasnoyarsk',
});

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeZone(timeZone) {
  const value = String(timeZone || '').trim();
  if (!value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isValidWindowTime(value) {
  return TIME_PATTERN.test(String(value || '').trim());
}

export function normalizePublicationWindow(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const start = isValidWindowTime(source.start)
    ? String(source.start).trim()
    : DEFAULT_PUBLICATION_WINDOW.start;
  const end = isValidWindowTime(source.end) ? String(source.end).trim() : DEFAULT_PUBLICATION_WINDOW.end;
  const timezone = isValidTimeZone(source.timezone)
    ? String(source.timezone).trim()
    : DEFAULT_PUBLICATION_WINDOW.timezone;
  return {
    enabled: source.enabled === undefined ? DEFAULT_PUBLICATION_WINDOW.enabled : Boolean(source.enabled),
    start,
    end,
    timezone,
  };
}

function parseMinutes(value) {
  const match = TIME_PATTERN.exec(String(value || '').trim());
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

function zonedParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second) || 0,
  };
}

function timeZoneOffsetMinutes(date, timeZone) {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  return Math.round((asUtc - date.getTime()) / 60_000);
}

function zonedDateTimeToUtc({ year, month, day, hour, minute }, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offset = timeZoneOffsetMinutes(new Date(wall), timeZone);
  let utc = wall - offset * 60_000;
  offset = timeZoneOffsetMinutes(new Date(utc), timeZone);
  return new Date(wall - offset * 60_000);
}

export function isWithinPublicationWindow(date, window = DEFAULT_PUBLICATION_WINDOW) {
  const config = normalizePublicationWindow(window);
  if (!config.enabled) return true;
  const parts = zonedParts(date, config.timezone);
  const nowMinutes = parts.hour * 60 + parts.minute;
  const startMinutes = parseMinutes(config.start);
  const endMinutes = parseMinutes(config.end);
  if (startMinutes === endMinutes) return true;
  if (startMinutes < endMinutes) return nowMinutes >= startMinutes && nowMinutes <= endMinutes;
  return nowMinutes >= startMinutes || nowMinutes <= endMinutes;
}

export function nextPublicationWindowOpen(date, window = DEFAULT_PUBLICATION_WINDOW) {
  const config = normalizePublicationWindow(window);
  if (!config.enabled) return new Date(date.getTime());
  const parts = zonedParts(date, config.timezone);
  const nowMinutes = parts.hour * 60 + parts.minute;
  const startMinutes = parseMinutes(config.start);
  const endMinutes = parseMinutes(config.end);
  const startHour = Math.floor(startMinutes / 60);
  const startMinute = startMinutes % 60;
  let targetDayOffset;
  if (startMinutes < endMinutes || startMinutes === endMinutes) {
    targetDayOffset = nowMinutes > startMinutes ? 1 : 0;
  } else {
    targetDayOffset = nowMinutes > endMinutes && nowMinutes < startMinutes ? 0 : 1;
  }
  const dayBase = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + targetDayOffset));
  return zonedDateTimeToUtc(
    {
      year: dayBase.getUTCFullYear(),
      month: dayBase.getUTCMonth() + 1,
      day: dayBase.getUTCDate(),
      hour: startHour,
      minute: startMinute,
    },
    config.timezone
  );
}

export function getScheduledPublicationTime(date, window = DEFAULT_PUBLICATION_WINDOW) {
  const config = normalizePublicationWindow(window);
  if (!config.enabled || isWithinPublicationWindow(date, config)) return new Date(date.getTime());
  return nextPublicationWindowOpen(date, config);
}

export function isPublicationDeferred(date, window = DEFAULT_PUBLICATION_WINDOW) {
  const config = normalizePublicationWindow(window);
  return config.enabled && !isWithinPublicationWindow(date, config);
}

export function formatPublicationDate(date, window = DEFAULT_PUBLICATION_WINDOW) {
  const config = normalizePublicationWindow(window);
  const formatter = new Intl.DateTimeFormat('ru-RU', {
    timeZone: config.timezone,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return formatter.format(date).replace(',', ' в');
}

export function expectedPublicationAt(listing, now = new Date(), window = DEFAULT_PUBLICATION_WINDOW) {
  if (!listing) return null;
  if (listing.status === 'published' || listing.max_message_id) return null;
  if (listing.status !== 'pending' && listing.status !== 'failed') return null;
  if (listing.moderation_status !== 'approved') return null;
  if (listing.scheduled_publish_at) {
    const stored = listing.scheduled_publish_at instanceof Date
      ? listing.scheduled_publish_at
      : new Date(listing.scheduled_publish_at);
    if (!Number.isNaN(stored.getTime()) && stored.getTime() > now.getTime()) return stored;
  }
  const config = normalizePublicationWindow(window);
  if (!config.enabled || isWithinPublicationWindow(now, config)) return null;
  return nextPublicationWindowOpen(now, config);
}
