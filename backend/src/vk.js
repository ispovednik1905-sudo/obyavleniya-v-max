import { waitForTargetRateLimit } from './rate-limiter.js';
import { vkDailyLimitSeconds } from './quiet-hours.js';

const VK_IMAGE_HOSTS = ['vk.com', 'vkuserphoto.ru', 'userapi.com'];
export const VK_IMAGE_BYTES_LIMIT = 10 * 1024 * 1024;

export function createVkClient({
  apiUrl = 'https://api.vk.com/method',
  apiVersion = '5.199',
  fetchImpl = fetch,
  waitForRateLimit = waitForTargetRateLimit,
} = {}) {
  async function call(method, params, token, { rateLimitKey = 'global', skipRateLimit = false } = {}) {
    if (!token) throw new Error('VK access token is required');
    if (!skipRateLimit) await waitForRateLimit('vk', rateLimitKey);
    const body = new URLSearchParams({
      ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
      access_token: token,
      v: apiVersion,
    });
    const response = await fetchImpl(`${apiUrl}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!response.ok) {
      const error = new Error(`VK ${method} HTTP error: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const result = await response.json();
    if (result.error) {
      const code = Number(result.error.error_code) || 0;
      const error = new Error(`VK ${method} error ${code}: ${result.error.error_msg}`);
      error.vkCode = code;
      if (code === 214) {
        error.status = 429;
        error.dailyLimit = true;
        error.retryAfter = vkDailyLimitSeconds();
      } else {
        error.status = code === 5 || code === 27 ? 403 : code === 6 ? 429 : 400;
      }
      throw error;
    }
    return result.response;
  }

  async function uploadWallPhoto(
    buffer,
    mimeType,
    filename,
    groupId,
    token,
    options = {}
  ) {
    const { attempts = 6, retryDelayMs = 1000 } = options;
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const server = await call('photos.getWallUploadServer', { group_id: groupId }, token, {
          rateLimitKey: groupId,
        });
        if (!server?.upload_url) throw new Error('VK returned no wall photo upload URL');

        const form = new FormData();
        form.append('photo', new Blob([buffer], { type: mimeType }), filename);
        const uploadedResponse = await fetchImpl(server.upload_url, {
          method: 'POST',
          body: form,
        });
        if (!uploadedResponse.ok) {
          const error = new Error(`VK photo upload failed: ${uploadedResponse.status}`);
          error.status = uploadedResponse.status;
          error.uploadRetryable =
            uploadedResponse.status === 404 ||
            uploadedResponse.status === 405 ||
            uploadedResponse.status === 408 ||
            uploadedResponse.status === 429 ||
            uploadedResponse.status >= 500;
          throw error;
        }
        const uploaded = await uploadedResponse.json().catch(() => ({}));
        if (!uploaded.server || !uploaded.photo || !uploaded.hash) {
          const error = new Error('VK photo upload returned incomplete data');
          error.uploadRetryable = true;
          throw error;
        }

        const saved = await call(
          'photos.saveWallPhoto',
          {
            group_id: groupId,
            server: uploaded.server,
            photo: uploaded.photo,
            hash: uploaded.hash,
          },
          token,
          { rateLimitKey: groupId }
        );
        const photo = saved?.[0];
        if (!photo?.owner_id || !photo?.id) throw new Error('VK did not save uploaded wall photo');
        return `photo${photo.owner_id}_${photo.id}`;
      } catch (error) {
        lastError = error;
        const status = Number(error?.status) || 0;
        const retryable =
          error?.uploadRetryable === true ||
          status === 0 ||
          status === 404 ||
          status === 405 ||
          status === 408 ||
          status === 429 ||
          status >= 500;
        if (attempt >= attempts || !retryable) throw error;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }
    throw lastError || new Error('VK wall photo upload failed');
  }

  function isAllowedImageUrl(rawUrl) {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return false;
    }
    return (
      url.protocol === 'https:' &&
      VK_IMAGE_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
    );
  }

  async function downloadImage(rawUrl) {
    if (!isAllowedImageUrl(rawUrl)) throw new Error('VK image URL host is not allowed');
    const response = await fetchImpl(rawUrl, { redirect: 'error' });
    if (!response.ok) {
      const error = new Error(`VK image download failed: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const mimeType = response.headers.get('content-type')?.split(';')[0] || '';
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)) {
      throw new Error('VK attachment is not a supported image');
    }
    const length = Number(response.headers.get('content-length') || 0);
    if (length > VK_IMAGE_BYTES_LIMIT) throw new Error('VK image exceeds 10 MB limit');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > VK_IMAGE_BYTES_LIMIT) throw new Error('VK image exceeds 10 MB limit');
    return { buffer, mimeType };
  }

  return { call, uploadWallPhoto, downloadImage, isAllowedImageUrl };
}

export { VK_IMAGE_HOSTS };