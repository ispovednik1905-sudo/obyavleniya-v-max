const DEFAULT_TIMEZONE = 'Asia/Krasnoyarsk';

function parseHour(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 23) return fallback;
  return Math.floor(numeric);
}

export function localClock(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const pick = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { hour: pick('hour'), minute: pick('minute'), second: pick('second') };
}

export function msUntilLocalTime(date, targetHour, targetMinute, timeZone = DEFAULT_TIMEZONE) {
  const { hour, minute, second } = localClock(date, timeZone);
  const nowSeconds = hour * 3600 + minute * 60 + second;
  const targetSeconds = targetHour * 3600 + targetMinute * 60;
  let diff = targetSeconds - nowSeconds;
  if (diff <= 0) diff += 24 * 3600;
  return diff * 1000;
}

export function quietHoursConfig(env = process.env) {
  return {
    enabled: String(env.VIDEO_QUIET_HOURS ?? '1') !== '0',
    startHour: parseHour(env.VIDEO_QUIET_START, 20),
    endHour: parseHour(env.VIDEO_QUIET_END, 8),
    timeZone: String(env.VIDEO_QUIET_TIMEZONE || DEFAULT_TIMEZONE),
  };
}

export function isQuietHours(date = new Date(), env = process.env) {
  const { enabled, startHour, endHour, timeZone } = quietHoursConfig(env);
  if (!enabled) return true;
  const { hour } = localClock(date, timeZone);
  if (startHour === endHour) return true;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

export function msUntilQuietStart(date = new Date(), env = process.env) {
  const { enabled, startHour, timeZone } = quietHoursConfig(env);
  if (!enabled || isQuietHours(date, env)) return 0;
  return msUntilLocalTime(date, startHour, 0, timeZone);
}

export function vkDailyLimitSeconds(date = new Date()) {
  const timeZone = 'Europe/Moscow';
  const { hour, minute, second } = localClock(date, timeZone);
  const nowSeconds = hour * 3600 + minute * 60 + second;
  const untilMidnight = 24 * 3600 - nowSeconds + 120;
  return Math.max(60, untilMidnight);
}
