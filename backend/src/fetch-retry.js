const RETRYABLE_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CLOSED',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isRetryableFetchError(error) {
  if (!error) return false;
  const code = String(error.code || error.errno || error.cause?.code || '');
  if (RETRYABLE_CODES.has(code)) return true;
  const message = String(`${error.message || ''} ${error.cause?.message || ''}`);
  return /ECONNRESET|Connection reset|socket hang up|other side closed|fetch failed|network|timed? ?out|aborted/i.test(
    message
  );
}

export function isRetryableHttpStatus(status) {
  return RETRYABLE_STATUSES.has(Number(status));
}

export async function fetchWithRetry(
  url,
  options = {},
  retries = 3,
  delay = 1000,
  { fetchImpl = fetch, maxDelayMs = 20_000 } = {}
) {
  const { timeoutMs, ...init } = options || {};
  const outerSignal = init.signal;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const attemptOptions = { ...init };
    if (
      timeoutMs &&
      typeof AbortSignal !== 'undefined' &&
      typeof AbortSignal.timeout === 'function'
    ) {
      const timeoutSignal = AbortSignal.timeout(Number(timeoutMs));
      attemptOptions.signal =
        outerSignal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([outerSignal, timeoutSignal])
          : timeoutSignal;
    }
    try {
      const response = await fetchImpl(url, attemptOptions);
      if (!isRetryableHttpStatus(response.status) || attempt === retries) return response;
      const retryAfter = Number(response.headers?.get?.('retry-after'));
      await response.body?.cancel?.().catch(() => {});
      const waitMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, maxDelayMs)
          : Math.min(delay * 2 ** attempt, maxDelayMs);
      await sleep(waitMs);
    } catch (error) {
      lastError = error;
      if (outerSignal?.aborted || attempt === retries || !isRetryableFetchError(error)) throw error;
      await sleep(Math.min(delay * 2 ** attempt, maxDelayMs));
    }
  }
  throw lastError || new Error('fetch failed');
}
