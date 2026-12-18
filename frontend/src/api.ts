export type Listing = {
  id: number;
  user_id: string;
  username: string;
  first_name: string;
  photo_url: string | null;
  title: string;
  description: string;
  price: string | null;
  category: string;
  subcategory: string | null;
  phone: string;
  image_tokens: string[];
  created_at: string;
};

export type Category = {
  value: string;
  label: string;
  children: string[];
};

const API = import.meta.env.VITE_API_URL || '/api';

export function initDataHeaders(): Record<string, string> {
  const initData = window.WebApp?.initData || '';
  return initData ? { 'X-Max-Init-Data': initData } : {};
}

export async function getCategories(): Promise<Category[]> {
  const response = await fetch(`${API}/categories`);
  if (!response.ok) throw new Error('Не удалось загрузить категории');
  return response.json();
}

export async function getListings(params: URLSearchParams) {
  const response = await fetch(`${API}/listings?${params}`);
  if (!response.ok) throw new Error('Не удалось загрузить объявления');
  return response.json() as Promise<{ listings: Listing[]; total: number }>;
}

export async function getSeller(userId: string) {
  const response = await fetch(`${API}/sellers/${encodeURIComponent(userId)}`);
  if (!response.ok) throw new Error('Продавец не найден');
  return response.json() as Promise<{ seller: { user_id: string; username: string; first_name: string; photo_url: string | null }; listings: Listing[] }>;
}

export async function uploadFile(file: File) {
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(`${API}/upload`, {
    method: 'POST',
    headers: initDataHeaders(),
    body: form,
  });
  if (!response.ok) throw new Error((await response.json()).error || 'Не удалось загрузить фото');
  return response.json() as Promise<{ token: string }>;
}

export async function createListing(body: Record<string, unknown>) {
  const response = await fetch(`${API}/listings`, {
    method: 'POST',
    headers: { ...initDataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json()).error || 'Не удалось создать объявление');
  return response.json();
}
