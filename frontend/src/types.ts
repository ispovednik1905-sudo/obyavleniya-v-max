export type Locale = 'ru';

export type CategoryChild = {
  code: string;
  label: string;
};

export type Category = {
  code: string;
  label: string;
  ageRating?: string;
  children: CategoryChild[];
};

export type ListingImage = {
  id: string;
  url: string;
};

export type Seller = {
  id: string;
  username: string;
  first_name: string;
  photo_url: string | null;
};

export type Listing = {
  id: number;
  title: string;
  price: number | null;
  category: { code: string; label: string };
  subcategory: { code: string; label: string } | null;
  phone: string;
  images: ListingImage[];
  is_sold: boolean;
  age_rating: string;
  created_at: string;
  seller: Seller;
};

export type ListingDetail = Listing & {
  description: string;
  status: string;
  moderation_status: string;
  moderation_reason: string | null;
  scheduled_publish_at?: string | null;
};

export type ListingStatus = {
  id: number;
  status: string;
  moderation_status: string;
  moderation_reason: string | null;
  published: boolean;
  scheduled_publish_at: string | null;
};

export type PublicationWindow = {
  enabled: boolean;
  start: string;
  end: string;
  timezone: string;
};

export type PublicConfig = {
  privacyVersion: string;
  categoriesVersion: string;
  maxBotUsername: string;
  publicationWindow?: PublicationWindow;
  serverTime?: string;
};

export type PaginatedListings = {
  listings: Listing[];
  page: number;
  limit: number;
  total: number;
};

export type AdminRole = 'admin' | 'moderator' | null;

export type AdminMe = {
  role: AdminRole;
  maxUserId: string | null;
  via: 'token' | 'initData';
};

export type SyncRule = {
  id: number;
  maxChatId: string;
  vkGroupId: number;
  direction: 'max_to_vk' | 'vk_to_max' | 'both';
  vkHashtag: string;
  enabled: boolean;
};

export type SyncLog = {
  id: number;
  rule_id: number | null;
  source_platform: string;
  source_id: string | null;
  target_platform: string;
  target_id: string | null;
  status: 'success' | 'error' | 'skipped';
  error_message: string | null;
  created_at: string;
};

export type VkGroup = {
  id: number;
  vkGroupId: number;
  name: string;
  enabled: boolean;
  hasToken: boolean;
  hasPostToken?: boolean;
  hasSecret: boolean;
  rulesCount: number;
  confirmationCode: string;
  keyVersion: number;
};

