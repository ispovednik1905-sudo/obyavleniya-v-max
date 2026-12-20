const VK_AUTHORIZE_URL = 'https://oauth.vk.com/authorize';
const VK_TOKEN_URL = 'https://oauth.vk.com/access_token';
const VK_OAUTH_SCOPE = 'wall,photos,groups,offline';

export function resolveVkRedirectUri(config) {
  if (config.vkRedirectUri) return config.vkRedirectUri;
  if (!config.miniAppUrl) return '';
  return `${String(config.miniAppUrl).replace(/\/+$/, '')}/api/admin/vk/oauth/callback`;
}

export function isVkOAuthConfigured(config) {
  return Boolean(config.vkClientId && config.vkClientSecret && resolveVkRedirectUri(config));
}

export function buildVkAuthorizeUrl(config, state) {
  const url = new URL(VK_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.vkClientId);
  url.searchParams.set('redirect_uri', resolveVkRedirectUri(config));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', VK_OAUTH_SCOPE);
  url.searchParams.set('state', state);
  url.searchParams.set('display', 'page');
  url.searchParams.set('v', config.vkApiVersion || '5.199');
  return url.toString();
}

export async function exchangeVkCode(config, code, fetchImpl = fetch) {
  const body = new URLSearchParams({
    client_id: config.vkClientId,
    client_secret: config.vkClientSecret,
    redirect_uri: resolveVkRedirectUri(config),
    code,
  });
  const response = await fetchImpl(VK_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    const error = new Error(
      data?.error_description || data?.error || `VK OAuth exchange failed: ${response.status}`
    );
    error.status = response.status;
    error.vkError = data?.error;
    throw error;
  }
  return {
    accessToken: data.access_token,
    userId: data.user_id === undefined ? '' : String(data.user_id),
    expiresIn: Number(data.expires_in) || 0,
  };
}

export async function listVkAdminCommunities(config, accessToken, fetchImpl = fetch) {
  const body = new URLSearchParams({
    access_token: accessToken,
    v: config.vkApiVersion || '5.199',
    filter: 'admin',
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
