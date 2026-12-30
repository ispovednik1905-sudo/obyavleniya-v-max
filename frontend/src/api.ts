import {
  DEMO_CATEGORIES,
  DEMO_PUBLIC_CONFIG,
  DEMO_SELLER,
  demoCreateListing,
  readDemoListings,
  writeDemoListings,
} from './demo';
import type {
  AdChannel,
  AdPublication,
  AdSchedule,
  AdTemplate,
  Advertiser,
  AdminAction,
  AdminCategory,
  AdminMe,
  AdminUser,
  Category,
  ContentChannel,
  ContentNotification,
  ContentPost,
  ContentPostDetail,
  ContentProviderCheck,
  ContentProviderInfo,
  Listing,
  ListingDetail,
  ListingStatus,
  MaxChat,
  ModerationRule,
  PaginatedListings,
  PublicConfig,
  RecurringPost,
  SyncLog,
  SyncRule,
  VkGroup,
} from './types';

export type CreateListingInput = {
  title: string;
  description: string;
  price: number | null;
  categoryCode: string;
  subcategoryCode: string | null;
  phone: string;
  phoneConsent: true;
  privacyVersion: string;
  clientRequestId: string;
  imageAssetIds: string[];
};

export class ApiError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

const API = import.meta.env.VITE_API_URL || '/api';
export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

export function initDataHeaders(): Record<string, string> {
  const initData = window.WebApp?.initData || '';
  return initData ? { 'X-Max-Init-Data': initData } : {};
}

function isAbortError(cause: unknown): boolean {
  return (cause as { name?: string } | null)?.name === 'AbortError';
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, options);
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError('network', 'Network request failed');
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(body?.code || 'server.error', body?.message || `HTTP ${response.status}`);
  }
  return body as T;
}

export function newClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

export async function getPublicConfig(): Promise<PublicConfig> {
  if (DEMO_MODE) return DEMO_PUBLIC_CONFIG;
  return request<PublicConfig>('/public-config');
}

export async function getCategories(): Promise<Category[]> {
  if (DEMO_MODE) return DEMO_CATEGORIES;
  return request<Category[]>('/categories');
}

export type ListingQuery = {
  page?: number;
  limit?: number;
  categoryCode?: string;
  subcategoryCode?: string;
  search?: string;
  minPrice?: number;
  maxPrice?: number;
};

export async function getListings(query: ListingQuery, signal?: AbortSignal): Promise<PaginatedListings> {
  if (DEMO_MODE) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const search = query.search?.toLocaleLowerCase('ru');
    const minPrice = query.minPrice ?? 0;
    const maxPrice = query.maxPrice ?? Number.POSITIVE_INFINITY;
    const filtered = readDemoListings().filter((listing) => {
      const price = listing.price ?? 0;
      return (
        (!query.categoryCode || listing.category.code === query.categoryCode) &&
        (!query.subcategoryCode || listing.subcategory?.code === query.subcategoryCode) &&
        (!search || `${listing.title} ${listing.description}`.toLocaleLowerCase('ru').includes(search)) &&
        (listing.price === null || (price >= minPrice && price <= maxPrice))
      );
    });
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    return {
      listings: filtered.slice((page - 1) * limit, page * limit),
      page,
      limit,
      total: filtered.length,
    };
  }
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.limit) params.set('limit', String(query.limit));
  if (query.categoryCode) params.set('categoryCode', query.categoryCode);
  if (query.subcategoryCode) params.set('subcategoryCode', query.subcategoryCode);
  if (query.search) params.set('search', query.search);
  if (query.minPrice !== undefined) params.set('minPrice', String(query.minPrice));
  if (query.maxPrice !== undefined) params.set('maxPrice', String(query.maxPrice));
  return request<PaginatedListings>(`/listings?${params.toString()}`, { signal });
}

export async function getListing(id: number): Promise<ListingDetail> {
  if (DEMO_MODE) {
    const listing = readDemoListings().find((item) => item.id === id);
    if (!listing) throw new ApiError('listing.not_found', 'Listing not found');
    return listing;
  }
  return request<ListingDetail>(`/listings/${id}`, { headers: initDataHeaders() });
}

