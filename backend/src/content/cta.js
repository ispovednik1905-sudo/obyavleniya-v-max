import { MAX_TEXT_LENGTH, hasForeignScript, stripContentHtml } from './script.js';

const POLL_OPTION_LINE_RE = /^\s*([\p{Extended_Pictographic}\uFE0F\u200D]+)\s*[—–-]\s+(.+?)\s*$/u;
const POLL_OPTION_MARKER_RE = /^\s*[\p{Extended_Pictographic}]/u;
const DEFAULT_CTA = 'Голосуйте реакциями или пишите в комментариях.';

export function hasPollCta(text) {
  const plain = stripContentHtml(String(text ?? '')).replace(/\r\n/g, '\n');
  let count = 0;
  for (const line of plain.split('\n')) {
    const trimmed = line.replace(/^[\s•-]+/, '').trim();
    if (POLL_OPTION_LINE_RE.test(trimmed)) count += 1;
    if (count >= 2) return true;
  }
  return false;
}

export function pollOptionEmoji(line) {
  const match = POLL_OPTION_LINE_RE.exec(String(line ?? '').trim());
  return match ? match[1] : '';
}

export function extractFinalQuestion(text) {
  const plain = stripContentHtml(String(text ?? '')).replace(/\r\n/g, '\n').trim();
  if (!plain) return '';
  const blocks = plain
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean);
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const lines = blocks[index]
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    for (let lineIndex = lines.length - 1; lineIndex >= 0; lineIndex -= 1) {
      const line = lines[lineIndex]
        .replace(/^💬\s*/u, '')
        .replace(/<[^>]*>/g, '')
        .trim();
      const matches = [...line.matchAll(/[^.!?\n]*\?/gu)];
      if (matches.length) {
        return matches[matches.length - 1][0].trim();
      }
    }
  }
  return '';
}

function normalizeOptionText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^[—–-]\s*/, '')
    .replace(/^<[^>]*>/, '')
    .trim()
    .slice(0, 90)
    .trim();
}

function normalizeEmoji(value) {
  const raw = String(value ?? '').trim();
  const match = /^([\p{Extended_Pictographic}](?:[\uFE0F\u200D\p{Extended_Pictographic}]*))/u.exec(raw);
  return match ? match[1] : '';
}

export function normalizePollCta(value) {
  const payload = value && typeof value === 'object' ? value : {};
  const source = Array.isArray(payload.options) ? payload.options : [];
  const options = [];
  for (const item of source) {
    const emoji = normalizeEmoji(item?.emoji);
    const text = normalizeOptionText(item?.text ?? item?.label);
    if (!emoji || !text) continue;
    if (hasForeignScript(emoji) || hasForeignScript(text)) continue;
    if (!/[А-Яа-яЁё]/.test(text)) continue;
    if (options.some((option) => option.text.toLowerCase() === text.toLowerCase())) continue;
    options.push({ emoji, text });
    if (options.length >= 3) break;
  }
  if (options.length < 2) return null;
  let cta = String(payload.cta ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
  if (!cta || hasForeignScript(cta) || !/[А-Яа-яЁё]/.test(cta)) cta = DEFAULT_CTA;
  return { options, cta };
}

export function applyPollCta(text, pollCta) {
  const base = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!base) throw new Error('content.poll_empty_text');
  if (hasPollCta(base)) return base;
  const normalized = normalizePollCta(pollCta);
  if (!normalized) throw new Error('content.poll_invalid');
  const optionLines = normalized.options.map((option) => `${option.emoji} — ${option.text}`);
  const result = `${base}\n\n${optionLines.join('\n')}\n\n${normalized.cta}`;
  if (stripContentHtml(result).length > MAX_TEXT_LENGTH) {
    throw new Error('content.poll_too_long');
  }
  return result;
}

export function pollCtaPrompt(post) {
  const question = extractFinalQuestion(post?.text) || String(post?.topic || '').trim();
  const tail = stripContentHtml(String(post?.text ?? '')).slice(-1800);
  return {
    system:
      'Ты — редактор канала «AI-индустрия». Придумай мини-опрос к финальному вопросу поста: 2–3 содержательных варианта ответа с эмодзи-реакциями (обычно 👍 и 👎 или тематические) и короткий призыв проголосовать реакциями или написать в комментариях. Варианты должны быть короткими (до 60 символов), на русском, без иероглифов и чужих алфавитов, и логично продолжать вопрос. Верни строго JSON-объект: {"options":[{"emoji":"👍","text":"..."},{"emoji":"👎","text":"..."}],"cta":"Голосуйте реакциями или пишите в комментариях."}',
    user: `Заголовок: ${String(post?.title || '').trim()}\nТема: ${String(post?.topic || '').trim()}\nФинальный вопрос: ${question}\n\nФрагмент поста:\n${tail}\n\nВерни только JSON с вариантами ответа для мини-опроса к этому вопросу.`,
  };
}

export { POLL_OPTION_LINE_RE, POLL_OPTION_MARKER_RE, DEFAULT_CTA };
