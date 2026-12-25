const RETRYABLE_STATUS = new Set([429, 500, 502, 503]);
const CHAT_TIMEOUT_MS = 180_000;
const IMAGE_TIMEOUT_MS = 320_000;
const IMAGE_POLL_INTERVAL_MS = 5_000;
const IMAGE_POLL_TIMEOUT_MS = 300_000;
const SUPPORTED_ASPECT_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '1:4',
  '4:1',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '1:8',
  '8:1',
  '9:16',
  '16:9',
  '21:9',
];

export function aspectRatioFromSize(size) {
  const match = /^(\d{1,5})x(\d{1,5})$/i.exec(String(size || '').trim());
  if (!match) return 'auto';
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!width || !height) return 'auto';
  const target = width / height;
  let best = 'auto';
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const ratio of SUPPORTED_ASPECT_RATIOS) {
    const [w, h] = ratio.split(':').map(Number);
    const value = w / h;
    const diff = Math.abs(Math.log(target / value));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = ratio;
    }
  }
  return best;
}

export class PlusVibeError extends Error {
  constructor(code, status = 502, message = code, details = {}) {
    super(message);
    this.name = 'PlusVibeError';
    this.code = code;
    this.status = status;
    this.details = details;
    if (details.retryAfter) this.retryAfter = details.retryAfter;
  }
}

