import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchWithRetry,
  isRetryableFetchError,
  isRetryableHttpStatus,
} from '../src/fetch-retry.js';

test('fetchWithRetry repeats the request after ECONNRESET and returns the next response', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) {
      const error = new Error('Connection reset by server');
      error.code = 'ECONNRESET';
      throw error;
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const response = await fetchWithRetry('https://max.example/messages', {}, 2, 1, { fetchImpl });
  assert.equal(response.status, 200);
  assert.equal(attempts, 2);
});

test('fetchWithRetry retries transient 5xx responses and respects JSON options', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts < 3) {
      return new Response('bad gateway', { status: 502 });
    }
    return new Response('{"ok":true}', { status: 200 });
  };
  const response = await fetchWithRetry(
    'https://max.example/items',
    { method: 'GET', timeoutMs: 5000 },
    3,
    1,
    { fetchImpl }
  );
  assert.equal(response.status, 200);
  assert.equal(attempts, 3);
});

test('fetchWithRetry does not retry non-retryable HTTP errors', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    return new Response('not found', { status: 404 });
  };
  const response = await fetchWithRetry('https://max.example/messages/1', {}, 3, 1, {
    fetchImpl,
  });
  assert.equal(response.status, 404);
  assert.equal(attempts, 1);
});

test('fetchWithRetry rethrows non-retryable client errors', async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts += 1;
    const error = new Error('Invalid URL');
    error.code = 'ERR_INVALID_URL';
    throw error;
  };
  await assert.rejects(
    fetchWithRetry('https://max.example', {}, 3, 1, { fetchImpl }),
    /Invalid URL/
  );
  assert.equal(attempts, 1);
});

test('retry helpers classify ECONNRESET and transient statuses', () => {
  const error = new Error('Connection reset by server');
  error.cause = { code: 'ECONNRESET' };
  assert.equal(isRetryableFetchError(error), true);
  assert.equal(isRetryableHttpStatus(408), true);
  assert.equal(isRetryableHttpStatus(429), true);
  assert.equal(isRetryableHttpStatus(503), true);
  assert.equal(isRetryableHttpStatus(400), false);
  assert.equal(isRetryableHttpStatus(404), false);
});
