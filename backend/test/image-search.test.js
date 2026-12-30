import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSearchQueries,
  cleanSearchQuery,
  isBlacklistedImageHost,
  parseBingImageHtml,
  pickBestPhotoCandidate,
  wrapOverlayTitle,
} from '../src/content/image-search.js';

test('image search blacklist blocks stock and pinterest hosts', () => {
  assert.equal(isBlacklistedImageHost('https://www.shutterstock.com/image-photo/1'), true);
  assert.equal(isBlacklistedImageHost('https://i.pinimg.com/originals/1.jpg'), true);
  assert.equal(isBlacklistedImageHost('https://cdn.pixabay.com/photo/1.jpg'), false);
  assert.equal(isBlacklistedImageHost('https://commons.wikimedia.org/wiki/File:1.jpg'), false);
});

test('search query cleanup strips markers and prefixes', () => {
  assert.equal(cleanSearchQuery('💰 <b>Деньги</b> и монетизация'), 'Деньги и монетизация');
  assert.equal(cleanSearchQuery('Скриншот: дашборд расходов'), 'дашборд расходов');
  assert.equal(cleanSearchQuery('Схема: пайплайн данных'), 'пайплайн данных');
});

test('buildSearchQueries uses topic and english image prompt', () => {
  const queries = buildSearchQueries(
    { topic: '💰 Как считать стоимость токенов' },
    { title: 'Стоимость токенов', imagePrompt: 'close up of laptop with charts, modern office' }
  );
  assert.deepEqual(queries, ['close up of laptop with charts, modern office', 'Как считать стоимость токенов']);
});

test('parseBingImageHtml extracts murl, purl and title', () => {
  const html =
    '<a class="iusc" m="{&quot;murl&quot;:&quot;https://img.example/a.jpg&quot;,&quot;turl&quot;:&quot;https://t.example/t.jpg&quot;,&quot;purl&quot;:&quot;https://site.example/page&quot;,&quot;t&quot;:&quot;AI photo&quot;}"></a>';
  const items = parseBingImageHtml(html, 'ai');
  assert.equal(items.length, 1);
  assert.equal(items[0].imageUrl, 'https://img.example/a.jpg');
  assert.equal(items[0].sourceUrl, 'https://site.example/page');
  assert.equal(items[0].title, 'AI photo');
});

test('pickBestPhotoCandidate prefers licensed provider and matching aspect', () => {
  const best = pickBestPhotoCandidate(
    [
      { provider: 'web', width: 1200, height: 800, attributionRequired: false },
      { provider: 'openverse', width: 1800, height: 1024, attributionRequired: true },
      { provider: 'openverse', width: 1200, height: 800, attributionRequired: true },
    ],
    { targetRatio: 1792 / 1024 }
  );
  assert.equal(best.provider, 'openverse');
  assert.equal(best.width, 1800);
});

test('wrapOverlayTitle wraps into at most two lines with ellipsis', () => {
  const lines = wrapOverlayTitle('Очень длинный заголовок поста про экономику токенов и агентов', 18, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith('…'));
});