function parseCostRub(response) {
  const raw = response?.headers?.get?.('x-pv-cost-rub');
  if (!raw) return null;
  const value = Number(String(raw).replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function parseRetryAfter(response) {
  const raw = response?.headers?.get?.('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return seconds;
  const timestamp = Date.parse(raw);
  if (!Number.isNaN(timestamp)) return Math.max(1, Math.ceil((timestamp - Date.now()) / 1000));
  return null;
}

function extractContentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

export function parseJsonContent(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new PlusVibeError('content.provider_empty_response', 502);
  const withoutFence = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(withoutFence);
  } catch {
    const start = withoutFence.indexOf('{');
    const end = withoutFence.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(withoutFence.slice(start, end + 1));
      } catch {
        // fall through
      }
    }
  }
  throw new PlusVibeError('content.provider_invalid_json', 502);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createPlusVibeClient({ config, fetchImpl = fetch, sleep = defaultSleep, now = () => Date.now() } = {}) {
  const apiKey = String(config?.plusvibeApiKey || '').trim();
  const baseUrl = String(config?.plusvibeBaseUrl || 'https://plusvibeapi.ru/v1').replace(/\/+$/, '');
  let origin = 'https://plusvibeapi.ru';
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    // keep default origin
  }
  const configured = Boolean(apiKey);

  async function call(path, { method = 'GET', body, timeoutMs = 30_000, retry = true } = {}) {
    if (!configured) {
      throw new PlusVibeError('content.provider_not_configured', 503);
    }
    const url = /^https?:\/\//i.test(path) ? path : `${baseUrl}${path}`;
    const attempts = retry ? 3 : 1;
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? { signal: AbortSignal.timeout(timeoutMs) }
            : {}),
        });
      } catch (cause) {
        lastError = new PlusVibeError(
          'content.provider_unreachable',
          503,
          String(cause?.message || cause)
        );
        if (attempt < attempts - 1) {
          await sleep(1000 * (attempt + 1));
          continue;
        }
        throw lastError;
      }
      const text = await response.text().catch(() => '');
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      const costRub = parseCostRub(response);
      if (response.ok) return { data, costRub, status: response.status, headers: response.headers };
      const code = data?.error?.code || data?.code || `http_${response.status}`;
      const message =
        data?.error?.message || data?.message || data?.failMsg || `PlusVibe API ${response.status}`;
      const error = new PlusVibeError(code, response.status, message, {
        retryAfter: parseRetryAfter(response),
        jobId: response.headers.get('x-pv-media-job-id') || null,
        status: response.status,
      });
      if (retry && RETRYABLE_STATUS.has(response.status) && attempt < attempts - 1) {
        const waitSeconds = error.retryAfter || attempt + 1;
        await sleep(Math.max(1000, waitSeconds * 1000));
        lastError = error;
        continue;
      }
      throw error;
    }
    throw lastError || new PlusVibeError('content.provider_error', 502);
  }

  async function chatJson({ model, messages, maxTokens = 2000, temperature = 0.7, timeoutMs = CHAT_TIMEOUT_MS } = {}) {
    const { data, costRub } = await call('/chat/completions', {
      method: 'POST',
      timeoutMs,
      body: {
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
      },
    });
    const message = data?.choices?.[0]?.message;
    const content = extractContentText(message?.content);
    const parsed = parseJsonContent(content);
    const usage = data?.usage && typeof data.usage === 'object' ? data.usage : {};
    return {
      obj: parsed,
      usage: {
        prompt_tokens: Number(usage.prompt_tokens) || 0,
        completion_tokens: Number(usage.completion_tokens) || 0,
      },
      costRub,
    };
  }

  async function downloadBuffer(url) {
    const absolute = /^https?:\/\//i.test(url) ? url : `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetchImpl(absolute, {
          method: 'GET',
          ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? { signal: AbortSignal.timeout(60_000) }
            : {}),
        });
        if (!response.ok) {
          lastError = new PlusVibeError('content.image_download_failed', response.status);
          if (attempt === 0 && response.status >= 500) {
            await sleep(1000);
            continue;
          }
          throw lastError;
        }
        const mimeType = String(response.headers?.get?.('content-type') || 'image/png')
          .split(';')[0]
          .trim();
        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length) throw new PlusVibeError('content.image_empty', 502);
        return { buffer, mimeType };
      } catch (error) {
        if (error instanceof PlusVibeError) throw error;
        lastError = new PlusVibeError('content.image_download_failed', 502, String(error?.message || error));
        if (attempt === 0) {
          await sleep(1000);
          continue;
        }
        throw lastError;
      }
    }
    throw lastError || new PlusVibeError('content.image_download_failed', 502);
  }

  async function pollMediaJob(jobId) {
    const deadline = now() + IMAGE_POLL_TIMEOUT_MS;
    while (now() < deadline) {
      await sleep(IMAGE_POLL_INTERVAL_MS);
      const { data } = await call(`${origin}/api/media/jobs/${encodeURIComponent(jobId)}`, {
        timeoutMs: 30_000,
        retry: true,
      });
      const status = String(data?.status || '').toLowerCase();
      if (status === 'success' || status === 'succeeded' || status === 'completed') {
        const urls = Array.isArray(data?.resultUrls)
          ? data.resultUrls
          : Array.isArray(data?.result_urls)
            ? data.result_urls
            : [];
        const url = urls[0] || data?.resultUrl || data?.url || '';
        if (!url) throw new PlusVibeError('content.image_empty', 502);
        const rawCost = data?.priceRub ?? data?.costRub ?? data?.cost_rub;
        const costRub = rawCost === undefined || rawCost === null ? null : Number(rawCost);
        return { url, costRub: Number.isFinite(costRub) ? costRub : null };
      }
      if (status === 'fail' || status === 'failed' || status === 'error') {
        throw new PlusVibeError('content.image_generation_failed', 502, data?.failMsg || status);
      }
    }
    throw new PlusVibeError('content.image_generation_timeout', 504);
  }

  async function generateImageWithReferences({ model, prompt, size, referenceImages }) {
    const inputBase64 = referenceImages.slice(0, 14).map((image) => {
      if (typeof image === 'string') return image;
      const mimeType = image.mimeType || 'image/jpeg';
      const base64 = Buffer.from(image.buffer || []).toString('base64');
      return `data:${mimeType};base64,${base64}`;
    });
    const aspectRatio = aspectRatioFromSize(size);
    const { data, headers, costRub } = await call(`${origin}/api/media/generate`, {
      method: 'POST',
      timeoutMs: 60_000,
      retry: false,
      body: {
        model,
        prompt,
        opts: {
          aspect_ratio: aspectRatio,
          resolution: '1K',
          input_base64: inputBase64,
        },
      },
    });
    const jobId =
      data?.jobId ||
      data?.job_id ||
      data?.id ||
      headers?.get?.('x-pv-media-job-id') ||
      null;
    if (!jobId) throw new PlusVibeError('content.image_job_missing', 502);
    const job = await pollMediaJob(jobId);
    const { buffer, mimeType } = await downloadBuffer(job.url);
    return { buffer, mimeType, costRub: job.costRub ?? costRub };
  }

  async function generateImage({ model, prompt, size = '1024x1536', referenceImages = [] } = {}) {
    if (Array.isArray(referenceImages) && referenceImages.length) {
      return generateImageWithReferences({ model, prompt, size, referenceImages });
    }
    let result;
    try {
      result = await call('/images/generations', {
        method: 'POST',
        timeoutMs: IMAGE_TIMEOUT_MS,
        retry: false,
        body: { model, prompt, n: 1, size },
      });
    } catch (error) {
      if (error instanceof PlusVibeError && error.status === 504 && error.details?.jobId) {
        const job = await pollMediaJob(error.details.jobId);
        const { buffer, mimeType } = await downloadBuffer(job.url);
        return { buffer, mimeType, costRub: job.costRub };
      }
      throw error;
    }
    const item = Array.isArray(result.data?.data) ? result.data.data[0] : null;
    if (!item) throw new PlusVibeError('content.image_empty', 502);
    if (typeof item.b64_json === 'string' && item.b64_json) {
      return {
        buffer: Buffer.from(item.b64_json, 'base64'),
        mimeType: 'image/png',
        costRub: result.costRub,
      };
    }
    if (typeof item.url === 'string' && item.url) {
      const { buffer, mimeType } = await downloadBuffer(item.url);
      return { buffer, mimeType, costRub: result.costRub };
    }
    throw new PlusVibeError('content.image_empty', 502);
  }

  async function getBalance() {
    const { data } = await call('/balance', { timeoutMs: 15_000, retry: false });
    return { balance: data?.balance ?? data?.amount ?? null, raw: data };
  }

  async function searchWeb(query, { num = 5, region = 'ru' } = {}) {
    const { data, costRub } = await call(`${origin}/api/search`, {
      method: 'POST',
      timeoutMs: 30_000,
      retry: true,
      body: { query: String(query || '').slice(0, 1000), num, region },
    });
    if (data?.ok === false) {
      throw new PlusVibeError('content.search_failed', 502, data?.message || 'Search failed');
    }
    const results = Array.isArray(data?.results)
      ? data.results.map((item) => ({
          title: String(item?.title || ''),
          url: String(item?.url || ''),
          snippet: String(item?.snippet || ''),
        }))
      : [];
    const rawCost = data?.cost_rub ?? costRub;
    const totalCost = rawCost === undefined || rawCost === null ? null : Number(rawCost);
    return { results, costRub: Number.isFinite(totalCost) ? totalCost : null };
  }

  async function visionJson({ model, prompt, image, maxTokens = 600, timeoutMs = CHAT_TIMEOUT_MS } = {}) {
    const mimeType = image?.mimeType || 'image/jpeg';
    const dataUri = `data:${mimeType};base64,${Buffer.from(image?.buffer || []).toString('base64')}`;
    const { data, costRub } = await call('/chat/completions', {
      method: 'POST',
      timeoutMs,
      retry: true,
      body: {
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUri } },
            ],
          },
        ],
        temperature: 0,
        max_tokens: maxTokens,
      },
    });
    const content = extractContentText(data?.choices?.[0]?.message?.content);
    const obj = parseJsonContent(content);
    const usage = data?.usage && typeof data.usage === 'object' ? data.usage : {};
    return {
      obj,
      usage: {
        prompt_tokens: Number(usage.prompt_tokens) || 0,
        completion_tokens: Number(usage.completion_tokens) || 0,
      },
      costRub,
    };
  }

  return {
    configured,
    baseUrl,
    chatJson,
    generateImage,
    getBalance,
    searchWeb,
    visionJson,
  };
}
