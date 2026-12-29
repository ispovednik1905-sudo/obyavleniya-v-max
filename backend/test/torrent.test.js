import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildTorrentMagnet,
  isPathInside,
  parseSizeText,
  pickTorrentFile,
  resolveTorrentFilePath,
} from '../src/torrent-utils.js';
import {
  downloadTorrent,
  normalizeProwlarrResults,
  normalizeTorApiResults,
} from '../src/torrent-search.js';
import { ingestTorrent } from '../src/content/torrent-ingest.js';

test('pickTorrentFile prefers media and respects max size', () => {
  const files = [
    { name: 'readme.txt', size: 100, priority: 1 },
    { name: 'video.mp4', size: 500, priority: 1 },
    { name: 'huge.mkv', size: 2000, priority: 1 },
  ];
  const picked = pickTorrentFile(files, { maxBytes: 1000 });
  assert.equal(picked.name, 'video.mp4');
  assert.equal(pickTorrentFile(files, { maxBytes: 50 }), null);
});

test('torrent path helpers stay inside download directory', () => {
  assert.equal(isPathInside('/downloads', '/downloads/a.mp4'), true);
  assert.equal(isPathInside('/downloads', '/downloads/../secret.mp4'), false);
  assert.equal(isPathInside('/downloads', '/downloads'), false);
  assert.equal(
    resolveTorrentFilePath({
      contentPath: '/downloads/a.mp4',
      file: { name: 'a.mp4' },
      downloadDir: '/downloads',
    }),
    path.resolve('/downloads/a.mp4')
  );
  assert.equal(
    resolveTorrentFilePath({
      contentPath: '/downloads/pack',
      file: { name: 'video.mp4' },
      downloadDir: '/downloads',
    }),
    path.resolve('/downloads/pack/video.mp4')
  );
  assert.equal(
    resolveTorrentFilePath({
      contentPath: '/downloads/pack',
      file: { name: 'pack/video.mp4' },
      downloadDir: '/downloads',
    }),
    path.resolve('/downloads/pack/video.mp4')
  );
  assert.equal(
    resolveTorrentFilePath({
      contentPath: '/downloads/pack',
      file: { name: '../../secret.mp4' },
      downloadDir: '/downloads',
    }),
    ''
  );
  assert.equal(
    buildTorrentMagnet('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    'magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  );
  assert.equal(buildTorrentMagnet('ABC'), '');
});

test('torrent search normalizers return a common shape', () => {
  assert.equal(parseSizeText('5.95 \u0413\u0411'), Math.round(5.95 * 1024 ** 3));
  const torapi = normalizeTorApiResults({
    RuTracker: [
      { Name: 'Ролик', Id: '123', Size: '986.4 MB', Seeds: '7', Peers: '1', Type: 'Видео', Url: 'https://u' },
    ],
    RuTor: { Result: 'No matches were found for your title' },
  });
  assert.equal(torapi.length, 1);
  assert.equal(torapi[0].source, 'torapi');
  assert.equal(torapi[0].provider, 'rutracker');
  assert.equal(torapi[0].id, '123');
  assert.equal(torapi[0].seeders, 7);
  const prowlarr = normalizeProwlarrResults([
    {
      title: 'Clip 1080p.mp4',
      indexer: 'Test Indexer',
      indexerId: 2,
      guid: 'guid-1',
      size: 1024,
      seeders: 12,
      magnetUrl: 'magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12',
      categories: [{ name: 'Movies' }],
    },
  ]);
  assert.equal(prowlarr[0].source, 'prowlarr');
  assert.equal(prowlarr[0].provider, 'Test Indexer');
  assert.equal(prowlarr[0].hash, 'ABCDEF1234567890ABCDEF1234567890ABCDEF12');
  assert.equal(prowlarr[0].sizeBytes, 1024);
});

test('downloadTorrent sends magnet to qBittorrent', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (String(url).endsWith('/api/v2/auth/login')) {
      return {
        ok: true,
        status: 200,
        text: async () => 'Ok.',
        headers: { get: () => 'SID=abc; Path=/' },
      };
    }
    return { ok: true, status: 200, text: async () => 'Ok.' };
  };
  const env = {
    QBITTORRENT_URL: 'http://qb:8080',
    QBITTORRENT_USERNAME: 'admin',
    QBITTORRENT_PASSWORD: 'secret',
  };
  const result = await downloadTorrent(
    {
      magnet: 'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      title: 'Clip',
      source: 'torapi',
      provider: 'RuTracker',
      id: '1',
    },
    env,
    fetchImpl
  );
  assert.equal(result.ok, true);
  assert.equal(result.hash, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].options.body.get('urls'),
    'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  );
  assert.equal(calls[1].options.body.get('tags'), 'obyavleniya-max');
});

test('ingestTorrent validates path and returns metadata when channel is not set', async () => {
  const mediaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'torrent-ingest-'));
  try {
    const filePath = path.join(mediaDir, 'torrents', 'sample.mp4');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, Buffer.alloc(64, 1));
    const ctx = { storage: { mediaDirectory: mediaDir }, pool: { query: async () => ({ rows: [] }) } };
    const job = {
      data: {
        hash: 'abc123',
        name: 'Sample',
        fileName: 'sample.mp4',
        path: filePath,
        magnet: buildTorrentMagnet('abc123'),
      },
    };
    const result = await ingestTorrent(ctx, job, { TORRENT_MAX_BYTES: '1024' });
    assert.equal(result.queued, false);
    assert.equal(result.size, 64);
    await assert.rejects(
      () => ingestTorrent(ctx, { data: { ...job.data, path: path.join(mediaDir, '..', 'outside.mp4') } }),
      /outside_media/
    );
    await assert.rejects(
      () => ingestTorrent(ctx, job, { TORRENT_MAX_BYTES: '10' }),
      /too_large/
    );
    const pdfPath = path.join(mediaDir, 'torrents', 'document.pdf');
    await fs.writeFile(pdfPath, Buffer.from('%PDF-1.4'));
    await assert.rejects(
      () =>
        ingestTorrent(
          ctx,
          { data: { ...job.data, path: pdfPath, fileName: 'document.pdf' } },
          { TORRENT_MAX_BYTES: '1024' }
        ),
      /not_video/
    );
  } finally {
    await fs.rm(mediaDir, { recursive: true, force: true });
  }
});
