export const MIN_TEXT_LENGTH = 500;
export const MAX_TEXT_LENGTH = 3500;
export const MAX_TOPIC_LENGTH = 120;
export const MAX_TITLE_LENGTH = 200;
export const VALID_CTYPES = new Set(['post', 'screenshot', 'scheme', 'video']);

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

const ALLOWED_HTML_TAGS = new Set([
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'code',
  'pre',
  'blockquote',
  'mark',
]);
const ALLOWED_TAG_RE = /^<(\/?)\s*([a-zA-Z]+)(?:\s[^>]*)?\s*>$/;
const EMOJI_LEAD_RE = /^([\p{Extended_Pictographic}](?:[\uFE0F\u200D\p{Extended_Pictographic}]*))\s*/u;
const POLL_OPTION_LINE_RE = /^([\p{Extended_Pictographic}](?:[\uFE0F\u200D\p{Extended_Pictographic}]*))\s*[—–-]\s+(.+)$/u;
const ORDINAL_LEAD_RE =
  /^(Первый|Вторая|Второй|Третье|Третий|Четвертый|Четвёртый|Пятый|Шестой|Седьмой|Восьмой|Девятый|Десятый|Важно|Главное|Итог|Вывод|Моё мнение|Мое мнение|Мнение|Совет|Правило)(?![А-Яа-яЁё])/i;
const EMOJI_RULES = [
  [/чек-?лист|checklist|чеклист/i, '✅'],
  [/стоимост|цен[аыуе]|счёт|счет|бюджет|токен|руб|₽|\$|деньг|экономи|маржа|оплат/i, '💰'],
  [/мерить|замер|измер|метрик|срез|выборк|дашборд|аналитик|цифр|статистик/i, '📊'],
  [/каскад|роутинг|маршрут|ветк|инструмент|сервис|api|интеграц|пайплайн/i, '🧩'],
  [/онлайн|офлайн|синхрон|асинхрон|скорост|быстр|ускор|latency|p95|задержк/i, '⚡'],
  [/кэш|кеш|cache|памят|контекст|хранилищ|индекс|rag|поиск|данн|баз[аы]/i, '🗂️'],
  [/план б|fallback|отказ|риск|опасн|ошибк|баг|уязвим|проблем|слом|паден|инцидент|деград|таймаут/i, '⚠️'],
  [/ревью|чтение|код|вайбкод|разработ|фреймворк|багфикс|программ/i, '🛠️'],
  [/постановк|требован|задач|собеседован|найм|кандидат|команд|люд|инженер|рекрут/i, '👥'],
  [/приём|прием|способ|шаг|сдвиг|вывод|итог|идея|мысл/i, '💡'],
  [/модел|llm|нейросет|искусственн|(?<![А-Яа-яЁё])ии(?![А-Яа-яЁё])|\bai\b/i, '🤖'],
  [/безопасн|приватн|защит|доступ|регулятор|прав/i, '🔒'],
];

export function escapeHtmlText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function stripContentHtml(text) {
  return String(text ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '');
}

export function hasContentHtml(text) {
  return /<\/?(?:b|strong|i|em|u|s|code|pre|blockquote|mark)\b/i.test(String(text ?? ''));
}

export function sanitizeContentHtml(input) {
  const text = String(input ?? '').replace(/\r\n/g, '\n');
  const stack = [];
  let out = '';
  let lastIndex = 0;
  const tagRe = /<[^>]*>/g;
  let match;
  while ((match = tagRe.exec(text))) {
    out += escapeHtmlText(text.slice(lastIndex, match.index));
    const raw = match[0];
    if (/^<br\s*\/?>$/i.test(raw)) {
      out += '\n';
    } else {
      const parsed = ALLOWED_TAG_RE.exec(raw.trim());
      const name = parsed ? parsed[2].toLowerCase() : '';
      if (!parsed || !ALLOWED_HTML_TAGS.has(name)) {
        out += escapeHtmlText(raw);
      } else if (parsed[1] !== '/') {
        stack.push(name);
        out += `<${name}>`;
      } else {
        const index = stack.lastIndexOf(name);
        if (index >= 0) {
          while (stack.length - 1 > index) out += `</${stack.pop()}>`;
          stack.pop();
          out += `</${name}>`;
        }
      }
    }
    lastIndex = tagRe.lastIndex;
  }
  out += escapeHtmlText(text.slice(lastIndex));
  while (stack.length) out += `</${stack.pop()}>`;
  return out.trim();
}

function pickSemanticEmoji(text, fallback = '') {
  for (const candidate of [text, fallback]) {
    const value = String(candidate ?? '').toLowerCase();
    if (!value) continue;
    for (const [pattern, emoji] of EMOJI_RULES) {
      if (pattern.test(value)) return emoji;
    }
  }
  return '💡';
}

