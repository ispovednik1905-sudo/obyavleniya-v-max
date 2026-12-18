import test from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORIES } from '../src/categories.js';

test('categories contain Avito-style top-level sections', () => {
  assert.equal(CATEGORIES.length, 11);
  assert.equal(CATEGORIES.find((item) => item.value === 'electronics')?.label, 'Электроника');
  assert.ok(CATEGORIES.find((item) => item.value === 'electronics')?.children.includes('Телефоны'));
});

test('category values are unique', () => {
  const values = CATEGORIES.map((item) => item.value);
  assert.equal(new Set(values).size, values.length);
});
