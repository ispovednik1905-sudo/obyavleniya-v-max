import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMonthSlots,
  formatDateInTimeZone,
  isValidMonth,
  isValidTimezone,
  zonedTimeToUtc,
} from '../src/content/scheduling.js';
import {
  autoFormatContentText,
  normalizeCtype,
  normalizeGeneratedPost,
  parseRetryDelays,
  renderTemplate,
  sanitizeContentHtml,
  scriptCheck,
  stripContentHtml,
} from '../src/content/script.js';
import { buildSchemeSvg, renderSchemePng } from '../src/content/scheme.js';
import {
  aspectRatioFromSize,
  createPlusVibeClient,
  parseJsonContent,
  PlusVibeError,
} from '../src/content/plusvibe.js';
import {
  pinMaxMessage,
  publishMaxMessage,
  unpinMaxMessage,
} from '../src/max.js';

const noLimiter = async () => {};

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('computeMonthSlots builds 3 daily slots in Krasnoyarsk capped at 90 per month', () => {
  const channel = {
    timezone: 'Asia/Krasnoyarsk',
    schedule_days: [1, 2, 3, 4, 5, 6, 7],
    schedule_times: ['10:00', '14:00', '20:00'],
    daily_cap: 3,
    posts_per_month: 90,
  };
  const slots = computeMonthSlots(channel, '2026-01', new Date('2025-12-31T00:00:00Z'));
  assert.equal(slots.length, 90);
  assert.equal(slots[0].publishAt.toISOString(), '2026-01-01T03:00:00.000Z');
  assert.equal(slots[1].publishAt.toISOString(), '2026-01-01T07:00:00.000Z');
  assert.equal(slots[2].publishAt.toISOString(), '2026-01-01T13:00:00.000Z');
  assert.equal(slots[89].publishAt.toISOString(), '2026-01-30T13:00:00.000Z');
});

test('computeMonthSlots respects weekday selection and daily cap', () => {
  const channel = {
    timezone: 'Asia/Krasnoyarsk',
    schedule_days: [1, 3, 5],
    schedule_times: ['10:00', '14:00', '20:00'],
    daily_cap: 1,
    posts_per_month: 100,
  };
  const slots = computeMonthSlots(channel, '2026-01', new Date('2025-12-31T00:00:00Z'));
  assert.equal(slots.length, 13);
  assert.equal(slots[0].publishAt.toISOString(), '2026-01-02T03:00:00.000Z');
});

test('computeMonthSlots skips slots in the past and validates input', () => {
  const channel = {
    timezone: 'Asia/Krasnoyarsk',
    schedule_days: [1, 2, 3, 4, 5, 6, 7],
    schedule_times: ['10:00', '14:00', '20:00'],
    daily_cap: 3,
    posts_per_month: 100,
  };
  const now = new Date('2026-01-15T12:00:00Z');
  const slots = computeMonthSlots(channel, '2026-01', now);
  assert.ok(slots.length > 0);
  assert.ok(slots.every((slot) => slot.publishAt.getTime() > now.getTime()));
  assert.equal(slots[0].publishAt.toISOString(), '2026-01-15T13:00:00.000Z');
  assert.equal(isValidMonth('2026-13'), false);
  assert.equal(isValidMonth('2026-01'), true);
  assert.equal(isValidTimezone('Asia/Krasnoyarsk'), true);
  assert.equal(isValidTimezone('Unknown/Zone'), false);
  assert.throws(() => computeMonthSlots(channel, '2026-13', now), /content\.invalid_month/);
});

test('zonedTimeToUtc and formatDateInTimeZone agree for Krasnoyarsk', () => {
  const utc = zonedTimeToUtc(2026, 1, 15, 10, 0, 'Asia/Krasnoyarsk');
  assert.equal(utc.toISOString(), '2026-01-15T03:00:00.000Z');
  assert.equal(formatDateInTimeZone(utc, 'Asia/Krasnoyarsk'), '2026-01-15');
});

