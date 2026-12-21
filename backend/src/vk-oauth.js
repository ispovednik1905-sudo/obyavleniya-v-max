import crypto from 'node:crypto';

const VK_ID_AUTHORIZE_URL = 'https://id.vk.ru/authorize';
const VK_ID_TOKEN_URL = 'https://id.vk.ru/oauth2/auth';
const VK_OAUTH_SCOPE = 'wall photos groups';

export function resolveVkRedirectUri(config) {
  if (config.vkRedirectUri) return config.vkRedirectUri;
  if (!config.miniAppUrl) return '';
  return `${String(config.miniAppUrl).replace(/\/+$/, '')}/api/admin/vk/oauth/callback`;
}

export function isVkOAuthConfigured(config) {
  return Boolean(config.vkClientId && resolveVkRedirectUri(config));
}

export function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function buildVkAuthorizeUrl(config, { state, codeChallenge }) {
  const url = new URL(VK_ID_AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.vkClientId);
  url.searchParams.set('redirect_uri', resolveVkRedirectUri(config));
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('scope', VK_OAUTH_SCOPE);
  url.searchParams.set('scheme', 'light');
  return url.toString();
}

function parseTokenResponse(data, fallbackRefreshToken = '') {
  const expiresIn = Number(data?.expires_in) > 0 ? Number(data.expires_in) : 3600;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || fallbackRefreshToken || '',
    userId: data.user_id === undefined || data.user_id === null ? '' : String(data.user_id),
    expiresIn,
    expiresAt: new Date(Date.now() + expiresIn * 1000),
  };
}

export async function exchangeVkCode(
  config,
  { code, codeVerifier, deviceId, state },
  fetchImpl = fetch
) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
    redirect_uri: resolveVkRedirectUri(config),
    code,
    client_id: config.vkClientId,
    device_id: deviceId,
    state: state || '',
  });
  if (config.vkServiceKey) body.set('service_token', config.vkServiceKey);
  const response = await fetchImpl(VK_ID_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error || !data?.access_token) {
    const error = new Error(
      data?.error_description || data?.error || `VK ID token exchange failed: ${response.status}`
    );
    error.status = response.status;
    error.vkError = data?.error;
    throw error;
  }
  return parseTokenResponse(data);
}

export async function refreshVkIdToken(config, { refreshToken, deviceId }, fetchImpl = fetch) {
  if (!refreshToken) throw new Error('Refresh token is required');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: config.vkClientId,
    device_id: deviceId || '',
    state: crypto.randomBytes(24).toString('hex'),
  });
  if (config.vkServiceKey) body.set('service_token', config.vkServiceKey);
  const response = await fetchImpl(VK_ID_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error || !data?.access_token) {
    const error = new Error(
      data?.error_description || data?.error || `VK ID token refresh failed: ${response.status}`
    );
    error.status = response.status;
    error.vkError = data?.error;
    throw error;
  }
  return parseTokenResponse(data, refreshToken);
}

export async function listVkAdminCommunities(config, accessToken, fetchImpl = fetch) {
  const body = new URLSearchParams({
    access_token: accessToken,
    v: config.vkApiVersion || '5.199',
    filter: 'editor',
    extended: '1',
    fields: 'photo_200,members_count',
    count: '1000',
  });
  const apiUrl = config.vkApiUrl || 'https://api.vk.com/method';
  const response = await fetchImpl(`${apiUrl}/groups.get`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const error = new Error(
      data?.error?.error_msg || `VK groups.get failed: ${response.status}`
    );
    error.status = response.status;
    error.vkError = data?.error?.error_code;
    throw error;
  }
  const items = Array.isArray(data?.response?.items) ? data.response.items : [];
  return items
    .map((item) => ({
      id: Number(item.id),
      name: String(item.name || `VK ${item.id}`).slice(0, 200),
      photo: typeof item.photo_200 === 'string' ? item.photo_200 : null,
      members: Number(item.members_count) || 0,
    }))
    .filter((item) => Number.isSafeInteger(item.id) && item.id > 0);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
