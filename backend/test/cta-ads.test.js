import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPollCta,
  extractFinalQuestion,
  hasPollCta,
  normalizePollCta,
  pollCtaPrompt,
} from '../src/content/cta.js';
import {
  buildAdText,
  formatLocalDateTimeInput,
  isValidRecurrence,
  normalizeAdChatIds,
  normalizeRecurrence,
  parsePublishAtLocal,
  publicAdMedia,
  recurrenceDue,
} from '../src/content/ads.js';
import { autoFormatContentText } from '../src/content/script.js';

test('poll CTA helpers validate AI output and append options to the final question', () => {
  const text = `Первый абзац поста.\n\nА вы бы купили облигации под 18%?`;
  assert.equal(extractFinalQuestion(text), 'А вы бы купили облигации под 18%?');
  assert.equal(
    extractFinalQuestion('Итог.\n\nЧто оказалось рабочим, а что — демо? Напишите в комментариях.'),
    'Что оказалось рабочим, а что — демо?'
  );
  assert.equal(hasPollCta(text), false);
  const poll = normalizePollCta({
    options: [
      { emoji: '👍', text: 'Да, доходность привлекательная' },
      { emoji: '👎', text: 'Нет, дождусь решения ЦБ' },
      { emoji: '👍', text: 'Да, доходность привлекательная' },
    ],
    cta: 'Голосуйте реакциями или пишите в комментариях.',
  });
  assert.ok(poll);
  assert.equal(poll.options.length, 2);
  const withPoll = applyPollCta(text, poll);
  assert.match(withPoll, /А вы бы купили облигации под 18%\?\n\n👍 — Да, доходность привлекательная\n👎 — Нет, дождусь решения ЦБ/);
  assert.equal(hasPollCta(withPoll), true);
  assert.equal(applyPollCta(withPoll, poll), withPoll);
  assert.equal(normalizePollCta({ options: [{ emoji: '👍', text: '随机' }] }), null);
  assert.throws(() => applyPollCta('', poll), /content\.poll_empty_text/);
  assert.throws(() => applyPollCta('а'.repeat(3400), poll), /content\.poll_too_long/);
  const prompt = pollCtaPrompt({ title: 'Заголовок', topic: 'Тема', text });
  assert.match(prompt.user, /А вы бы купили облигации под 18%/);
});

test('autoFormat keeps the final question bold before poll options and formats poll lines', () => {
  const text = `Лид поста.\n\nЧто важно помнить?\n\n👍 — Считать стоимость\n👎 — Смотреть только на цену\n\nГолосуйте реакциями или пишите в комментариях.`;
  const html = autoFormatContentText(text, { title: 'Заголовок' });
  assert.match(html, /💬 <b>Что важно помнить\?<\/b>/);
  assert.match(html, /👍 — <b>Считать стоимость<\/b>/);
  assert.match(html, /👎 — <b>Смотреть только на цену<\/b>/);
  assert.match(html, /Голосуйте реакциями или пишите в комментариях\./);
  const inline = autoFormatContentText(
    'Лид.\n\nЧто оказалось рабочим, а что — демо? Напишите в комментариях.\n\n👍 — Работает\n👎 — Демо\n\nГолосуйте реакциями.',
    { title: 'Заголовок' }
  );
  assert.match(inline, /💬 <b>Что оказалось рабочим, а что — демо\?<\/b> Напишите в комментариях\./);
  const withTags = autoFormatContentText(
    'Лид.\n\nВопрос?\n\n👍 — Да\n👎 — Нет\n\nГолосуйте реакциями или пишите в комментариях.\n\n#тег',
    { title: 'Считаем цену' }
  );
  assert.match(withTags, /\n\nГолосуйте реакциями или пишите в комментариях\.\n\n#тег$/);
  assert.doesNotMatch(withTags, /<b>Голосуйте/);
});

test('ad recurrence normalization validates daily, weekly and monthly rules', () => {
  assert.deepEqual(normalizeRecurrence({ frequency: 'weekly', time: '10:00', days: [5, 1, 5, 9] }), {
    frequency: 'weekly',
    time: '10:00',
    days: [1, 5],
    dayOfMonth: null,
  });
  assert.equal(isValidRecurrence({ frequency: 'weekly', time: '10:00', days: [] }), false);
  assert.equal(isValidRecurrence({ frequency: 'weekly', time: '10:00', days: [1] }), true);
  assert.equal(isValidRecurrence({ frequency: 'monthly', time: '09:30', dayOfMonth: 31 }), true);
  assert.equal(isValidRecurrence({ frequency: 'monthly', time: '09:30', dayOfMonth: 0 }), false);
  assert.equal(isValidRecurrence({ frequency: 'daily', time: '25:00' }), false);
  assert.equal(isValidRecurrence({ frequency: 'daily', time: '08:15' }), true);
});

test('recurrenceDue detects due slots in the schedule timezone within the window', () => {
  const tz = 'Asia/Krasnoyarsk';
  const weekly = { frequency: 'weekly', time: '10:00', days: [1] };
  const due = recurrenceDue(weekly, tz, new Date('2026-01-05T03:05:00Z'));
  assert.ok(due);
  assert.equal(due.slotKey, '2026-01-05 10:00');
  assert.equal(due.scheduledFor.toISOString(), '2026-01-05T03:00:00.000Z');
  assert.equal(recurrenceDue(weekly, tz, new Date('2026-01-05T03:11:00Z')), null);
  assert.equal(recurrenceDue({ ...weekly, days: [2] }, tz, new Date('2026-01-05T03:05:00Z')), null);
  const monthly = recurrenceDue(
    { frequency: 'monthly', time: '18:30', dayOfMonth: 15 },
    tz,
    new Date('2026-01-15T11:30:00Z')
  );
  assert.ok(monthly);
  assert.equal(monthly.scheduledFor.toISOString(), '2026-01-15T11:30:00.000Z');
  const daily = recurrenceDue({ frequency: 'daily', time: '10:00' }, tz, new Date('2026-01-06T03:00:00Z'));
  assert.ok(daily);
  assert.equal(daily.slotKey, '2026-01-06 10:00');
});

test('ad schedules parse one-time local dates and build message text', () => {
  const at = parsePublishAtLocal('2026-02-01T12:45', 'Asia/Krasnoyarsk');
  assert.ok(at);
  assert.equal(at.toISOString(), '2026-02-01T05:45:00.000Z');
  assert.equal(formatLocalDateTimeInput(at, 'Asia/Krasnoyarsk'), '2026-02-01T12:45');
  assert.equal(parsePublishAtLocal('2026-02-31T12:45', 'Asia/Krasnoyarsk'), null);
  assert.equal(parsePublishAtLocal('bad', 'Asia/Krasnoyarsk'), null);
  assert.equal(
    buildAdText({ text: 'Текст', links_text: 'ВК: https://vk.ru/x', legal_text: 'Реклама' }),
    'Текст\n\nВК: https://vk.ru/x\n\nРеклама'
  );
  assert.deepEqual(normalizeAdChatIds(['-123', 'abc', '-123', '456']), ['-123', '456']);
  assert.deepEqual(publicAdMedia([{ path: '/secret/path.jpg', mime: 'image/jpeg', width: 10, height: 20 }]), [
    { index: 0, mime: 'image/jpeg', width: 10, height: 20 },
  ]);
});