test('script helpers render templates, validate text and normalize fields', () => {
  assert.equal(
    renderTemplate('Тема: {{topic}}\nТип: {{ctype}}\n{{missing}}', { topic: 'Тест', ctype: 'post' }),
    'Тема: Тест\nТип: post\n'
  );
  assert.equal(normalizeCtype('Screenshot'), 'screenshot');
  assert.equal(normalizeCtype('unknown'), 'post');
  assert.deepEqual(parseRetryDelays(' 60, 300 '), [60, 300]);
  assert.deepEqual(parseRetryDelays('bad'), [60, 300]);
  assert.equal(scriptCheck('а'.repeat(499)).ok, false);
  assert.equal(scriptCheck('а'.repeat(500)).ok, true);
  assert.equal(scriptCheck('а'.repeat(3501)).ok, false);
  assert.equal(scriptCheck('x'.repeat(500)).reason, 'not_russian');
  const foreign = scriptCheck(`Вступление. ${'т'.repeat(500)} 随机ных ID`, []);
  assert.equal(foreign.ok, false);
  assert.match(foreign.reason, /foreign_script/);
  const stop = scriptCheck(`Вступление. Сегодня мы поговорим о моделях. ${'у'.repeat(500)}`, [
    'сегодня мы поговорим',
  ]);
  assert.equal(stop.ok, false);
  assert.match(stop.reason, /stop_phrase/);
  const generated = normalizeGeneratedPost(
    { title: '  Заголовок  ', text: '  Текст  ', image_prompt: '  картинка  ' },
    'Тема',
    'scheme'
  );
  assert.deepEqual(generated, {
    title: 'Заголовок',
    text: 'Текст',
    imagePrompt: 'картинка',
    ctype: 'scheme',
  });
  assert.equal(normalizeGeneratedPost({ title: 'x' }, 'Тема', 'post'), null);
});

test('script HTML helpers sanitize model markup and auto-format plain posts', () => {
  assert.equal(
    sanitizeContentHtml('<b>Жирный</b><script>alert(1)</script> & <i onclick="x">курсив'),
    '<b>Жирный</b>&lt;script&gt;alert(1)&lt;/script&gt; &amp; <i>курсив</i>'
  );
  assert.equal(sanitizeContentHtml('<b>строка<br/>вторая'), '<b>строка\nвторая</b>');
  const formatted = autoFormatContentText(
    [
      'Лид поста: кратко и по делу.',
      '',
      'Пять приёмов, которые дают эффект быстрее всего.',
      '',
      '1. Кэшируйте стабильный префикс. Это экономит входные токены.',
      '',
      '2. Ограничьте выход. Короткий формат дешевле.',
      '',
      'Что у вас дало наибольшую экономию?',
    ].join('\n'),
    { title: 'Счёт за LLM API' }
  );
  assert.match(formatted, /^.+ <b>Пять приёмов, которые дают эффект быстрее всего\.<\/b>/m);
  assert.match(formatted, /1\. <b>Кэшируйте стабильный префикс\.<\/b> Это экономит входные токены\./);
  assert.match(formatted, /💬 <b>Что у вас дало наибольшую экономию\?<\/b>/);
  assert.match(formatted, /^<b>Лид поста:<\/b> кратко и по делу\./);
  const ordinalFormatted = autoFormatContentText('Первый приём — мерить на своём срезе. Возьмите выборку.', { title: 'Метрики' });
  assert.match(ordinalFormatted, /^.+ <b>Первый приём — мерить на своём срезе\.<\/b> Возьмите выборку\./);
  assert.equal(
    scriptCheck(`<b>${'а'.repeat(500)}</b>`).ok,
    true
  );
  assert.equal(stripContentHtml('<b>Текст</b>'), 'Текст');
});

test('scheme SVG escapes text and PNG renderer returns an image', async () => {
  const svg = buildSchemeSvg({ title: 'Схема <тест> & "кавычки"', labels: ['A', 'B<', 'C', 'D'] });
  assert.match(svg, /&lt;тест&gt; &amp; &quot;кавычки&quot;/);
  assert.match(svg, /B&lt;/);
  const png = await renderSchemePng({ title: 'Схема', labels: ['Сбор', 'Проверка', 'Правки', 'Релиз'] });
  assert.ok(png.length > 5000);
  assert.equal(png[0], 0x89);
  assert.equal(png[1], 0x50);
});

