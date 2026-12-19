import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone } from '../src/phone.js';
import { evaluateModeration } from '../src/moderation.js';

test('phone numbers are normalized to digits for duplicate detection', () => {
  assert.equal(normalizePhone('8 (900) 123-45-67'), '79001234567');
  assert.equal(normalizePhone('+7 900 123 45 67'), '79001234567');
  assert.equal(normalizePhone('9001234567'), '79001234567');
  assert.equal(normalizePhone('12'), null);
  assert.equal(normalizePhone(''), null);
});

test('reject rules block a listing', () => {
  const result = evaluateModeration({
    title: 'Срочно',
    description: 'Продам наркотики',
    categoryCode: 'other',
    rules: [{ code: 'banned_narcotics', kind: 'term', value: 'наркотик', action: 'reject', enabled: true }],
  });
  assert.equal(result.decision, 'reject');
  assert.equal(result.reason, 'banned_narcotics');
});

test('review rules and heuristics send listings to the queue', () => {
  const rules = [
    { code: 'links', kind: 'regex', value: 'https?://', action: 'review', enabled: true },
  ];
  assert.equal(
    evaluateModeration({ title: 'Товар', description: 'https://spam.example', categoryCode: 'other', rules })
      .decision,
    'review'
  );
  assert.equal(
    evaluateModeration({
      title: 'СРОЧНО ПРОДАЮ ТЕЛЕФОН ДЕШЕВО',
      description: 'Хорошее состояние',
      categoryCode: 'other',
      rules: [],
    }).reason,
    'heuristic.caps'
  );
  assert.equal(
    evaluateModeration({
      title: 'Телефон',
      description: 'Отличное состояние',
      categoryCode: 'other',
      rules: [],
      duplicatePhone: true,
    }).decision,
    'review'
  );
});

test('clean listings are approved', () => {
  const result = evaluateModeration({
    title: 'Телефон',
    description: 'Отличное состояние',
    categoryCode: 'electronics',
    rules: [],
  });
  assert.equal(result.decision, 'approve');
});

test('category rules match the selected category code', () => {
  const rules = [{ code: 'no_jobs', kind: 'category', value: 'jobs', action: 'reject', enabled: true }];
  assert.equal(
    evaluateModeration({ title: 'Вакансия', description: 'Текст', categoryCode: 'jobs', rules }).decision,
    'reject'
  );
});