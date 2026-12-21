import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildVkAuthorizeUrl,
  createPkcePair,
  exchangeVkCode,
  listVkAdminCommunities,
  refreshVkIdToken,
  resolveVkRedirectUri,
} from '../src/vk-oauth.js';

const config = {
  vkClientId: '12345',
  vkClientSecret: 'secret',
  vkServiceKey: 'service-key',
  miniAppUrl: 'https://app.example/',
  vkApiVersion: '5.199',
  vkApiUrl: 'https://vk.example/method',
};

test('PKCE pair produces an S256 challenge for the verifier', () => {
  const { verifier, challenge } = createPkcePair();
  assert.ok(verifier.length >= 43);
  assert.match(verifier, /^[A-Za-z0-9_-]+$/);
  const expected = crypto.createHash('sha256').update(verifier).digest('base64url');
  assert.equal(challenge, expected);
});

test('VK ID authorize URL includes client, redirect, PKCE, scope and state', () => {
  const url = new URL(
    buildVkAuthorizeUrl(config, { state: 'state-1', codeChallenge: 'challenge-1' })
  );
  assert.equal(url.origin, 'https://id.vk.ru');
  assert.equal(url.pathname, '/authorize');
  assert.equal(url.searchParams.get('client_id'), '12345');
  assert.equal(
    url.searchParams.get('redirect_uri'),
    'https://app.example/api/admin/vk/oauth/callback'
  );
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), 'state-1');
  assert.equal(url.searchParams.get('code_challenge'), 'challenge-1');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'wall photos groups');
});

test('explicit VK_REDIRECT_URI overrides the derived URL', () => {
  assert.equal(
    resolveVkRedirectUri({ ...config, vkRedirectUri: 'https://custom.example/cb' }),
    'https://custom.example/cb'
  );
});

test('exchangeVkCode posts PKCE fields and returns VK ID tokens', async () => {
  let sent;
  const fetchImpl = async (url, options) => {
    sent = { url: String(url), options };
    return new Response(
      JSON.stringify({
        access_token: 'vk-token',
        refresh_token: 'vk-refresh',
        user_id: 42,
        expires_in: 3600,
      }),
      { status: 200 }
    );
  };
  const result = await exchangeVkCode(
    config,
    { code: 'code-1', codeVerifier: 'verifier-1', deviceId: 'device-1', state: 'state-1' },
    fetchImpl
  );
  assert.equal(result.accessToken, 'vk-token');
  assert.equal(result.refreshToken, 'vk-refresh');
  assert.equal(result.userId, '42');
  assert.equal(result.expiresIn, 3600);
  assert.equal(sent.url, 'https://id.vk.ru/oauth2/auth');
  const body = new URLSearchParams(sent.options.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'code-1');
  assert.equal(body.get('code_verifier'), 'verifier-1');
  assert.equal(body.get('device_id'), 'device-1');
  assert.equal(body.get('state'), 'state-1');
  assert.equal(body.get('client_id'), '12345');
  assert.equal(body.get('service_token'), 'service-key');
  assert.equal(body.get('redirect_uri'), 'https://app.example/api/admin/vk/oauth/callback');
});

test('exchangeVkCode rejects a VK ID error response', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Code expired' }), {
      status: 200,
    });
  await assert.rejects(
    exchangeVkCode(
      config,
      { code: 'bad', codeVerifier: 'v', deviceId: 'd', state: 's' },
      fetchImpl
    ),
    /Code expired/
  );
});

test('refreshVkIdToken exchanges a refresh token for a new pair', async () => {
  let sent;
  const fetchImpl = async (url, options) => {
    sent = { url: String(url), options };
    return new Response(
      JSON.stringify({
        access_token: 'new-token',
        refresh_token: 'new-refresh',
        user_id: 42,
        expires_in: 3600,
      }),
      { status: 200 }
    );
  };
  const result = await refreshVkIdToken(
    config,
    { refreshToken: 'old-refresh', deviceId: 'device-1' },
    fetchImpl
  );
  assert.equal(result.accessToken, 'new-token');
  assert.equal(result.refreshToken, 'new-refresh');
  assert.equal(sent.url, 'https://id.vk.ru/oauth2/auth');
  const body = new URLSearchParams(sent.options.body);
  assert.equal(body.get('grant_type'), 'refresh_token');
  assert.equal(body.get('refresh_token'), 'old-refresh');
  assert.equal(body.get('client_id'), '12345');
  assert.equal(body.get('device_id'), 'device-1');
  assert.equal(body.get('service_token'), 'service-key');
});

test('listVkAdminCommunities requests administered groups and maps them', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    assert.match(String(url), /\/groups\.get$/);
    requestBody = new URLSearchParams(options.body);
    return new Response(
      JSON.stringify({
        response: {
          count: 1,
          items: [{ id: 555, name: 'Красноярск', photo_200: 'https://vk.example/p.jpg', members_count: 10 }],
        },
      }),
      { status: 200 }
    );
  };
  const communities = await listVkAdminCommunities(config, 'vk-token', fetchImpl);
  assert.equal(requestBody.get('filter'), 'editor');
  assert.equal(requestBody.get('access_token'), 'vk-token');
  assert.deepEqual(communities, [
    { id: 555, name: 'Красноярск', photo: 'https://vk.example/p.jpg', members: 10 },
  ]);
});

test('listVkAdminCommunities rejects VK API errors', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ error: { error_code: 5, error_msg: 'User authorization failed' } }), {
      status: 200,
    });
  await assert.rejects(listVkAdminCommunities(config, 'bad', fetchImpl), /User authorization failed/);
});