test('parseJsonContent handles fenced JSON and invalid payloads', () => {
  assert.deepEqual(parseJsonContent('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonContent('text before {"a":2} after'), { a: 2 });
  assert.throws(() => parseJsonContent('not json'), PlusVibeError);
  assert.throws(() => parseJsonContent(''), PlusVibeError);
});

test('PlusVibe chatJson sends Bearer key and JSON mode and parses result', async () => {
  const calls = [];
  const client = createPlusVibeClient({
    config: {
      plusvibeApiKey: 'test-key',
      plusvibeBaseUrl: 'https://plusvibe.example/v1',
    },
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return jsonResponse(
        {
          choices: [{ message: { content: '```json\n{"topics":[{"topic":"T","ctype":"post"}]}\n```' } }],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        },
        200,
        { 'x-pv-cost-rub': '0.15' }
      );
    },
  });
  const result = await client.chatJson({
    model: 'deepseek-v4.1-flash-1214',
    messages: [{ role: 'user', content: 'hi' }],
    maxTokens: 1000,
    temperature: 0.5,
  });
  assert.equal(client.configured, true);
  assert.equal(calls[0].url, 'https://plusvibe.example/v1/chat/completions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.model, 'deepseek-v4.1-flash-1214');
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(body.max_tokens, 1000);
  assert.deepEqual(result.obj, { topics: [{ topic: 'T', ctype: 'post' }] });
  assert.deepEqual(result.usage, { prompt_tokens: 11, completion_tokens: 7 });
  assert.equal(result.costRub, 0.15);
});

test('PlusVibe generateImage downloads the returned image URL', async () => {
  const calls = [];
  const client = createPlusVibeClient({
    config: {
      plusvibeApiKey: 'test-key',
      plusvibeBaseUrl: 'https://plusvibe.example/v1',
    },
    fetchImpl: async (url, options = {}) => {
      calls.push({ url: String(url), method: options.method || 'GET', body: options.body });
      if (String(url).endsWith('/images/generations')) {
        return jsonResponse(
          { data: [{ url: 'https://media.plusvibe.example/r/0.png' }] },
          200,
          { 'x-pv-cost-rub': '12.5' }
        );
      }
      return new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    },
  });
  const result = await client.generateImage({
    model: 'nano-banana-3',
    prompt: 'test',
    size: '1024x1536',
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://plusvibe.example/v1/images/generations');
  assert.equal(calls[0].method, 'POST');
  const body = JSON.parse(calls[0].body);
  assert.equal(body.model, 'nano-banana-3');
  assert.equal(body.size, '1024x1536');
  assert.equal(calls[1].url, 'https://media.plusvibe.example/r/0.png');
  assert.deepEqual([...result.buffer], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.costRub, 12.5);
});

test('aspectRatioFromSize maps channel image sizes to supported media ratios', () => {
  assert.equal(aspectRatioFromSize('1792x1024'), '16:9');
  assert.equal(aspectRatioFromSize('1408x768'), '16:9');
  assert.equal(aspectRatioFromSize('1024x1536'), '2:3');
  assert.equal(aspectRatioFromSize('1536x1024'), '3:2');
  assert.equal(aspectRatioFromSize('1024x1024'), '1:1');
  assert.equal(aspectRatioFromSize(''), 'auto');
});

test('PlusVibe generateImage uses async media generation with few-shot references', async () => {
  const calls = [];
  const client = createPlusVibeClient({
    config: {
      plusvibeApiKey: 'test-key',
      plusvibeBaseUrl: 'https://plusvibe.example/v1',
    },
    sleep: async () => {},
    fetchImpl: async (url, options = {}) => {
      const target = String(url);
      calls.push({ url: target, method: options.method || 'GET', body: options.body });
      if (target.endsWith('/api/media/generate')) {
        return jsonResponse({ ok: true, jobId: 'job-1', status: 'processing' }, 202);
      }
      if (target.endsWith('/api/media/jobs/job-1')) {
        return jsonResponse(
          { status: 'success', resultUrls: ['https://media.plusvibe.example/r/0.png'], priceRub: 2.5 },
          200
        );
      }
      return new Response(Buffer.from([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    },
  });
  const result = await client.generateImage({
    model: 'nano-banana-3',
    prompt: 'cover prompt',
    size: '1792x1024',
    referenceImages: [{ buffer: Buffer.from('ref'), mimeType: 'image/jpeg' }],
  });
  assert.equal(calls[0].url, 'https://plusvibe.example/api/media/generate');
  assert.equal(calls[0].method, 'POST');
  const body = JSON.parse(calls[0].body);
  assert.equal(body.model, 'nano-banana-3');
  assert.equal(body.prompt, 'cover prompt');
  assert.equal(body.opts.aspect_ratio, '16:9');
  assert.equal(body.opts.resolution, '1K');
  assert.equal(body.opts.input_base64.length, 1);
  assert.match(body.opts.input_base64[0], /^data:image\/jpeg;base64,/);
  assert.match(calls[1].url, /\/api\/media\/jobs\/job-1$/);
  assert.deepEqual([...result.buffer], [0xff, 0xd8, 0xff]);
  assert.equal(result.mimeType, 'image/jpeg');
  assert.equal(result.costRub, 2.5);
});

test('PlusVibe searchWeb calls /api/search and returns results and cost', async () => {
  const calls = [];
  const client = createPlusVibeClient({
    config: { plusvibeApiKey: 'test-key', plusvibeBaseUrl: 'https://plusvibe.example/v1' },
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(options.body || '{}') });
      return jsonResponse({
        results: [{ title: 'T', url: 'https://example.test', snippet: 'S' }],
        cost_rub: 0.13,
      });
    },
  });
  const result = await client.searchWeb('тема поста', { num: 5 });
  assert.equal(calls[0].url, 'https://plusvibe.example/api/search');
  assert.equal(calls[0].body.query, 'тема поста');
  assert.equal(calls[0].body.num, 5);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].snapshot, undefined);
  assert.equal(result.results[0].snippet, 'S');
  assert.equal(result.costRub, 0.13);
});

test('PlusVibe visionJson sends image data URI and parses JSON answer', async () => {
  const calls = [];
  const client = createPlusVibeClient({
    config: { plusvibeApiKey: 'test-key', plusvibeBaseUrl: 'https://plusvibe.example/v1' },
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(options.body || '{}') });
      return jsonResponse({
        choices: [{ message: { content: '{"matches":true,"issues":[],"people_count":1}' } }],
        usage: { prompt_tokens: 30, completion_tokens: 10 },
      });
    },
  });
  const result = await client.visionJson({
    model: 'google/gemini-3.1-flash-lite',
    prompt: 'check image',
    image: { buffer: Buffer.from('img'), mimeType: 'image/jpeg' },
  });
  assert.equal(calls[0].url, 'https://plusvibe.example/v1/chat/completions');
  const content = calls[0].body.messages[0].content;
  assert.equal(content[1].type, 'image_url');
  assert.match(content[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.deepEqual(result.obj, { matches: true, issues: [], people_count: 1 });
  assert.equal(result.usage.prompt_tokens, 30);
});

test('PlusVibe surfaces non-retryable errors and missing key', async () => {
  const client = createPlusVibeClient({
    config: { plusvibeApiKey: 'test-key', plusvibeBaseUrl: 'https://plusvibe.example/v1' },
    fetchImpl: async () =>
      jsonResponse({ error: { code: 'insufficient_quota', message: 'no money' } }, 402),
    sleep: async () => {},
  });
  await assert.rejects(
    client.chatJson({ model: 'm', messages: [] }),
    (error) => error instanceof PlusVibeError && error.status === 402 && error.code === 'insufficient_quota'
  );
  const missing = createPlusVibeClient({ config: { plusvibeApiKey: '', plusvibeBaseUrl: 'https://plusvibe.example/v1' } });
  await assert.rejects(missing.getBalance(), /content\.provider_not_configured/);
});

test('MAX pin and unpin use the chat pin endpoint', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return jsonResponse({ success: true });
  };
  await pinMaxMessage(
    { chatId: '-77886043935285', messageId: 'mid.1', notify: false },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter }
  );
  assert.equal(calls[0].url, 'https://platform.example/chats/-77886043935285/pin');
  assert.equal(calls[0].options.method, 'PUT');
  assert.deepEqual(JSON.parse(calls[0].options.body), { message_id: 'mid.1', notify: false });
  await unpinMaxMessage('-77886043935285', 'token', 'https://platform.example/messages', {
    fetchImpl,
    limiter: noLimiter,
  });
  assert.equal(calls[1].options.method, 'DELETE');
  assert.equal(calls[1].options.headers.Authorization, 'token');
});

test('publishMaxMessage omits format for empty format value', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return jsonResponse({ message: { body: { mid: 'mid-plain' } } });
  };
  const result = await publishMaxMessage(
    { chatId: '1', text: 'plain', attachments: [], format: '' },
    'token',
    'https://platform.example/messages',
    { fetchImpl, limiter: noLimiter }
  );
  assert.equal(result.mid, 'mid-plain');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(Object.prototype.hasOwnProperty.call(body, 'format'), false);
});
