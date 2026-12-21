import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVkAuthorizeUrl,
  exchangeVkCode,
  listVkAdminCommunities,
  resolveVkRedirectUri,
} from '../src/vk-oauth.js';

const config = {
  vkClientId: '12345',
  vkClientSecret: 'secret',
  miniAppUrl: 'https://app.example/',
  vkApiVersion: '5.199',
  vkApiUrl: 'https://vk.example/method',
};

test('VK authorize URL includes client, redirect, scope and state', () => {
  const url = new URL(buildVkAuthorizeUrl(config, 'state-1'));
  assert.equal(url.hostname, 'oauth.vk.com');
  assert.equal(url.searchParams.get('client_id'), '12345');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://app.example/api/admin/vk/oauth/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('state'), 'state-1');
  assert.match(url.searchParams.get('scope'), /wall/);
  assert.match(url.searchParams.get('scope'), /photos/);
  assert.match(url.searchParams.get('scope'), /groups/);
  assert.doesNotMatch(url.searchParams.get('scope'), /offline/);
});

test('explicit VK_REDIRECT_URI overrides the derived URL', () => {
  assert.equal(
    resolveVkRedirectUri({ ...config, vkRedirectUri: 'https://custom.example/cb' }),
    'https://custom.example/cb'
  );
});

test('exchangeVkCode posts the code and returns the token', async () => {
  let sent;
  const fetchImpl = async (url, options) => {
    sent = { url: String(url), options };
    return new Response(JSON.stringify({ access_token: 'vk-token', user_id: 42, expires_in: 0 }), {
      status: 200,
    });
  };
  const result = await exchangeVkCode(config, 'code-1', fetchImpl);
  assert.equal(result.accessToken, 'vk-token');
  assert.equal(result.userId, '42');
  assert.equal(sent.url, 'https://oauth.vk.com/access_token');
  const body = new URLSearchParams(sent.options.body);
  assert.equal(body.get('code'), 'code-1');
  assert.equal(body.get('client_id'), '12345');
  assert.equal(body.get('redirect_uri'), 'https://app.example/api/admin/vk/oauth/callback');
});

test('exchangeVkCode rejects an OAuth error response', async () => {
  const fetchImpl = async () =>
    new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Code expired' }), {
      status: 200,
    });
  await assert.rejects(exchangeVkCode(config, 'bad', fetchImpl), /Code expired/);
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
  assert.equal(requestBody.get('filter'), 'admin');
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