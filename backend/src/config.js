import 'dotenv/config';

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL,
  botToken: process.env.MAX_BOT_TOKEN,
  botUsername: process.env.MAX_BOT_USERNAME,
  publishChatId: process.env.PUBLISH_CHAT_ID,
  miniAppUrl: process.env.MINI_APP_URL || '',
  uploadUrl: process.env.MAX_UPLOAD_URL || 'https://platform-api2.max.ru/uploads?type=image',
  messagesUrl: process.env.MAX_MESSAGES_URL || 'https://platform-api2.max.ru/messages',
  adminToken: process.env.ADMIN_TOKEN,
  maxAlertChatId: process.env.MAX_ALERT_CHAT_ID,
  redisUrl: process.env.REDIS_URL,
  mediaDirectory: process.env.MEDIA_DIRECTORY || './data/media',
  vkApiVersion: process.env.VK_API_VERSION || '5.199',
  vkApiUrl: process.env.VK_API_URL || 'https://api.vk.com/method',
  vkAccessToken: process.env.VK_ACCESS_TOKEN,
  vkServiceKey: process.env.VK_SERVICE_KEY,
  vkConfirmationCode: process.env.VK_CONFIRMATION_CODE,
  vkCallbackSecret: process.env.VK_CALLBACK_SECRET,
  syncEnabled: process.env.SYNC_ENABLED === 'true',
};
