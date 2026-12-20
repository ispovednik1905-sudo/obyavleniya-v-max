import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRetryDelay } from '../src/queue.js';

test('custom retry backoff grows exponentially with a cap', () => {
  assert.equal(computeRetryDelay(1, null), 2000);
  assert.equal(computeRetryDelay(2, null), 4000);
  assert.equal(computeRetryDelay(3, null), 8000);
  assert.equal(computeRetryDelay(10, null), 60000);
});

test('Retry-After takes precedence when it is longer than the base delay', () => {
  assert.equal(computeRetryDelay(1, { retryAfter: 15 }), 15000);
  assert.equal(computeRetryDelay(5, { retryAfter: 2 }), 32000);
  assert.equal(computeRetryDelay(1, { retryAfter: 999999 }), 3_600_000);
});