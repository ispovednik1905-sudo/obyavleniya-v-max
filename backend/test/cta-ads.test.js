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
  buildLegalBlock,
  formatLocalDateTimeInput,
  isValidRecurrence,
  mandatoryDisclaimers,
  normalizeAdChatIds,
  normalizeRecurrence,
  parsePublishAtLocal,
  publicAdMedia,
  recurrenceDue,
  validateAdCompliance,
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
    intervalDays: null,
    startDate: '',
    dates: [],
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
    { index: 0, kind: 'image', mime: 'image/jpeg', width: 10, height: 20, size: null, originalName: '' },
  ]);
});

test('ad recurrence supports interval and multiple dates', () => {
  assert.equal(
    isValidRecurrence({ frequency: 'interval', time: '10:00', intervalDays: 3, startDate: '2026-01-05' }),
    true
  );
  assert.equal(isValidRecurrence({ frequency: 'dates', dates: ['2026-01-05T10:00'] }), true);
  assert.equal(isValidRecurrence({ frequency: 'dates', dates: [] }), false);
  const intervalDue = recurrenceDue(
    { frequency: 'interval', time: '10:00', intervalDays: 3, startDate: '2026-01-05' },
    'Asia/Krasnoyarsk',
    new Date('2026-01-08T03:02:00Z')
  );
  assert.ok(intervalDue);
  assert.equal(intervalDue.slotKey, '2026-01-08 10:00');
  assert.equal(
    recurrenceDue(
      { frequency: 'interval', time: '10:00', intervalDays: 3, startDate: '2026-01-05' },
      'Asia/Krasnoyarsk',
      new Date('2026-01-07T03:02:00Z')
    ),
    null
  );
  const datesDue = recurrenceDue(
    { frequency: 'dates', dates: ['2026-01-10T12:00', '2026-01-12T09:30'] },
    'Asia/Krasnoyarsk',
    new Date('2026-01-10T05:03:00Z')
  );
  assert.ok(datesDue);
  assert.equal(datesDue.slotKey, '2026-01-10T12:00');
});

test('ad compliance validates marking, categories and mandatory disclaimers', () => {
  const advertiser = {
    type: 'legal',
    name: 'ООО «МСК»',
    inn: '2458015108',
    ogrn: '1022400000000',
  };
  assert.equal(
    buildLegalBlock(advertiser, '2Vtzqvdwkqn'),
    'Реклама. ООО «МСК», ИНН 2458015108, ОГРН 1022400000000, erid: 2Vtzqvdwkqn'
  );
  const base = {
    text: 'Курс по AI: старт 1 февраля, стоимость 5000 ₽, регистрация на сайте.',
    category: 'education',
    erid: 'erid-1',
    license_info: 'Лицензия № 123',
  };
  assert.deepEqual(validateAdCompliance(base, advertiser).errors, []);
  const withoutErid = validateAdCompliance({ ...base, erid: '' }, advertiser);
  assert.equal(withoutErid.ok, true);
  assert.ok(withoutErid.warnings.includes('missing_erid'));
  assert.equal(withoutErid.errors.includes('missing_erid'), false);
  assert.ok(validateAdCompliance({ ...base, license_info: '' }, advertiser).errors.includes('missing_license'));
  assert.ok(
    validateAdCompliance({ ...base, text: 'Вебинар по алкоголю для всех' }, advertiser).errors.includes('prohibited_goods')
  );
  const finance = {
    text: 'Ипотека от банка: ставка 12%, без первоначального взноса.',
    category: 'finance',
    erid: 'erid-2',
    offer_conditions: 'Банк, условия и ПСК на сайте.',
    license_info: '',
  };
  assert.ok(mandatoryDisclaimers(finance).includes('Изучите все условия кредита (займа). Оценивайте свои финансовые возможности и риски.'));
  assert.deepEqual(validateAdCompliance(finance, advertiser).errors, []);
  assert.ok(
    validateAdCompliance({ ...finance, offer_conditions: '' }, advertiser).errors.includes('missing_offer_conditions')
  );
  const medicine = {
    text: 'Медицинские услуги клиники.',
    category: 'medicine',
    erid: 'erid-3',
    license_info: 'Лицензия № 456',
  };
  assert.ok(mandatoryDisclaimers(medicine).includes('Имеются противопоказания. Необходима консультация специалиста.'));
  assert.ok(mandatoryDisclaimers({ ...medicine, category: 'bad' }).includes('Не является лекарственным средством.'));
  const partner = {
    text: 'Подборка сервисов по промокоду.',
    category: 'partner',
    erid: 'erid-4',
    offer_conditions: 'Срок акции и правила на сайте.',
    partner_material: true,
  };
  assert.deepEqual(validateAdCompliance(partner, advertiser).errors, []);
  assert.ok(
    validateAdCompliance({ ...partner, partner_material: false }, advertiser).errors.includes('missing_partner_flag')
  );
});
