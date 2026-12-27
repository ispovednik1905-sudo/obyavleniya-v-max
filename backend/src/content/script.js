export const MIN_TEXT_LENGTH = 500;
export const MAX_TEXT_LENGTH = 3500;
export const MAX_TOPIC_LENGTH = 120;
export const MAX_TITLE_LENGTH = 200;
export const VALID_CTYPES = new Set(['post', 'screenshot', 'scheme']);

export function renderTemplate(template, params = {}) {
  return String(template ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, name) => {
    if (params[name] === undefined || params[name] === null) return '';
    return String(params[name]);
  });
}

export function normalizeCtype(value, fallback = 'post') {
  const normalized = String(value || '').trim().toLowerCase();
  return VALID_CTYPES.has(normalized) ? normalized : fallback;
}

const FOREIGN_SCRIPT_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Greek}]/u;
const CYRILLIC_PATTERN = /[А-Яа-яЁё]/;

export function hasForeignScript(value) {
  return FOREIGN_SCRIPT_PATTERN.test(String(value ?? ''));
}

export function scriptCheck(text, stopPhrases = []) {
  const value = String(text ?? '').trim();
  if (value.length < MIN_TEXT_LENGTH) {
    return { ok: false, reason: `too_short:${value.length}` };
  }
  if (value.length > MAX_TEXT_LENGTH) {
    return { ok: false, reason: `too_long:${value.length}` };
  }
  if (hasForeignScript(value)) {
    return { ok: false, reason: 'foreign_script' };
  }
  if (!CYRILLIC_PATTERN.test(value)) {
    return { ok: false, reason: 'not_russian' };
  }
  const lower = value.toLowerCase();
  for (const phrase of Array.isArray(stopPhrases) ? stopPhrases : []) {
    const normalized = String(phrase || '').trim().toLowerCase();
    if (normalized && lower.includes(normalized)) {
      return { ok: false, reason: `stop_phrase:${phrase}` };
    }
  }
  return { ok: true, reason: 'ok' };
}

export function normalizeTopic(raw) {
  const value = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!value) return '';
  return value.slice(0, MAX_TOPIC_LENGTH);
}

export function normalizeGeneratedPost(obj, topic, ctype) {
  if (!obj || typeof obj !== 'object') return null;
  const text = typeof obj.text === 'string' ? obj.text.trim() : '';
  if (!text) return null;
  const title = String(obj.title || topic || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_LENGTH);
  const imagePrompt = String(obj.image_prompt || '').trim().slice(0, 1000);
  return { title, text, imagePrompt, ctype: normalizeCtype(ctype) };
}

export function parseRetryDelays(raw, fallback = [60, 300]) {
  const parsed = String(raw || '')
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 86_400);
  return parsed.length ? parsed : fallback;
}
