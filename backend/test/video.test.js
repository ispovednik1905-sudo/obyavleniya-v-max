import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendVideoAttribution,
  buildVideoQueries,
  computeCompressionPlan,
  videoAttributionLine,
  videoSettingsFromChannel,
} from '../src/content/video.js';

test('video settings normalize defaults and overrides', () => {
  const defaults = videoSettingsFromChannel({});
  assert.equal(defaults.postsPerDay, 1);
  assert.equal(defaults.searchMode, 'all');
  assert.equal(defaults.processMode, 'transcode');
  assert.equal(defaults.attributionMode, 'auto');
  assert.equal(defaults.fallbackCover, true);
  const custom = videoSettingsFromChannel({
    video_posts_per_day: 20,
    video_slots: ['12:00', '17:20'],
    video_search_mode: 'sites',
    video_sites: 'pexels.com, pixabay.com',
    video_search_results: 9,
    video_max_attempts: 4,
    video_min_seconds: 5,
    video_max_seconds: 45,
    video_process_mode: 'fallback',
    video_attribution_mode: 'always',
    video_whitelist_only: true,
    video_whitelist_sources: 'pexels.com\npixabay.com',
    video_fallback_cover: false,
  });
  assert.equal(custom.postsPerDay, 10);
  assert.deepEqual(custom.slots, ['12:00', '17:20']);
  assert.equal(custom.searchMode, 'sites');
  assert.deepEqual(custom.sites, ['pexels.com', 'pixabay.com']);
  assert.equal(custom.processMode, 'fallback');
  assert.equal(custom.attributionMode, 'always');
  assert.deepEqual(custom.whitelistSources, ['pexels.com', 'pixabay.com']);
  assert.equal(custom.fallbackCover, false);
});

test('compression plan uses 85-90% budget and auto height', () => {
  const maxBytes = 250 * 1024 * 1024;
  const short = computeCompressionPlan(600, { maxBytes });
  assert.ok(short.budgetBytes >= maxBytes * 0.85 && short.budgetBytes <= maxBytes * 0.9);
  assert.equal(short.height, 1080);
  assert.ok(short.videoKbps > 1000);
  assert.equal(short.totalKbps, short.videoKbps + short.audioKbps);
  assert.ok(short.totalKbps <= short.budgetKbps);
  const long = computeCompressionPlan(4914, { maxBytes });
  assert.ok(long.budgetBytes >= maxBytes * 0.85 && long.budgetBytes <= maxBytes * 0.9);
  assert.equal(long.height, 360);
  assert.ok(long.videoKbps >= 250 && long.videoKbps <= 400);
  assert.equal(long.totalKbps, long.videoKbps + long.audioKbps);
  assert.ok(long.totalKbps <= long.budgetKbps);
  for (const duration of [13000, 28800]) {
    const edge = computeCompressionPlan(duration, { maxBytes });
    assert.equal(edge.totalKbps, edge.videoKbps + edge.audioKbps);
    assert.ok(edge.totalKbps <= edge.budgetKbps, `budget exceeded for ${duration}s`);
    assert.ok(edge.videoKbps >= 16);
  }
  const clip = computeCompressionPlan(4914, { maxBytes, maxSeconds: 120 });
  assert.equal(clip.durationSec, 120);
  assert.equal(clip.height, 1080);
  const degraded = computeCompressionPlan(600, { maxBytes, maxHeight: 360 });
  assert.equal(degraded.height, 360);
});

test('video queries and attribution helpers', () => {
  const queries = buildVideoQueries({ title: 'RAG в проде', topic: 'RAG-пайплайн' });
  assert.ok(queries.length >= 2);
  assert.match(queries[0], /RAG в проде/);
  const meta = { sourceAuthor: 'Pexels', sourceSite: 'pexels.com', attributionRequired: false, fallback: false };
  assert.equal(videoAttributionLine(meta, 'never'), '');
  assert.equal(videoAttributionLine(meta, 'auto'), '');
  assert.equal(videoAttributionLine(meta, 'always'), 'Видео: Pexels');
  assert.equal(videoAttributionLine({ ...meta, attributionRequired: true }, 'auto'), 'Видео: Pexels');
  assert.equal(videoAttributionLine({ fallback: true }, 'always'), '');
  const text = appendVideoAttribution('Текст поста', 'Видео: Pexels');
  assert.equal(text, 'Текст поста\n\nВидео: Pexels');
  assert.equal(appendVideoAttribution(text, 'Видео: Pexels'), text);
});