export async function getListingStatus(id: number): Promise<ListingStatus> {
  if (DEMO_MODE) {
    return {
      id,
      status: 'published',
      moderation_status: 'approved',
      moderation_reason: null,
      published: true,
      scheduled_publish_at: null,
    };
  }
  return request<ListingStatus>(`/listings/${id}/status`, { headers: initDataHeaders() });
}

export async function getSeller(userId: string): Promise<{
  seller: { id: string; username: string; first_name: string; photo_url: string | null };
  listings: Listing[];
  is_owner: boolean;
}> {
  if (DEMO_MODE) {
    const listings = readDemoListings().filter((listing) => listing.seller.id === userId);
    if (!listings.length && userId !== DEMO_SELLER.id) {
      throw new ApiError('seller.not_found', 'Seller not found');
    }
    return {
      seller: listings[0]?.seller || DEMO_SELLER,
      listings,
      is_owner: userId === DEMO_SELLER.id,
    };
  }
  return request(`/sellers/${encodeURIComponent(userId)}`, { headers: initDataHeaders() });
}

export async function uploadFile(file: File): Promise<{ assetId: string }> {
  if (DEMO_MODE) return { assetId: `demo-${Date.now()}` };
  const form = new FormData();
  form.append('file', file);
  return request<{ assetId: string }>('/upload', {
    method: 'POST',
    headers: initDataHeaders(),
    body: form,
  });
}