export type MaxChat = {
  chatId: string;
  type: 'chat' | 'channel' | 'dialog';
  title: string;
  lastUpdateType: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type AdminCategory = {
  code: string;
  label: string;
  parentCode: string | null;
  sort: number;
  enabled: boolean;
  moderationMode: 'normal' | 'strict';
  ageRating: string;
};

export type ModerationRule = {
  id: number;
  code: string;
  kind: 'term' | 'regex' | 'category';
  value: string;
  action: 'reject' | 'review';
  enabled: boolean;
  version: number;
};

export type AdminUser = {
  maxUserId: string;
  role: 'admin' | 'moderator';
  addedBy: string | null;
  createdAt: string;
};

export type AdminAction = {
  id: number;
  actor_id: string;
  action: string;
  entity: string | null;
  entity_id: string | null;
  payload: unknown;
  created_at: string;
};

export type ContentProviderModels = {
  plan: string;
  text: string;
  image: string;
};

export type ContentProviderInfo = {
  configured: boolean;
  baseUrl: string;
  models: ContentProviderModels;
};

export type ContentChannel = {
  id: number;
  title: string;
  maxChatId: string;
  link: string;
  enabled: boolean;
  timezone: string;
  scheduleDays: number[];
  scheduleTimes: string[];
  postsPerMonth: number;
  dailyCap: number;
  imageSize: string;
  useFewshot: boolean;
  audienceProfile: string;
  webAnalysisEnabled: boolean;
  visionModel: string;
  searchQueryTemplate: string;
  artDirectorSystemPrompt: string;
  artDirectorUserTemplate: string;
  imagePromptSuffix: string;
  imageTextTemplate: string;
  imageNoTextTemplate: string;
  visionCheckPrompt: string;
  imageCorrectionTemplate: string;
  paletteCorrectionPrompt: string;
  planModel: string;
  textModel: string;
  imageModel: string;
  brandBrief: string;
  planSystemPrompt: string;
  planUserTemplate: string;
  postSystemPrompt: string;
  postUserTemplate: string;
  manifestNote: string;
  imageStylePrompt: string;
  imagePromptTemplate: string;
  stopPhrases: string[];
  schemeLabels: string[];
  generationLeadHours: number;
  retryDelays: string;
  maxAttempts: number;
  staleAfterMinutes: number;
  videoPostsPerDay: number;
  videoSlots: string[];
  videoSearchMode: 'plusvibe' | 'web' | 'sites';
  videoSites: string;
  videoSearchResults: number;
  videoMaxAttempts: number;
  videoMinSeconds: number;
  videoMaxSeconds: number;
  videoProcessMode: 'transcode' | 'skip' | 'fallback';
  videoAttributionMode: 'auto' | 'always' | 'never';
  videoWhitelistOnly: boolean;
  videoWhitelistSources: string;
  videoFallbackCover: boolean;
  videoRequireSpeech: boolean;
  videoMinWords: number;
  videoRelevanceThreshold: number;
  videoLanguageMode: string;
  videoTranslateEnabled: boolean;
  videoTtsEnabled: boolean;
  videoDownloadMode: 'clip' | 'full';
  videoTranscribeSeconds: number;
  createdAt: string;
  updatedAt: string;
};

export type ContentPostCtype = 'post' | 'screenshot' | 'scheme' | 'video';
export type ContentPostStatus =
  | 'planned'
  | 'generating'
  | 'ready'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'cancelled';

export type ContentPost = {
  id: number;
  channelId: number;
  month: string;
  publishAt: string;
  topic: string;
  ctype: ContentPostCtype;
  isManifest: boolean;
  status: ContentPostStatus;
  title: string;
  textPreview: string;
  hasMedia: boolean;
  mediaMime: string | null;
  version: number;
  generationAttempts: number;
  sendAttempts: number;
  uploadProgress?: number;
  uploadStage?: string;
  retryAt: string | null;
  maxMessageId: string | null;
  pinned: boolean;
  videoMeta?: Record<string, unknown>;
  imageMeta?: ContentImageMeta;
  error: string | null;
  generatedAt: string | null;
  sentAt: string | null;
};

export type ContentImageSearchMeta = {
  provider?: string;
  query?: string;
  title?: string;
  sourceUrl?: string;
  sourceSite?: string;
  author?: string;
  license?: string;
  attributionRequired?: boolean;
  attributionText?: string;
};

export type ContentImageMeta = {
  source?: string;
  search?: ContentImageSearchMeta;
  attributionText?: string;
  [key: string]: unknown;
};

export type ContentPostVersion = {
  id: number;
  version: number;
  topic: string;
  title: string;
  textPreview: string;
  hasMedia: boolean;
  createdAt: string;
};

export type ContentPostDetail = ContentPost & {
  text: string;
  mediaWidth: number | null;
  mediaHeight: number | null;
  versions: ContentPostVersion[];
};

export type ContentNotification = {
  id: number;
  channelId: number | null;
  postId: number | null;
  level: 'info' | 'warning' | 'error';
  code: string;
  params: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
};

export type ContentProviderCheck = {
  ok: boolean;
  code?: string;
  status?: number;
  balance?: number | null;
  raw?: unknown;
};

export type RecurringSlot = {
  day: number;
  time: string;
};

export type RecurringPost = {
  id: number;
  title: string;
  text: string;
  hasMedia: boolean;
  mediaMime: string | null;
  mediaLocked: boolean;
  sourceUrl: string;
  linkTitle: string;
  linkDescription: string;
  linkImageUrl: string;
  linkFetchedAt: string | null;
  linkError: string | null;
  maxChatId: string;
  timezone: string;
  slots: RecurringSlot[];
  enabled: boolean;
  lastSlotKey: string | null;
  lastMessageId: string | null;
  lastPostedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};
export type AdMedia = {
  index: number;
  kind: 'image' | 'video';
  mime: string;
  width: number | null;
  height: number | null;
  size: number | null;
  originalName: string;
};

export type AdCategory =
  | 'real_estate'
  | 'education'
  | 'finance'
  | 'medicine'
  | 'bad'
  | 'goods'
  | 'services'
  | 'it'
  | 'partner';

export type Advertiser = {
  id: number;
  type: 'legal' | 'ip' | 'self_employed';
  name: string;
  inn: string;
  ogrn: string;
  site: string;
  address: string;
  createdAt: string;
  updatedAt: string;
};

export type AdTemplate = {
  id: number;
  name: string;
  text: string;
  linksText: string;
  legalText: string;
  advertiserId: number | null;
  category: AdCategory;
  subcategory: string;
  erid: string;
  disclaimers: string;
  licenseInfo: string;
  registrationInfo: string;
  offerConditions: string;
  partnerMaterial: boolean;
  media: AdMedia[];
  mediaCounts: { total: number; images: number; videos: number };
  createdAt: string;
  updatedAt: string;
};

export type AdChannel = {
  chatId: string;
  title: string;
  source: 'content' | 'max_chat';
  isAdmin: boolean | null;
  enabled: boolean;
};

export type AdRecurrenceFrequency = 'daily' | 'weekly' | 'monthly' | 'interval' | 'dates';

export type AdRecurrence = {
  frequency: AdRecurrenceFrequency;
  time: string;
  days: number[];
  dayOfMonth: number | null;
  intervalDays: number | null;
  startDate: string;
  dates: string[];
};

export type AdScheduleStatus = 'active' | 'paused' | 'done' | 'cancelled';

export type AdSchedule = {
  id: number;
  templateId: number | null;
  name: string;
  text: string;
  linksText: string;
  legalText: string;
  advertiserId: number | null;
  category: AdCategory;
  subcategory: string;
  erid: string;
  disclaimers: string;
  licenseInfo: string;
  registrationInfo: string;
  offerConditions: string;
  partnerMaterial: boolean;
  media: AdMedia[];
  mediaCounts: { total: number; images: number; videos: number };
  maxChatIds: string[];
  timezone: string;
  scheduleType: 'once' | 'recurring';
  publishAt: string | null;
  publishAtLocal: string;
  recurrence: AdRecurrence;
  pinDurationMinutes: number;
  pinUntil: string | null;
  pinUntilLocal: string;
  enabled: boolean;
  status: AdScheduleStatus;
  lastSlotKey: string | null;
  lastPublishedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AdPublicationStatus = 'scheduled' | 'sending' | 'published' | 'failed' | 'cancelled';

export type AdPublication = {
  id: number;
  scheduleId: number;
  templateId: number | null;
  maxChatId: string;
  scheduledFor: string;
  status: AdPublicationStatus;
  attempts: number;
  maxMessageId: string | null;
  pinnedUntil: string | null;
  unpinnedAt: string | null;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
};
