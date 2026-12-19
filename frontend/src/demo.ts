import type { Category, ListingDetail, PublicConfig, Seller } from './types';

export const DEMO_STORAGE_KEY = 'obyavleniya-max-demo-v2';

export const DEMO_CATEGORIES: Category[] = [
  {
    code: 'transport',
    label: 'Транспорт',
    ageRating: '0+',
    children: [
      { code: 'transport_cars', label: 'Автомобили' },
      { code: 'transport_moto', label: 'Мотоциклы и мототехника' },
      { code: 'transport_trucks', label: 'Грузовики и спецтехника' },
      { code: 'transport_water', label: 'Водный транспорт' },
      { code: 'transport_parts', label: 'Запчасти и аксессуары' },
    ],
  },
  {
    code: 'property',
    label: 'Недвижимость',
    ageRating: '0+',
    children: [
      { code: 'property_flats', label: 'Квартиры' },
      { code: 'property_rooms', label: 'Комнаты' },
      { code: 'property_houses', label: 'Дома и дачи' },
      { code: 'property_garages', label: 'Гаражи и парковки' },
      { code: 'property_commercial', label: 'Коммерческая недвижимость' },
    ],
  },
  {
    code: 'electronics',
    label: 'Электроника',
    ageRating: '0+',
    children: [
      { code: 'electronics_phones', label: 'Телефоны' },
      { code: 'electronics_laptops', label: 'Ноутбуки' },
      { code: 'electronics_desktops', label: 'Настольные компьютеры' },
      { code: 'electronics_office', label: 'Оргтехника' },
      { code: 'electronics_games', label: 'Игры и приставки' },
      { code: 'electronics_appliances', label: 'Техника для дома' },
    ],
  },
  {
    code: 'jobs',
    label: 'Работа',
    ageRating: '16+',
    children: [
      { code: 'jobs_vacancies', label: 'Вакансии' },
      { code: 'jobs_resumes', label: 'Резюме' },
    ],
  },
  {
    code: 'services',
    label: 'Услуги',
    ageRating: '0+',
    children: [
      { code: 'services_repair', label: 'Ремонт' },
      { code: 'services_construction', label: 'Строительство' },
      { code: 'services_beauty', label: 'Красота и здоровье' },
      { code: 'services_education', label: 'Обучение' },
      { code: 'services_delivery', label: 'Доставка' },
      { code: 'services_other', label: 'Другое' },
    ],
  },
  {
    code: 'fashion',
    label: 'Одежда и обувь',
    ageRating: '0+',
    children: [
      { code: 'fashion_women', label: 'Женская одежда' },
      { code: 'fashion_men', label: 'Мужская одежда' },
      { code: 'fashion_kids', label: 'Детская одежда' },
      { code: 'fashion_shoes', label: 'Обувь' },
      { code: 'fashion_accessories', label: 'Аксессуары' },
    ],
  },
  {
    code: 'home',
    label: 'Для дома и дачи',
    ageRating: '0+',
    children: [
      { code: 'home_furniture', label: 'Мебель и интерьер' },
      { code: 'home_appliances', label: 'Бытовая техника' },
      { code: 'home_kitchen', label: 'Посуда и товары для кухни' },
      { code: 'home_repair', label: 'Ремонт и строительство' },
      { code: 'home_plants', label: 'Растения' },
    ],
  },
  {
    code: 'hobbies',
    label: 'Хобби и отдых',
    ageRating: '0+',
    children: [
      { code: 'hobbies_sport', label: 'Спорт и отдых' },
      { code: 'hobbies_collectibles', label: 'Коллекционирование' },
      { code: 'hobbies_music', label: 'Музыкальные инструменты' },
      { code: 'hobbies_books', label: 'Книги и журналы' },
      { code: 'hobbies_tickets', label: 'Билеты' },
    ],
  },
  {
    code: 'animals',
    label: 'Животные',
    ageRating: '0+',
    children: [
      { code: 'animals_dogs', label: 'Собаки' },
      { code: 'animals_cats', label: 'Кошки' },
      { code: 'animals_birds', label: 'Птицы' },
      { code: 'animals_aquarium', label: 'Аквариум' },
      { code: 'animals_other', label: 'Другие животные' },
      { code: 'animals_supplies', label: 'Товары для животных' },
    ],
  },
  {
    code: 'business',
    label: 'Для бизнеса',
    ageRating: '0+',
    children: [
      { code: 'business_ready', label: 'Готовый бизнес' },
      { code: 'business_equipment', label: 'Оборудование' },
      { code: 'business_materials', label: 'Сырье и материалы' },
      { code: 'business_organization', label: 'Организация бизнеса' },
    ],
  },
  {
    code: 'other',
    label: 'Личные вещи и другое',
    ageRating: '0+',
    children: [
      { code: 'other_kids', label: 'Детские товары' },
      { code: 'other_beauty', label: 'Красота и здоровье' },
      { code: 'other_food', label: 'Продукты питания' },
      { code: 'other_misc', label: 'Прочее' },
    ],
  },
];

export const DEMO_PUBLIC_CONFIG: PublicConfig = {
  privacyVersion: '2026-12-01',
  categoriesVersion: 'demo',
  maxBotUsername: 'maxbot',
};

export const DEMO_SELLER: Seller = {
  id: '42',
  username: 'demo_seller',
  first_name: 'Демо-продавец',
  photo_url: null,
};

const INITIAL_DEMO_LISTINGS: ListingDetail[] = [
  {
    id: 1,
    title: 'iPhone в отличном состоянии',
    description: 'Телефон без дефектов, оригинальная комплектация.',
    price: 45000,
    category: { code: 'electronics', label: 'Электроника' },
    subcategory: { code: 'electronics_phones', label: 'Телефоны' },
    phone: '+7 900 000-00-00',
    images: [],
    is_sold: false,
    age_rating: '0+',
    created_at: '2026-12-18T06:13:09.787Z',
    seller: DEMO_SELLER,
    status: 'published',
    moderation_status: 'approved',
    moderation_reason: null,
  },
];

export function readDemoListings(): ListingDetail[] {
  try {
    const stored = localStorage.getItem(DEMO_STORAGE_KEY);
    if (!stored) return INITIAL_DEMO_LISTINGS;
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? (parsed as ListingDetail[]) : INITIAL_DEMO_LISTINGS;
  } catch {
    return INITIAL_DEMO_LISTINGS;
  }
}

export function writeDemoListings(listings: ListingDetail[]): void {
  localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(listings));
}

export function findDemoCategory(code: string): Category | undefined {
  return DEMO_CATEGORIES.find((category) => category.code === code);
}

export function demoCreateListing(input: {
  title: string;
  description: string;
  price: number | null;
  categoryCode: string;
  subcategoryCode: string | null;
  phone: string;
}): ListingDetail {
  const category = findDemoCategory(input.categoryCode);
  const subcategory = category?.children.find((child) => child.code === input.subcategoryCode);
  const listing: ListingDetail = {
    id: Date.now(),
    title: input.title,
    description: input.description,
    price: input.price,
    category: { code: input.categoryCode, label: category?.label || input.categoryCode },
    subcategory: subcategory
      ? { code: subcategory.code, label: subcategory.label }
      : null,
    phone: input.phone,
    images: [],
    is_sold: false,
    age_rating: category?.ageRating || '0+',
    created_at: new Date().toISOString(),
    seller: DEMO_SELLER,
    status: 'published',
    moderation_status: 'approved',
    moderation_reason: null,
  };
  writeDemoListings([listing, ...readDemoListings()]);
  return listing;
}