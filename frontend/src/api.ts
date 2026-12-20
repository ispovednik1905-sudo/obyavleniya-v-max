import {
  DEMO_CATEGORIES,
  DEMO_PUBLIC_CONFIG,
  DEMO_SELLER,
  demoCreateListing,
  readDemoListings,
  writeDemoListings,
} from './demo';
import type {
  AdminAction,
  AdminCategory,
  AdminMe,
  AdminUser,
  Category,
  Listing,
  ListingDetail,
  ListingStatus,
  MaxChat,
  ModerationRule,
  PaginatedListings,
  PublicConfig,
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
  const headers: Record<string, string> = {
    ...(token ? { Authorization: `Bearer ${token}` } : initDataHeaders()),
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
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