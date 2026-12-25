# Настройка PlusVibeAPI для генератора контента MAX (подготовка)

Документ описывает, где взять API-ключ PlusVibeAPI и что/где прописать,
чтобы генератор контента в админке MAX-приложения заработал.
Функционал реализован и задеплоен на production (PR #29, коммит `653f1079`).

## Официальная документация PlusVibeAPI

- Быстрый старт: https://plusvibeapi.ru/docs
- Аутентификация: https://plusvibeapi.ru/docs/authentication
- Chat Completions (текст): https://plusvibeapi.ru/docs/chat-completions
- Структурированный JSON-вывод: https://plusvibeapi.ru/docs/structured-outputs
- Генерация изображений (OpenAI Images API): https://plusvibeapi.ru/docs/images-generations
- Каталог медиа-моделей: https://plusvibeapi.ru/api/media-catalog
- Баланс и расход: https://plusvibeapi.ru/docs/balance-usage
- Ошибки и лимиты: https://plusvibeapi.ru/docs/errors-limits
- Регистрация и получение ключа: https://plusvibeapi.ru/register

Базовый адрес API: `https://plusvibeapi.ru/v1`.
Ключ передаётся заголовком `Authorization: Bearer `.

## Что и где нужно прописать

### 1. Получить ключ

1. Зарегистрироваться или войти: https://plusvibeapi.ru/register
2. Пополнить баланс в рублях в личном кабинете (списание идёт по факту использования).
3. Создать API-ключ в личном кабинете. Ключ начинается с `sk-pv-` и показывается один раз — сразу скопировать его в надёжное место.
4. Если у ключа включён белый список IP — добавить в личном кабинете IP production-сервера, иначе запросы будут получать `403`.

### 2. Прописать переменные на production-сервере

Файл: `/opt/obyavleniya-max/.env` (доступ только у владельца/рута, в git и чат не коммитить).

Добавить в конец файла строки:

```env
PLUSVIBE_API_KEY=sk-pv-ВАШ_КЛЮЧ
PLUSVIBE_BASE_URL=https://plusvibeapi.ru/v1
PLUSVIBE_PLAN_MODEL=deepseek-v4-flash-0731:free
PLUSVIBE_TEXT_MODEL=deepseek-v4.1-flash-1214
PLUSVIBE_IMAGE_MODEL=nano-banana-3
```

Важно: сейчас приложение эти переменные ещё не читает — это подготовка на будущее.
Ключ в админке не вводится и в базе не хранится: админка будет управлять только лимитами,
расписанием и выбором моделей, а сам ключ остаётся в `.env`/секретах сервера.

### 3. Проверить ключ вручную (необязательно, но полезно)

Баланс:

```bash
curl https://plusvibeapi.ru/v1/balance \
  -H "Authorization: Bearer sk-pv-ВАШ_КЛЮЧ"
```

Проверка текстовой модели:

```bash
curl https://plusvibeapi.ru/v1/chat/completions \
  -H "Authorization: Bearer sk-pv-ВАШ_КЛЮЧ" \
  -H "Content-Type: application/json" \
  -d '{"model":"deepseek-v4.1-flash-1214","messages":[{"role":"user","content":"ping"}]}'
```

Проверка модели изображений `nano-banana-3` (модель есть в каталоге PlusVibeAPI):

```bash
curl https://plusvibeapi.ru/v1/images/generations \
  -H "Authorization: Bearer sk-pv-ВАШ_КЛЮЧ" \
  -H "Content-Type: application/json" \
  -d '{"model":"nano-banana-3","prompt":"абстрактная техническая иллюстрация без текста","n":1,"size":"1024x1024"}'
```

Ссылки на готовые изображения живут 5 дней — генератор будет сразу скачивать и сохранять их в медиахранилище приложения.

### 4. Бот в канале «Ai-индустрия» (проверено 25.12.2026)

- Бот: `@se13307714_bot` (`user_id` 341589313, «БазарКрасноярск Бот»).
- Канал: https://max.ru/channel_Ai_industrial
- Числовой `chat_id` канала: `-77886043935285`.
- Название канала: «AI-индустрия: деньги, вайбкод, модели 🏅».
- Владелец канала: `user_id` 34821685.
- Бот добавлен администратором; права подтверждены через MAX Bot API:
  `write`, `edit`, `delete`, `pin_message`, `read_all_messages`, `change_chat_info`, `add_remove_members`.
- Webhook приложения `.../api/max/webhook` подписан на `bot_added`, `bot_admin_permissions_changed`,
  `message_created`, `message_edited`, `message_removed` и др.; событие по каналу получено и канал записан в `max_chats`.
- Канал пустой (`messages_count: 0`) — готов для публикаций.

### 5. Локальный файл для ключа на компьютере

Ключ удобно сначала вставить в локальный файл (он в `.gitignore`):

`C:\Users\a.abramchukov\Desktop\Приложение объявлений\.kilo\worktrees\foamy-wombat\.env.local`

Содержимое:

```env
PLUSVIBE_API_KEY=sk-pv-ВАШ_КЛЮЧ
PLUSVIBE_BASE_URL=https://plusvibeapi.ru/v1
PLUSVIBE_PLAN_MODEL=deepseek-v4-flash-0731:free
PLUSVIBE_TEXT_MODEL=deepseek-v4.1-flash-1214
PLUSVIBE_IMAGE_MODEL=nano-banana-3
```

Заменить `sk-pv-ВАШ_КЛЮЧ` на реальный ключ (начинается с `sk-pv-`).
После проверки эти строки будут перенесены в `/opt/obyavleniya-max/.env` на сервере.

### 5. Перезапуск после добавления ключа

Генератор уже задеплоен на production (PR #29, коммит `653f1079`, миграция `016` применена).
После замены `sk-pv-ВАШ_КЛЮЧ` в локальном `.env.local` переменные `PLUSVIBE_*` переносятся
в `/opt/obyavleniya-max/.env`, затем выполняется:

```bash
cd /opt/obyavleniya-max
docker compose up -d --force-recreate api worker
```

После перезапуска открыть админку → вкладка «Контент» → «Проверить PlusVibeAPI»: должен показаться баланс.
Затем выбрать месяц и нажать «Создать план на месяц».

## Безопасность

- Ключ PlusVibeAPI хранить только в `/opt/obyavleniya-max/.env` или секретах сервера.
- Не присылать ключ в чат, не вставлять в код, не коммитить в git и не показывать в скриншотах.
- При утечке — отозвать ключ в личном кабинете PlusVibeAPI и выпустить новый.
- Контролировать расход через лимиты бюджета в админке и раздел «Баланс» PlusVibeAPI.
