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
  is_sold: boolean;
  created_at: string;
};

export type Category = {
  value: string;
  label: string;
  children: string[];
};

const API = import.meta.env.VITE_API_URL || '/api';
const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';
const DEMO_LISTINGS_KEY = 'max-ads-demo-listings';

const DEMO_CATEGORIES: Category[] = [
  { value: 'transport', label: 'Транспорт', children: ['Автомобили', 'Мотоциклы и мототехника', 'Грузовики и спецтехника', 'Водный транспорт', 'Запчасти и аксессуары'] },
  { value: 'property', label: 'Недвижимость', children: ['Квартиры', 'Комнаты', 'Дома и дачи', 'Гаражи и парковки', 'Коммерческая недвижимость'] },
  { value: 'electronics', label: 'Электроника', children: ['Телефоны', 'Ноутбуки', 'Настольные компьютеры', 'Оргтехника', 'Игры и приставки', 'Техника для дома'] },
  { value: 'jobs', label: 'Работа', children: ['Вакансии', 'Резюме'] },
  { value: 'services', label: 'Услуги', children: ['Ремонт', 'Строительство', 'Красота и здоровье', 'Обучение', 'Доставка', 'Другое'] },
  { value: 'fashion', label: 'Одежда и обувь', children: ['Женская одежда', 'Мужская одежда', 'Детская одежда', 'Обувь', 'Аксессуары'] },
  { value: 'home', label: 'Для дома и дачи', children: ['Мебель и интерьер', 'Бытовая техника', 'Посуда и товары для кухни', 'Ремонт и строительство', 'Растения'] },
  { value: 'hobbies', label: 'Хобби и отдых', children: ['Спорт и отдых', 'Коллекционирование', 'Музыкальные инструменты', 'Книги и журналы', 'Билеты'] },
  { value: 'animals', label: 'Животные', children: ['Собаки', 'Кошки', 'Птицы', 'Аквариум', 'Другие животные', 'Товары для животных'] },
  { value: 'business', label: 'Для бизнеса', children: ['Готовый бизнес', 'Оборудование', 'Сырье и материалы', 'Организация бизнеса'] },
  { value: 'other', label: 'Личные вещи и другое', children: ['Детские товары', 'Красота и здоровье', 'Продукты питания', 'Прочее'] },
];

const INITIAL_DEMO_LISTINGS: Listing[] = [{
  id: 1,
  user_id: '42',
  username: 'demo_seller',
  first_name: 'Демо-продавец',
  photo_url: null,
  title: 'iPhone в отличном состоянии',
  description: 'Телефон без дефектов, оригинальная комплектация.',
  price: '45000',
  category: 'Электроника',
  subcategory: 'Телефоны',
  phone: '+7 900 000-00-00',
  image_tokens: [],
  is_sold: false,
  created_at: '2026-12-18T06:13:09.787Z',
}];

function readDemoListings(): Listing[] {
  try {
    const saved = localStorage.getItem(DEMO_LISTINGS_KEY);
    if (!saved) return INITIAL_DEMO_LISTINGS;
    const listings: unknown = JSON.parse(saved);
    return Array.isArray(listings) ? listings as Listing[] : INITIAL_DEMO_LISTINGS;
  } catch {
    return INITIAL_DEMO_LISTINGS;
  }
}

export function initDataHeaders(): Record<string, string> {
  const initData = window.WebApp?.initData || '';
  return initData ? { 'X-Max-Init-Data': initData } : {};
}

export async function getCategories(): Promise<Category[]> {
  if (DEMO_MODE) return DEMO_CATEGORIES;
  const response = await fetch(`${API}/categories`);
  if (!response.ok) throw new Error('Не удалось загрузить категории');
  return response.json();
}