export async function createListing(input: CreateListingInput): Promise<{ id: number; status: string }> {
  if (DEMO_MODE) {
    const listing = demoCreateListing(input);
    return { id: listing.id, status: listing.status };
  }
  return request<{ id: number; status: string }>('/listings', {
    method: 'POST',
    headers: { ...initDataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export async function deleteListing(listingId: number): Promise<void> {
  if (DEMO_MODE) {
    writeDemoListings(readDemoListings().filter((item) => item.id !== listingId));
    return;
  }
  await request<void>(`/listings/${listingId}`, { method: 'DELETE', headers: initDataHeaders() });
}

export async function markListingSold(listingId: number): Promise<Listing> {
  if (DEMO_MODE) {
    const listings = readDemoListings();
    const updated = listings.map((listing) =>
      listing.id === listingId ? { ...listing, is_sold: true } : listing
    );
    const listing = updated.find((item) => item.id === listingId);
    if (!listing) throw new ApiError('listing.not_found', 'Listing not found');
    writeDemoListings(updated);
    return listing;
  }
  const result = await request<{ listing: Listing }>(`/listings/${listingId}/sold`, {
    method: 'PATCH',
    headers: initDataHeaders(),
  });
  return result.listing;
}

export async function adminRequest<T>(
  token: string | null,
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (DEMO_MODE) throw new ApiError('demo.unsupported', 'Admin is not available in demo');
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(token ? { Authorization: `Bearer ${token}` } : initDataHeaders()),
    ...(options.body && !isFormData ? { 'Content-Type': 'application/json' } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };
  return request<T>(path, { ...options, headers });
}

export async function getAdminMe(token: string | null = null): Promise<AdminMe | null> {
  if (DEMO_MODE) return { role: null, maxUserId: '42', via: 'initData' };
  try {
    return await adminRequest<AdminMe>(token, '/admin/me');
  } catch (error) {
    if (error instanceof ApiError && ['auth.invalid', 'auth.missing', 'auth.expired'].includes(error.code)) {
      return null;
    }
    throw error;
  }
}

export async function getContentChannels(
  token: string | null
): Promise<{ channels: ContentChannel[]; provider: ContentProviderInfo }> {
  return adminRequest(token, '/admin/content/channels');
}

export async function createContentChannel(
  token: string | null,
  body: { title: string; maxChatId: string; link?: string }
): Promise<{ channel: ContentChannel }> {
  return adminRequest(token, '/admin/content/channels', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateContentChannel(
  token: string | null,
  channelId: number,
  patch: Record<string, unknown>
): Promise<{ channel: ContentChannel }> {
  return adminRequest(token, `/admin/content/channels/${channelId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteContentChannel(
  token: string | null,
  channelId: number
): Promise<{ ok: boolean }> {
  return adminRequest(token, `/admin/content/channels/${channelId}`, { method: 'DELETE' });
}

export async function testContentVideoSearch(
  token: string | null,
  body: {
    channelId: number;
    query: string;
    mode?: 'all' | 'plusvibe' | 'web' | 'sites';
    sites?: string;
    whitelistOnly?: boolean;
    whitelistSources?: string;
    results?: number;
  }
): Promise<{
  queries: string[];
  pages: number;
  candidates: {
    pageUrl: string;
    videoUrl: string;
    site: string;
    author: string;
    title: string;
    snippet: string;
    attributionRequired: boolean;
    license: string;
  }[];
  errors: { url: string; error: string }[];
}> {
  return adminRequest(token, '/admin/content/video/test', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function analyzeContentVideo(
  token: string | null,
  body: { channelId: number; url: string }
): Promise<Record<string, unknown>> {
  return adminRequest(token, '/admin/content/video/analyze', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function assignContentVideo(
  token: string | null,
  postId: number,
  videoQueueId: number
): Promise<{ queued: true; videoQueueId: number; title: string }> {
  return adminRequest(token, `/admin/content/posts/${postId}/assign-video`, {
    method: 'POST',
    body: JSON.stringify({ videoQueueId }),
  });
}

export async function searchContentVideoQueue(
  token: string | null,
  channelId: number
): Promise<Record<string, unknown>> {
  return adminRequest(token, '/admin/content/video/queue/search', {
    method: 'POST',
    body: JSON.stringify({ channelId }),
  });
}

export type ContentVideoStatusItem = {
  id: number;
  status: string;
  postId: number | null;
  post: {
    id: number;
    topic: string;
    publishAt: string | null;
    status: string;
  } | null;
  slot: {
    id: number;
    topic: string;
    publishAt: string | null;
  } | null;
  previewUrl: string | null;
  previewExpiresAt: string | null;
  sourceSite: string;
  sourceUrl: string;
  title: string;
  durationSeconds: number | null;
  mediaMime: string | null;
  compression: {
    size?: number;
    codec?: string;
    height?: number;
    passes?: number;
    attempts?: number;
    durationMs?: number;
  } | null;
  error: string | null;
  updatedAt: string;
};

export type ContentVideoStatusPost = {
  id: number;
  status: string;
  topic: string;
  title: string;
  publishAt: string | null;
  hasVideo: boolean;
  hasMedia: boolean;
  mediaMime: string | null;
  fallback: boolean;
  fallbackReason: string | null;
  error: string | null;
  retryAt: string | null;
  uploadProgress: number;
  uploadStage: string;
};

export type ContentVideoStatus = {
  channelId: number;
  settings: {
    videoPostsPerDay: number;
    videoDownloadMode: string;
    videoMaxSeconds: number;
    videoTranscribeSeconds: number;
    videoMaxHeight: number;
    videoQueueTarget: number;
  };
  counts: {
    ready: number;
    assigned: number;
    failed: number;
    target: number;
  };
  queue: ContentVideoStatusItem[];
  posts: ContentVideoStatusPost[];
};

export async function getContentVideoStatus(
  token: string | null,
  channelId: number
): Promise<ContentVideoStatus> {
  const params = new URLSearchParams({ channelId: String(channelId) });
  return adminRequest(token, `/admin/content/video/status?${params.toString()}`);
}

export type ContentVideoCandidate = {
  id: number;
  sourceType: string;
  status: string;
  title: string;
  sourceUrl: string;
  sourceSite: string;
  sizeBytes: number | null;
  seeders: number | null;
  durationSeconds: number | null;
  query: string;
  createdAt: string;
  expiresAt: string;
};

export async function getContentVideoCandidates(
  token: string | null,
  channelId: number
): Promise<{ candidates: ContentVideoCandidate[] }> {
  const params = new URLSearchParams({ channelId: String(channelId) });
  return adminRequest(token, `/admin/content/video/candidates?${params.toString()}`);
}

export async function approveContentVideoCandidate(
  token: string | null,
  channelId: number,
  candidateId: number
): Promise<{ ok: true }> {
  return adminRequest(token, `/admin/content/video/candidates/${candidateId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ channelId }),
  });
}

export async function rejectContentVideoCandidate(
  token: string | null,
  channelId: number,
  candidateId: number
): Promise<{ ok: true }> {
  return adminRequest(token, `/admin/content/video/candidates/${candidateId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ channelId }),
  });
}

export async function deleteContentVideoQueueItem(
  token: string | null,
  videoId: number
): Promise<{ ok: true }> {
  return adminRequest(token, `/admin/content/video/${videoId}`, { method: 'DELETE' });
}

export type TorrentSearchResult = {
  source: string;
  provider: string;
  id: string;
  title: string;
  sizeBytes: number;
  sizeText?: string;
  seeders: number;
  leechers: number;
  date: string;
  category: string;
  magnet: string;
  torrentUrl: string;
  downloadUrl?: string;
  detailsUrl: string;
  hash: string;
  preferred: boolean;
};

export type TorrentSearchResponse = {
  query: string;
  results: TorrentSearchResult[];
  errors: string[];
  sources: {
    torapi: 'ok' | 'error';
    prowlarr: 'ok' | 'error';
  };
};

export async function searchAdminTorrents(
  token: string | null,
  query: string,
  limit = 20
): Promise<TorrentSearchResponse> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });
  return adminRequest(token, `/admin/content/torrents/search?${params.toString()}`);
}

export async function downloadAdminTorrent(
  token: string | null,
  body: {
    source: string;
    provider: string;
    id: string;
    title: string;
    sizeBytes?: number;
    magnet?: string;
    torrentUrl?: string;
  }
): Promise<{
  ok: true;
  title: string;
  source: string;
  provider: string;
  id: string;
  usedMagnet: boolean;
  hash: string;
}> {
  return adminRequest(token, '/admin/content/torrents/download', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function checkContentProvider(
  token: string | null,
  channelId: number
): Promise<ContentProviderCheck> {
  return adminRequest(token, `/admin/content/channels/${channelId}/check-provider`, {
    method: 'POST',
  });
}

export async function getContentPosts(
  token: string | null,
  channelId: number,
  month?: string
): Promise<{ posts: ContentPost[]; month: string }> {
  const params = new URLSearchParams({ channelId: String(channelId) });
  if (month) params.set('month', month);
  return adminRequest(token, `/admin/content/posts?${params.toString()}`);
}

export async function getContentPost(
  token: string | null,
  postId: number
): Promise<{ post: ContentPostDetail }> {
  return adminRequest(token, `/admin/content/posts/${postId}`);
}

export async function updateContentPost(
  token: string | null,
  postId: number,
  patch: { topic?: string; title?: string; text?: string; ctype?: string }
): Promise<{ post: ContentPost; republishQueued: boolean }> {
  return adminRequest(token, `/admin/content/posts/${postId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function regenerateContentPost(
  token: string | null,
  postId: number
): Promise<{ queued: boolean; republish?: boolean }> {
  return adminRequest(token, `/admin/content/posts/${postId}/regenerate`, {
    method: 'POST',
  });
}

export async function regenerateContentImage(
  token: string | null,
  postId: number
): Promise<{ queued: boolean }> {
  return adminRequest(token, `/admin/content/posts/${postId}/regenerate-image`, {
    method: 'POST',
  });
}

export async function publishContentPost(
  token: string | null,
  postId: number
): Promise<{ queued: boolean; republish?: boolean }> {
  return adminRequest(token, `/admin/content/posts/${postId}/publish`, {
    method: 'POST',
  });
}

export async function deleteContentPost(
  token: string | null,
  postId: number
): Promise<{ ok: boolean }> {
  return adminRequest(token, `/admin/content/posts/${postId}`, { method: 'DELETE' });
}

export async function uploadContentScreenshot(
  token: string | null,
  postId: number,
  file: File
): Promise<{ post: ContentPost; republishQueued: boolean }> {
  const form = new FormData();
  form.append('file', file);
  return adminRequest(token, `/admin/content/posts/${postId}/screenshot`, {
    method: 'POST',
    body: form,
  });
}

export async function createContentPlan(
  token: string | null,
  channelId: number,
  month: string
): Promise<{ queued: boolean; channelId: number; month: string }> {
  return adminRequest(token, '/admin/content/plan', {
    method: 'POST',
    body: JSON.stringify({ channelId, month }),
  });
}

export async function getContentNotifications(
  token: string | null,
  channelId?: number
): Promise<{ notifications: ContentNotification[]; unreadCount: number }> {
  const params = new URLSearchParams();
  if (channelId) params.set('channelId', String(channelId));
  const suffix = params.toString();
  return adminRequest(token, `/admin/content/notifications${suffix ? `?${suffix}` : ''}`);
}

export async function markContentNotificationsRead(
  token: string | null,
  body: { channelId?: number; ids?: number[]; all?: boolean }
): Promise<{ ok: boolean }> {
  return adminRequest(token, '/admin/content/notifications/read', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function getRecurringPosts(
  token: string | null
): Promise<{ posts: RecurringPost[] }> {
  return adminRequest(token, '/admin/content/recurring');
}

export async function createRecurringPost(
  token: string | null,
  body: {
    title?: string;
    text?: string;
    sourceUrl?: string;
    maxChatId: string;
    timezone?: string;
    slots?: { day: number; time: string }[];
    enabled?: boolean;
  }
): Promise<{ post: RecurringPost }> {
  return adminRequest(token, '/admin/content/recurring', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateRecurringPost(
  token: string | null,
  id: number,
  patch: Record<string, unknown>
): Promise<{ post: RecurringPost }> {
  return adminRequest(token, `/admin/content/recurring/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteRecurringPost(
  token: string | null,
  id: number
): Promise<{ ok: boolean }> {
  return adminRequest(token, `/admin/content/recurring/${id}`, { method: 'DELETE' });
}

export async function runRecurringPost(
  token: string | null,
  id: number
): Promise<{ ok: boolean; mid: string }> {
  return adminRequest(token, `/admin/content/recurring/${id}/run`, { method: 'POST' });
}

export async function refreshRecurringPost(
  token: string | null,
  id: number
): Promise<{ post: RecurringPost }> {
  return adminRequest(token, `/admin/content/recurring/${id}/refresh`, { method: 'POST' });
}

export async function uploadRecurringMedia(
  token: string | null,
  id: number,
  file: File
): Promise<{ post: RecurringPost }> {
  const form = new FormData();
  form.append('file', file);
  return adminRequest(token, `/admin/content/recurring/${id}/media`, {
    method: 'POST',
    body: form,
  });
}

export async function fetchRecurringMedia(token: string | null, id: number): Promise<Blob> {
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : initDataHeaders();
  let response: Response;
  try {
    response = await fetch(`${API}/admin/content/recurring/${id}/media`, { headers });
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError('network', 'Network request failed');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.code || 'server.error', body?.message || `HTTP ${response.status}`);
  }
  return response.blob();
}

export async function fetchContentPostMedia(token: string | null, postId: number): Promise<Blob> {
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : initDataHeaders();
  let response: Response;
  try {
    response = await fetch(`${API}/admin/content/posts/${postId}/media`, { headers });
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError('network', 'Network request failed');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.code || 'server.error', body?.message || `HTTP ${response.status}`);
  }
  return response.blob();
}

export async function getAdChannels(
  token: string | null,
  refresh = false
): Promise<{ channels: AdChannel[] }> {
  return adminRequest(token, `/admin/ads/channels${refresh ? '?refresh=1' : ''}`);
}

export async function getAdTemplates(token: string | null): Promise<{ templates: AdTemplate[] }> {
  return adminRequest(token, '/admin/ads/templates');
}

export async function getAdvertisers(token: string | null): Promise<{ advertisers: Advertiser[] }> {
  return adminRequest(token, '/admin/ads/advertisers');
}

export async function createAdvertiser(
  token: string | null,
  body: { type?: string; name: string; inn?: string; ogrn?: string; site?: string; address?: string }
): Promise<{ advertiser: Advertiser }> {
  return adminRequest(token, '/admin/ads/advertisers', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateAdvertiser(
  token: string | null,
  id: number,
  patch: Record<string, unknown>
): Promise<{ advertiser: Advertiser }> {
  return adminRequest(token, `/admin/ads/advertisers/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteAdvertiser(token: string | null, id: number): Promise<{ ok: boolean }> {
  return adminRequest(token, `/admin/ads/advertisers/${id}`, { method: 'DELETE' });
}

export async function getAdGuide(token: string | null): Promise<{ title: string; markdown: string }> {
  return adminRequest(token, '/admin/ads/guide');
}

export async function downloadAdGuide(token: string | null, format: 'md' | 'pdf' = 'md'): Promise<Blob> {
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : initDataHeaders();
  const url =
    format === 'pdf'
      ? `${API}/admin/ads/guide/download.pdf`
      : `${API}/admin/ads/guide/download`;
  const response = await fetch(url, { headers });
  if (!response.ok) throw new ApiError('server.error', `HTTP ${response.status}`);
  return response.blob();
}

export async function createAdTemplate(
  token: string | null,
  body: Record<string, unknown>
): Promise<{ template: AdTemplate }> {
  return adminRequest(token, '/admin/ads/templates', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateAdTemplate(
  token: string | null,
  id: number,
  patch: Record<string, unknown>
): Promise<{ template: AdTemplate }> {
  return adminRequest(token, `/admin/ads/templates/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteAdTemplate(token: string | null, id: number): Promise<{ ok: boolean }> {
  return adminRequest(token, `/admin/ads/templates/${id}`, { method: 'DELETE' });
}

export async function uploadAdTemplateMedia(
  token: string | null,
  id: number,
  file: File,
  kind: 'image' | 'video' = 'image'
): Promise<{ template: AdTemplate }> {
  const form = new FormData();
  form.append('file', file);
  return adminRequest(token, `/admin/ads/templates/${id}/media?kind=${kind}`, {
    method: 'POST',
    body: form,
  });
}

export async function deleteAdTemplateMedia(
  token: string | null,
  id: number,
  index: number
): Promise<{ template: AdTemplate }> {
  return adminRequest(token, `/admin/ads/templates/${id}/media/${index}`, { method: 'DELETE' });
}

export async function fetchAdTemplateMedia(
  token: string | null,
  id: number,
  index: number
): Promise<Blob> {
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : initDataHeaders();
  let response: Response;
  try {
    response = await fetch(`${API}/admin/ads/templates/${id}/media/${index}`, { headers });
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError('network', 'Network request failed');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.code || 'server.error', body?.message || `HTTP ${response.status}`);
  }
  return response.blob();
}

export async function getAdSchedules(
  token: string | null
): Promise<{ schedules: AdSchedule[]; publications: AdPublication[] }> {
  return adminRequest(token, '/admin/ads/schedules');
}

export async function createAdSchedule(
  token: string | null,
  body: {
    templateId: number;
    name?: string;
    maxChatIds: string[];
    timezone?: string;
    scheduleType: 'once' | 'recurring';
    publishAtLocal?: string;
    recurrence?: {
      frequency: 'daily' | 'weekly' | 'monthly' | 'interval' | 'dates';
      time?: string;
      days?: number[];
      dayOfMonth?: number;
      intervalDays?: number;
      startDate?: string;
      dates?: string[];
    };
    pinDurationMinutes?: number;
    pinUntilLocal?: string;
    enabled?: boolean;
  }
): Promise<{ schedule: AdSchedule }> {
  return adminRequest(token, '/admin/ads/schedules', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateAdSchedule(
  token: string | null,
  id: number,
  patch: Record<string, unknown>
): Promise<{ schedule: AdSchedule }> {
  return adminRequest(token, `/admin/ads/schedules/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteAdSchedule(token: string | null, id: number): Promise<{ ok: boolean }> {
  return adminRequest(token, `/admin/ads/schedules/${id}`, { method: 'DELETE' });
}

export async function runAdSchedule(
  token: string | null,
  id: number
): Promise<{ ok: boolean; results: { chatId: string; ok: boolean; error?: string; mid?: string }[] }> {
  return adminRequest(token, `/admin/ads/schedules/${id}/run`, { method: 'POST' });
}

export type {
  AdminAction,
  AdminCategory,
  AdminMe,
  AdminUser,
  Category,
  Listing,
  ListingDetail,
  MaxChat,
  ModerationRule,
  SyncLog,
  SyncRule,
  VkGroup,
};