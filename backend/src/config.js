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
};
