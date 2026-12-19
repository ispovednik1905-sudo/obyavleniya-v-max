export const backendMessages = {
  post: {
    priceFree: '💰 Цена: Бесплатно',
    price: (amount) => `💰 Цена: ${amount} ₽`,
    category: (label, subcategory) =>
      `📂 Категория: ${label}${subcategory ? ` / ${subcategory}` : ''}`,
    phone: (phone) => `📞 Телефон: ${phone}`,
    seller: (name) => `👤 Продавец: ${name}`,
    ageRating: (rating) => `Возрастная маркировка: ${rating}`,
    soldPrefix: 'ПРОДАНО',
    soldText: (title) => `ПРОДАНО\n\n${title}`,
  },
  buttons: {
    sellerProfile: 'Профиль продавца',
    createListing: 'Разместить объявление',
    openInMax: 'Открыть в МАКС',
  },
  vk: {
    priceFree: 'Бесплатно',
    price: (amount) => `${amount} ₽`,
    priceLine: (price) =>
      price === null || price === undefined
        ? '💰 Цена: Бесплатно'
        : `💰 Цена: ${Number(price).toLocaleString('ru-RU')} ₽`,
    categoryLine: (label, subcategory) =>
      `📂 Категория: ${label}${subcategory ? ` / ${subcategory}` : ''}`,
    phoneLine: (phone) => `📞 Телефон: ${phone}`,
    sellerLine: (name) => `👤 Продавец: ${name}`,
    ageLine: (rating) => `Возрастная маркировка: ${rating}`,
  },
  alerts: {
    syncError: (message) => `Ошибка синхронизации MAX ↔ VK: ${message}`,
  },
};