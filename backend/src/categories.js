const CATEGORY_DEFINITIONS = [
  {
    code: 'transport',
    label: 'Транспорт',
    ageRating: '0+',
    children: [
      ['transport_cars', 'Автомобили'],
      ['transport_moto', 'Мотоциклы и мототехника'],
      ['transport_trucks', 'Грузовики и спецтехника'],
      ['transport_water', 'Водный транспорт'],
      ['transport_parts', 'Запчасти и аксессуары'],
    ],
  },
  {
    code: 'property',
    label: 'Недвижимость',
    ageRating: '0+',
    children: [
      ['property_flats', 'Квартиры'],
      ['property_rooms', 'Комнаты'],
      ['property_houses', 'Дома и дачи'],
      ['property_garages', 'Гаражи и парковки'],
      ['property_commercial', 'Коммерческая недвижимость'],
    ],
  },
  {
    code: 'electronics',
    label: 'Электроника',
    ageRating: '0+',
    children: [
      ['electronics_phones', 'Телефоны'],
      ['electronics_laptops', 'Ноутбуки'],
      ['electronics_desktops', 'Настольные компьютеры'],
      ['electronics_office', 'Оргтехника'],
      ['electronics_games', 'Игры и приставки'],
      ['electronics_appliances', 'Техника для дома'],
    ],
  },
  {
    code: 'jobs',
    label: 'Работа',
    ageRating: '16+',
    children: [
      ['jobs_vacancies', 'Вакансии'],
      ['jobs_resumes', 'Резюме'],
    ],
  },
  {
    code: 'services',
    label: 'Услуги',
    ageRating: '0+',
    children: [
      ['services_repair', 'Ремонт'],
      ['services_construction', 'Строительство'],
      ['services_beauty', 'Красота и здоровье'],
      ['services_education', 'Обучение'],
      ['services_delivery', 'Доставка'],
      ['services_other', 'Другое'],
    ],
  },
  {
    code: 'fashion',
    label: 'Одежда и обувь',
    ageRating: '0+',
    children: [
      ['fashion_women', 'Женская одежда'],
      ['fashion_men', 'Мужская одежда'],
      ['fashion_kids', 'Детская одежда'],
      ['fashion_shoes', 'Обувь'],
      ['fashion_accessories', 'Аксессуары'],
    ],
  },
  {
    code: 'home',
    label: 'Для дома и дачи',
    ageRating: '0+',
    children: [
      ['home_furniture', 'Мебель и интерьер'],
      ['home_appliances', 'Бытовая техника'],
      ['home_kitchen', 'Посуда и товары для кухни'],
      ['home_repair', 'Ремонт и строительство'],
      ['home_plants', 'Растения'],
    ],
  },
  {
    code: 'hobbies',
    label: 'Хобби и отдых',
    ageRating: '0+',
    children: [
      ['hobbies_sport', 'Спорт и отдых'],
      ['hobbies_collectibles', 'Коллекционирование'],
      ['hobbies_music', 'Музыкальные инструменты'],
      ['hobbies_books', 'Книги и журналы'],
      ['hobbies_tickets', 'Билеты'],
    ],
  },
  {
    code: 'animals',
    label: 'Животные',
    ageRating: '0+',
    children: [
      ['animals_dogs', 'Собаки'],
      ['animals_cats', 'Кошки'],
      ['animals_birds', 'Птицы'],
      ['animals_aquarium', 'Аквариум'],
      ['animals_other', 'Другие животные'],
      ['animals_supplies', 'Товары для животных'],
    ],
  },
  {
    code: 'business',
    label: 'Для бизнеса',
    ageRating: '0+',
    children: [
      ['business_ready', 'Готовый бизнес'],
      ['business_equipment', 'Оборудование'],
      ['business_materials', 'Сырье и материалы'],
      ['business_organization', 'Организация бизнеса'],
    ],
  },
  {
    code: 'other',
    label: 'Личные вещи и другое',
    ageRating: '0+',
    children: [
      ['other_kids', 'Детские товары'],
      ['other_beauty', 'Красота и здоровье'],
      ['other_food', 'Продукты питания'],
      ['other_misc', 'Прочее'],
    ],
  },
];

export const CATEGORIES = CATEGORY_DEFINITIONS.map((category, sort) => ({
  code: category.code,
  label: category.label,
  ageRating: category.ageRating,
  sort,
  children: category.children.map(([code, label]) => ({ code, label })),
}));

export const CATEGORY_ROWS = CATEGORIES.flatMap((category, categorySort) => [
  {
    code: category.code,
    label: category.label,
    parentCode: null,
    sort: categorySort,
    ageRating: category.ageRating,
    moderationMode: 'normal',
  },
  ...category.children.map((child, childSort) => ({
    code: child.code,
    label: child.label,
    parentCode: category.code,
    sort: childSort,
    ageRating: category.ageRating,
    moderationMode: 'normal',
  })),
]);

export const CATEGORY_CODES = new Set(CATEGORY_ROWS.map((row) => row.code));
export const PARENT_CATEGORY_CODES = new Set(CATEGORIES.map((category) => category.code));

export function findCategory(code) {
  return CATEGORY_ROWS.find((row) => row.code === code) || null;
}