import test from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORIES, CATEGORY_ROWS, findCategory } from '../src/categories.js';

test('categories contain Avito-style top-level sections', () => {
  assert.equal(CATEGORIES.length, 11);
  assert.equal(CATEGORIES.find((item) => item.code === 'electronics')?.label, 'Электроника');
  assert.ok(
    CATEGORIES.find((item) => item.code === 'electronics')?.children.some(
      (child) => child.code === 'electronics_phones'
    )
  );
});

test('category and subcategory codes are globally unique', () => {
  const codes = CATEGORY_ROWS.map((row) => row.code);
  assert.equal(new Set(codes).size, codes.length);
});

test('every child references an existing top-level parent', () => {
  for (const row of CATEGORY_ROWS.filter((item) => item.parentCode)) {
    const parent = findCategory(row.parentCode);
    assert.ok(parent);
    assert.equal(parent.parentCode, null);
  }
});

test('age ratings are valid values', () => {
  const allowed = new Set(['0+', '6+', '12+', '16+', '18+']);
  for (const row of CATEGORY_ROWS) assert.ok(allowed.has(row.ageRating));
});