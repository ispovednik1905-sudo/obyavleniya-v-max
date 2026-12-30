import test from 'node:test';
import assert from 'node:assert/strict';
import {
  torrentCandidateDedupeKey,
  videoCandidateDedupeKey,
  listCandidates,
} from '../src/content/video-candidates.js';

test('torrent candidate dedupe key prefers hash', () => {
  assert.equal(torrentCandidateDedupeKey({ hash: 'abc123' }), 'torrent:ABC123');
  assert.equal(
    torrentCandidateDedupeKey({ source: 'prowlarr', provider: 'rutracker', id: '42' }),
    'torrent:prowlarr:rutracker:42'
  );
});

test('video candidate dedupe key prefers video url', () => {
  assert.equal(
    videoCandidateDedupeKey({ videoUrl: 'https://Rutube.ru/video/1', pageUrl: 'https://rutube.ru/x' }),
    'video:https://rutube.ru/video/1'
  );
  assert.equal(
    videoCandidateDedupeKey({ pageUrl: 'https://example.com/page' }),
    'video:https://example.com/page'
  );
});

test('listCandidates purges expired rows and maps pending/approved', async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('DELETE FROM video_candidates')) return { rowCount: 0, rows: [] };
      return {
        rows: [
          {
            id: '7',
            source_type: 'torrent',
            status: 'pending',
            title: 'AI video',
            source_url: 'https://tracker.example/t/7',
            source_site: 'rutracker',
            video_url: '',
            torrent_url: 'https://tracker.example/dl/7',
            size_bytes: '1048576',
            seeders: 12,
            duration_seconds: null,
            query: 'ai',
            created_at: '2026-12-30T00:00:00Z',
            updated_at: '2026-12-30T00:00:00Z',
            expires_at: '2027-01-06T00:00:00Z',
          },
        ],
      };
    },
  };
  const list = await listCandidates(pool, 1);
  assert.ok(calls[0].sql.includes('DELETE FROM video_candidates'));
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 7);
  assert.equal(list[0].sourceUrl, 'https://tracker.example/t/7');
  assert.equal(list[0].sizeBytes, 1048576);
});