export async function markListingSold(listingId: number) {
  if (DEMO_MODE) {
    const listings = readDemoListings();
    const updated = listings.map((listing) => (
      listing.id === listingId ? { ...listing, is_sold: true } : listing
    ));
    const listing = updated.find((item) => item.id === listingId);
    if (!listing) throw new Error('Объявление не найдено');
    localStorage.setItem(DEMO_LISTINGS_KEY, JSON.stringify(updated));
    return listing;
  }
  const response = await fetch(`${API}/listings/${listingId}/sold`, {
    method: 'PATCH',
    headers: initDataHeaders(),
  });
  if (!response.ok) throw new Error((await response.json()).error || 'Не удалось отметить объявление проданным');
  const data = await response.json() as { listing: Listing };
  return data.listing;
}

export async function getListings(params: URLSearchParams) {
  if (DEMO_MODE) {
    const category = params.get('category');
    const subcategory = params.get('subcategory');
    const search = params.get('search')?.toLocaleLowerCase('ru');
    const minPrice = Number(params.get('minPrice') || 0);
    const maxPrice = params.has('maxPrice') ? Number(params.get('maxPrice')) : Number.POSITIVE_INFINITY;
    const listings = readDemoListings().filter((listing) => {
      const price = listing.price == null ? 0 : Number(listing.price);
      return (!category || listing.category === category)
        && (!subcategory || listing.subcategory === subcategory)
        && (!search || `${listing.title} ${listing.description}`.toLocaleLowerCase('ru').includes(search))
        && (listing.price == null || price >= minPrice)
        && (listing.price == null || price <= maxPrice);
    });
    return { listings, total: listings.length };
  }
  const response = await fetch(`${API}/listings?${params}`);
  if (!response.ok) throw new Error('Не удалось загрузить объявления');
  return response.json() as Promise<{ listings: Listing[]; total: number }>;
}

export async function getSeller(userId: string) {
  if (DEMO_MODE) {
    const listings = readDemoListings().filter((listing) => listing.user_id === userId);
    if (!listings.length) throw new Error('Продавец не найден');
    const first = listings[0];
    return {
      seller: {
        user_id: first.user_id,
        username: first.username,
        first_name: first.first_name,
        photo_url: first.photo_url,
      },
      listings,
    };
  }
  const response = await fetch(`${API}/sellers/${encodeURIComponent(userId)}`);
  if (!response.ok) throw new Error('Продавец не найден');
  return response.json() as Promise<{ seller: { user_id: string; username: string; first_name: string; photo_url: string | null }; listings: Listing[] }>;
}

export async function uploadFile(file: File) {
  if (DEMO_MODE) return { token: `demo-${file.name}`, assetId: `demo-${Date.now()}-${Math.random()}` };
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(`${API}/upload`, {
    method: 'POST',
    headers: initDataHeaders(),
    body: form,
  });
  if (!response.ok) throw new Error((await response.json()).error || 'Не удалось загрузить фото');
  return response.json() as Promise<{ token: string; assetId: string }>;
}

export async function createListing(body: Record<string, unknown>) {
  if (DEMO_MODE) {
    const categories = DEMO_CATEGORIES;
    const category = categories.find((item) => item.value === body.category || item.label === body.category);
    const listings = readDemoListings();
    const listing: Listing = {
      id: Date.now(),
      user_id: '42',
      username: 'demo_seller',
      first_name: 'Демо-продавец',
      photo_url: null,
      title: String(body.title),
      description: String(body.description),
      price: body.price == null ? null : String(body.price),
      category: category?.label || String(body.category),
      subcategory: body.subcategory ? String(body.subcategory) : null,
      phone: String(body.phone),
      image_tokens: [],
      is_sold: false,
      created_at: new Date().toISOString(),
    };
    localStorage.setItem(DEMO_LISTINGS_KEY, JSON.stringify([listing, ...listings]));
    return { ok: true, listing };
  }
  const response = await fetch(`${API}/listings`, {
    method: 'POST',
    headers: { ...initDataHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json()).error || 'Не удалось создать объявление');
  return response.json();
}
