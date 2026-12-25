const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidMonth(month) {
  const match = MONTH_PATTERN.exec(String(month || ''));
  if (!match) return false;
  const monthNumber = Number(match[2]);
  return monthNumber >= 1 && monthNumber <= 12;
}

export function isValidTimezone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isValidTime(value) {
  return TIME_PATTERN.test(String(value || ''));
}

function getTimeZoneOffset(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const hour = parts.hour === '24' ? 0 : Number(parts.hour);
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second)
  );
  return asUtc - date.getTime();
}

export function zonedTimeToUtc(year, monthNumber, day, hour, minute, timeZone) {
  const naive = Date.UTC(year, monthNumber - 1, day, hour, minute, 0, 0);
  let timestamp = naive - getTimeZoneOffset(new Date(naive), timeZone);
  timestamp = naive - getTimeZoneOffset(new Date(timestamp), timeZone);
  return new Date(timestamp);
}

export function formatDateInTimeZone(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function normalizeScheduleDays(days) {
  const input = Array.isArray(days) ? days : [];
  const unique = new Set();
  for (const raw of input) {
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 1 && value <= 7) unique.add(value);
  }
  return [...unique].sort((a, b) => a - b);
}

export function normalizeScheduleTimes(times) {
  const input = Array.isArray(times) ? times : [];
  return [...new Set(input.map((item) => String(item || '').trim()).filter(isValidTime))].sort();
}

export function parseTime(value) {
  const match = TIME_PATTERN.exec(String(value || ''));
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function isoWeekday(utcDate) {
  const weekday = utcDate.getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

export function computeMonthSlots(channel, month, now = new Date()) {
  if (!isValidMonth(month)) throw new Error('content.invalid_month');
  const timeZone = channel?.timezone || 'Asia/Krasnoyarsk';
  if (!isValidTimezone(timeZone)) throw new Error('content.invalid_timezone');
  const [year, monthNumber] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const scheduleDays = normalizeScheduleDays(channel?.schedule_days ?? channel?.scheduleDays ?? [1, 2, 3, 4, 5, 6, 7]);
  const scheduleTimes = normalizeScheduleTimes(channel?.schedule_times ?? channel?.scheduleTimes ?? ['10:00']);
  const dailyCap = Number.isFinite(Number(channel?.daily_cap ?? channel?.dailyCap))
    ? Number(channel?.daily_cap ?? channel?.dailyCap)
    : 0;
  const monthlyCap = Number.isFinite(Number(channel?.posts_per_month ?? channel?.postsPerMonth))
    ? Number(channel?.posts_per_month ?? channel?.postsPerMonth)
    : 0;
  const maxPerDay = dailyCap > 0 ? Math.min(dailyCap, scheduleTimes.length) : scheduleTimes.length;
  const nowDate = now instanceof Date ? now : new Date(now);
  const slots = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const weekday = isoWeekday(new Date(Date.UTC(year, monthNumber - 1, day)));
    if (!scheduleDays.includes(weekday)) continue;
    for (const time of scheduleTimes.slice(0, maxPerDay)) {
      const { hour, minute } = parseTime(time);
      const publishAt = zonedTimeToUtc(year, monthNumber, day, hour, minute, timeZone);
      if (publishAt.getTime() <= nowDate.getTime()) continue;
      slots.push(publishAt);
    }
  }
  slots.sort((a, b) => a.getTime() - b.getTime());
  const limited = monthlyCap > 0 ? slots.slice(0, monthlyCap) : slots;
  return limited.map((publishAt) => ({ publishAt }));
}