function splitContentLead(text, maxLead = 120) {
  const sentence = new RegExp(`^([\\s\\S]{2,${maxLead}}?[.!?])\\s+([\\s\\S]+)$`, 'u').exec(text);
  if (sentence) return [sentence[1].trim(), sentence[2].trim()];
  const colon = /^([^:\n]{2,60}:)\s+([\s\S]+)$/u.exec(text);
  if (colon) return [colon[1].trim(), colon[2].trim()];
  const dash = /^([\s\S]{2,90}?[—–])\s+([\s\S]+)$/u.exec(text);
  if (dash) return [dash[1].trim(), dash[2].trim()];
  return [text.trim(), ''];
}

function isHeadingBlock(block, index, total) {
  if (index === 0 || index === total - 1) return false;
  const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) return false;
  const value = lines[0];
  if (value.length > 100) return false;
  if (/^\d+[.)]\s/.test(value) || /^[-•—–*]\s/.test(value)) return false;
  if (/[?!]$/.test(value)) return false;
  if (/\b(?:https?:\/\/|www\.)/i.test(value)) return false;
  if ((value.match(/[.!?](?:\s|$)/g) || []).length > 1) return false;
  if (value.endsWith(':') && value.length > 60) return false;
  return true;
}

function formatContentLine(line, { isLast = false, isFinalQuestion = false, title = '' } = {}) {
  const pollOption = POLL_OPTION_LINE_RE.exec(line);
  if (pollOption) {
    return `${pollOption[1]} — <b>${escapeHtmlText(pollOption[2].trim())}</b>`;
  }
  if (isFinalQuestion) {
    const question = /^(.*\?)(\s+.*)?$/u.exec(line);
    if (question) {
      return `💬 <b>${escapeHtmlText(question[1].trim())}</b>${question[2] ? escapeHtmlText(question[2]) : ''}`;
    }
  }
  const numbered = /^(\d+[.)])\s+(.+)$/u.exec(line);
  if (numbered) {
    const [lead, rest] = splitContentLead(numbered[2], 120);
    if (!rest) return `${numbered[1]} <b>${escapeHtmlText(lead)}</b>`;
    return `${numbered[1]} <b>${escapeHtmlText(lead)}</b> ${escapeHtmlText(rest)}`;
  }
  const bullet = /^([-•—–*])\s+(.+)$/u.exec(line);
  if (bullet) {
    const [lead, rest] = splitContentLead(bullet[2], 120);
    if (!rest) return `• <b>${escapeHtmlText(lead)}</b>`;
    return `• <b>${escapeHtmlText(lead)}</b> ${escapeHtmlText(rest)}`;
  }
  if ((isLast || isFinalQuestion) && /\?\s*$/u.test(line) && line.length <= 350) {
    return `💬 <b>${escapeHtmlText(line)}</b>`;
  }
  const emojiLead = EMOJI_LEAD_RE.exec(line);
  if (ORDINAL_LEAD_RE.test(line) || emojiLead) {
    const [lead, rest] = splitContentLead(line, 140);
    const emoji = emojiLead ? emojiLead[1] : pickSemanticEmoji(lead, title);
    const leadText = emojiLead ? lead.replace(emojiLead[0], '').trim() : lead;
    if (rest) return `${emoji} <b>${escapeHtmlText(leadText)}</b> ${escapeHtmlText(rest)}`;
    return `${emoji} <b>${escapeHtmlText(leadText)}</b>`;
  }
  const colonLead = /^([^.:!?\n]{2,45}):\s+([\s\S]+)$/u.exec(line);
  if (colonLead) {
    return `<b>${escapeHtmlText(colonLead[1])}:</b> ${escapeHtmlText(colonLead[2])}`;
  }
  return escapeHtmlText(line);
}

export function autoFormatContentText(text, { title = '' } = {}) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  const blocks = normalized
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean);
  const total = blocks.length;
  return blocks
    .map((block, index) => {
      const previousFirstLine = (blocks[index - 1] || '')
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean);
      const previousIsPoll = Boolean(previousFirstLine && POLL_OPTION_LINE_RE.test(previousFirstLine));
      if (!previousIsPoll && isHeadingBlock(block, index, total)) {
        const existingEmoji = EMOJI_LEAD_RE.exec(block);
        const emoji = existingEmoji ? existingEmoji[1] : pickSemanticEmoji(block, title);
        const label = existingEmoji ? block.slice(existingEmoji[0].length).trim() : block;
        return `${emoji} <b>${escapeHtmlText(label)}</b>`;
      }
      const lines = block
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const nextFirstLine = (blocks[index + 1] || '')
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean);
      const nextIsPoll = Boolean(nextFirstLine && POLL_OPTION_LINE_RE.test(nextFirstLine));
      const isLastBlock = index === total - 1;
      const isFinalQuestion =
        !isLastBlock &&
        nextIsPoll &&
        lines.length === 1 &&
        lines[0].includes('?') &&
        lines[0].length <= 500;
      return lines
        .map((line) =>
          formatContentLine(line, {
            isLast: isLastBlock && lines.length === 1,
            isFinalQuestion,
            title,
          })
        )
        .join('\n');
    })
    .join('\n\n');
}

export function scriptCheck(text, stopPhrases = []) {
  const value = stripContentHtml(String(text ?? '').trim());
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
