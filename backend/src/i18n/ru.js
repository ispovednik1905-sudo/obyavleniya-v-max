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
  vkOauth: {
    title: 'Подключение VK-сообщества',
    invalidState: 'Ссылка устарела или уже использована. Начните подключение заново из админки.',
    exchangeFailed: 'Не удалось получить токен VK.',
    groupsFailed: 'Не удалось получить список сообществ VK.',
    noGroups: 'Вы не являетесь администратором или редактором ни одного сообщества VK.',
    choose: 'Выберите сообщество для автоматической публикации объявлений из MAX',
    connect: 'Подключить',
    success: 'Сообщество подключено',
    ruleCreated: 'Правило MAX → VK создано.',
    needsMaxChat:
      'Сообщество сохранено. Правило MAX → VK появится после выбора канала публикации MAX в админке.',
    syncDisabled: 'Включите SYNC_ENABLED=true на сервере, чтобы публикация заработала.',
    back: 'Вернуться в приложение',
    selectFailed: 'Не удалось подключить сообщество',
    members: (count) => `${count} участников`,
    configMissing: 'VK ID не настроен на сервере (VK_CLIENT_ID/VK_CLIENT_SECRET).',
    defaultHashtag: '#объявление',
  },
};