import test from 'node:test';
import assert from 'node:assert/strict';
import {
  downloadTorrent,
  resolveTorApiMagnet,
  searchTorrents,
} from '../src/torrent-search.js';

function jsonResponse(data) {
  return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) };
}

test('searchTorrents combines sources and reports one failed source', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/api/search/title/all')) {
      return jsonResponse({
        RuTracker: [{ Name: 'Видео', Id: '10', Size: '100 MB', Seeds: '5', Peers: '1', Type: 'Фильмы' }],
      });
    }
    return { ok: false, status: 503, text: async () => 'down' };
  };
  const result = await searchTorrents('тест', {
    env: { TORAPI_URL: 'http://torapi:8443', PROWLARR_URL: 'http://prowlarr:9696', PROWLARR_API_KEY: 'key' },
    fetchImpl,
  });
  assert.equal(result.sources.torapi, 'ok');
  assert.equal(result.sources.prowlarr, 'error');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].source, 'torapi');
  assert.equal(result.errors.length, 1);
});

test('searchTorrents reports missing Prowlarr API key without breaking TorAPI', async () => {
  const fetchImpl = async () =>
    jsonResponse({ RuTor: [{ Name: 'Клип', Id: '11', Size: '10 MB', Seeds: '2', Peers: '0' }] });
  const result = await searchTorrents('clip', {
    env: { TORAPI_URL: 'http://torapi:8443', PROWLARR_URL: 'http://prowlarr:9696' },
    fetchImpl,
  });
  assert.equal(result.results.length, 1);
  assert.match(result.errors.join(' '), /PROWLARR_API_KEY/);
});

test('resolveTorApiMagnet requests provider id and extracts magnet', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return jsonResponse([
      {
        Name: 'Clip',
        Magnet: 'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        Torrent: 'https://t/file',
      },
    ]);
  };
  const resolved = await resolveTorApiMagnet(
    { provider: 'RuTracker', id: '42' },
    { TORAPI_URL: 'http://torapi:8443' },
    fetchImpl
  );
  assert.equal(resolved.magnet, 'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.equal(resolved.hash, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  assert.match(calls[0], /\/api\/search\/id\/rutracker\?query=42$/);
});

test('downloadTorrent resolves TorAPI id then adds magnet to qBittorrent', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/api/search/id/rutracker')) {
      return jsonResponse([
        { Name: 'Clip', Magnet: 'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
      ]);
    }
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
  const result = await downloadTorrent(
    { source: 'torapi', provider: 'RuTracker', id: '42', title: 'Clip' },
    {
      TORAPI_URL: 'http://torapi:8443',
      QBITTORRENT_URL: 'http://qb:8080',
      QBITTORRENT_USERNAME: 'admin',
      QBITTORRENT_PASSWORD: 'secret',
    },
    fetchImpl
  );
  assert.equal(result.ok, true);
  assert.equal(result.usedMagnet, true);
  assert.equal(calls.length, 3);
  assert.equal(
    calls[2].options.body.get('urls'),
    'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  );
});

test('downloadTorrent rejects invalid magnets, unsafe URLs and oversized files', async () => {
  await assert.rejects(
    () => downloadTorrent({ magnet: 'magnet:?xt=urn:btih:123' }),
    /invalid_magnet_hash/
  );
  await assert.rejects(
    () =>
      downloadTorrent(
        { torrentUrl: 'http://127.0.0.1:3000/secret.torrent' },
        { PROWLARR_URL: 'http://prowlarr:9696' }
      ),
    /torrent_url_not_allowed/
  );
  await assert.rejects(
    () =>
      downloadTorrent(
        {
          magnet: 'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          sizeBytes: 300 * 1024 * 1024,
        },
        { TORRENT_MAX_BYTES: '262144000' }
      ),
    /torrent_exceeds_max_size/
  );
});

test('downloadTorrent rejects empty input and qBittorrent Fails response', async () => {
  await assert.rejects(() => downloadTorrent({}, {}, async () => jsonResponse({})), /magnet_or_torrent_url_required/);
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/api/v2/auth/login')) {
      return { ok: true, status: 200, text: async () => 'Ok.', headers: { get: () => 'SID=a' } };
    }
    return { ok: true, status: 200, text: async () => 'Fails.' };
  };
  await assert.rejects(
    () =>
      downloadTorrent(
        { magnet: 'magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
        { QBITTORRENT_URL: 'http://qb:8080', QBITTORRENT_USERNAME: 'admin', QBITTORRENT_PASSWORD: 'x' },
        fetchImpl
      ),
    /qBittorrent add failed/
  );
});
