const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });

export const imageSchema = {
  type: 'object',
  properties: { id: { type: 'string' }, url: { type: 'string' } },
  required: ['id', 'url'],
};

export const sellerSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    username: { type: 'string' },
    first_name: { type: 'string' },
    photo_url: nullable({ type: 'string' }),
  },
  required: ['id', 'username', 'first_name', 'photo_url'],
};

export const categoryRefSchema = {
  type: 'object',
  properties: { code: { type: 'string' }, label: { type: 'string' } },
  required: ['code', 'label'],
};

export const listingCardSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    title: { type: 'string' },
    price: nullable({ type: 'number' }),
    category: categoryRefSchema,
    subcategory: nullable(categoryRefSchema),
    phone: { type: 'string' },
    images: { type: 'array', items: imageSchema },
    is_sold: { type: 'boolean' },
    age_rating: { type: 'string' },
    created_at: { type: 'string' },
    seller: sellerSchema,
  },
  required: [
    'id',
    'title',
    'price',
    'category',
    'subcategory',
    'phone',
    'images',
    'is_sold',
    'age_rating',
    'created_at',
    'seller',
  ],
};

export const listingDetailSchema = {
  type: 'object',
  properties: {
    ...listingCardSchema.properties,
    description: { type: 'string' },
    status: { type: 'string' },
    moderation_status: { type: 'string' },
    moderation_reason: nullable({ type: 'string' }),
  },
  required: [...listingCardSchema.required, 'description', 'status', 'moderation_status'],
};

export const listingListSchema = {
  type: 'object',
  properties: {
    listings: { type: 'array', items: listingCardSchema },
    page: { type: 'integer' },
    limit: { type: 'integer' },
    total: { type: 'integer' },
  },
  required: ['listings', 'page', 'limit', 'total'],
};

export const createListingBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'title',
    'description',
    'categoryCode',
    'phone',
    'phoneConsent',
    'privacyVersion',
    'clientRequestId',
  ],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    description: { type: 'string', minLength: 1, maxLength: 3000 },
    price: nullable({ type: 'number', minimum: 0 }),
    categoryCode: { type: 'string', minLength: 1, maxLength: 64 },
    subcategoryCode: nullable({ type: 'string', maxLength: 64 }),
    phone: { type: 'string', minLength: 5, maxLength: 32 },
    phoneConsent: { type: 'boolean' },
    privacyVersion: { type: 'string', minLength: 1, maxLength: 32 },
    clientRequestId: {
      type: 'string',
      pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
    },
    imageAssetIds: {
      type: 'array',
      maxItems: 10,
      uniqueItems: true,
      items: {
        type: 'string',
        pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
      },
    },
  },
};

export const listListingsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, maximum: 10000 },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    categoryCode: { type: 'string', maxLength: 64 },
    category: { type: 'string', maxLength: 128 },
    subcategoryCode: { type: 'string', maxLength: 64 },
    subcategory: { type: 'string', maxLength: 128 },
    minPrice: { type: 'number', minimum: 0 },
    maxPrice: { type: 'number', minimum: 0 },
    search: { type: 'string', maxLength: 200 },
  },
};

export const syncRuleBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['maxChatId', 'vkGroupId', 'direction'],
  properties: {
    maxChatId: { type: 'string', pattern: '^-?\\d{1,30}$' },
    vkGroupId: { type: 'integer', minimum: 1 },
    direction: { type: 'string', enum: ['max_to_vk', 'vk_to_max', 'both'] },
    vkHashtag: { type: 'string', maxLength: 65 },
    enabled: { type: 'boolean' },
  },
};

export const syncRulePatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    direction: { type: 'string', enum: ['max_to_vk', 'vk_to_max', 'both'] },
    vkHashtag: { type: 'string', maxLength: 65 },
    enabled: { type: 'boolean' },
  },
};

export const categoryBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'label'],
  properties: {
    code: { type: 'string', pattern: '^[a-z0-9_-]{2,64}$' },
    label: { type: 'string', minLength: 1, maxLength: 120 },
    parentCode: nullable({ type: 'string', maxLength: 64 }),
    sort: { type: 'integer', minimum: 0, maximum: 100000 },
    enabled: { type: 'boolean' },
    moderationMode: { type: 'string', enum: ['normal', 'strict'] },
    ageRating: { type: 'string', enum: ['0+', '6+', '12+', '16+', '18+'] },
  },
};

export const categoryPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    label: { type: 'string', minLength: 1, maxLength: 120 },
    parentCode: nullable({ type: 'string', maxLength: 64 }),
    sort: { type: 'integer', minimum: 0, maximum: 100000 },
    enabled: { type: 'boolean' },
    moderationMode: { type: 'string', enum: ['normal', 'strict'] },
    ageRating: { type: 'string', enum: ['0+', '6+', '12+', '16+', '18+'] },
  },
};

export const vkGroupBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['vkGroupId'],
  properties: {
    vkGroupId: { type: 'integer', minimum: 1 },
    name: { type: 'string', maxLength: 200 },
    token: { type: 'string', maxLength: 2000 },
    postToken: { type: 'string', maxLength: 2000 },
    callbackSecret: { type: 'string', maxLength: 200 },
    confirmationCode: { type: 'string', maxLength: 200 },
    enabled: { type: 'boolean' },
  },
};

export const vkGroupPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: 'string', maxLength: 200 },
    token: { type: 'string', maxLength: 2000 },
    postToken: { type: 'string', maxLength: 2000 },
    callbackSecret: { type: 'string', maxLength: 200 },
    confirmationCode: { type: 'string', maxLength: 200 },
    enabled: { type: 'boolean' },
  },
};

export const moderationRuleBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['code', 'kind', 'value', 'action'],
  properties: {
    code: { type: 'string', pattern: '^[a-z0-9_.-]{2,64}$' },
    kind: { type: 'string', enum: ['term', 'regex', 'category'] },
    value: { type: 'string', minLength: 1, maxLength: 500 },
    action: { type: 'string', enum: ['reject', 'review'] },
    enabled: { type: 'boolean' },
  },
};

export const moderationRulePatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    kind: { type: 'string', enum: ['term', 'regex', 'category'] },
    value: { type: 'string', minLength: 1, maxLength: 500 },
    action: { type: 'string', enum: ['reject', 'review'] },
    enabled: { type: 'boolean' },
  },
};

export const adminUserBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['maxUserId', 'role'],
  properties: {
    maxUserId: { type: 'string', pattern: '^\\d{1,30}$' },
    role: { type: 'string', enum: ['admin', 'moderator'] },
  },
};

export const publishChatBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['chatId'],
  properties: {
    chatId: { type: 'string', pattern: '^-?\\d{1,30}$' },
  },
};

export const publicationWindowBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled', 'start', 'end', 'timezone'],
  properties: {
    enabled: { type: 'boolean' },
    start: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    end: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    timezone: { type: 'string', minLength: 1, maxLength: 64 },
  },
};

const contentChannelProperties = {
  title: { type: 'string', minLength: 1, maxLength: 200 },
  maxChatId: { type: 'string', pattern: '^-?\\d{1,30}$' },
  link: { type: 'string', maxLength: 500 },
  enabled: { type: 'boolean' },
  timezone: { type: 'string', minLength: 1, maxLength: 64 },
  scheduleDays: {
    type: 'array',
    maxItems: 7,
    uniqueItems: true,
    items: { type: 'integer', minimum: 1, maximum: 7 },
  },
  scheduleTimes: {
    type: 'array',
    maxItems: 24,
    uniqueItems: true,
    items: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
  },
  postsPerMonth: { type: 'integer', minimum: 0, maximum: 1000 },
  dailyCap: { type: 'integer', minimum: 0, maximum: 100 },
  imageSize: { type: 'string', pattern: '^\\d{2,5}x\\d{2,5}$' },
  useFewshot: { type: 'boolean' },
  audienceProfile: { type: 'string', maxLength: 10000 },
  webAnalysisEnabled: { type: 'boolean' },
  visionModel: { type: 'string', maxLength: 200 },
  searchQueryTemplate: { type: 'string', maxLength: 1000 },
  artDirectorSystemPrompt: { type: 'string', maxLength: 12000 },
  artDirectorUserTemplate: { type: 'string', maxLength: 6000 },
  imagePromptSuffix: { type: 'string', maxLength: 2000 },
  imageTextTemplate: { type: 'string', maxLength: 1000 },
  imageNoTextTemplate: { type: 'string', maxLength: 1000 },
  visionCheckPrompt: { type: 'string', maxLength: 8000 },
  imageCorrectionTemplate: { type: 'string', maxLength: 2000 },
  paletteCorrectionPrompt: { type: 'string', maxLength: 1000 },
  planModel: { type: 'string', maxLength: 200 },
  textModel: { type: 'string', maxLength: 200 },
  imageModel: { type: 'string', maxLength: 200 },
  brandBrief: { type: 'string', maxLength: 20000 },
  planSystemPrompt: { type: 'string', maxLength: 10000 },
  planUserTemplate: { type: 'string', maxLength: 5000 },
  postSystemPrompt: { type: 'string', maxLength: 20000 },
  postUserTemplate: { type: 'string', maxLength: 5000 },
  manifestNote: { type: 'string', maxLength: 2000 },
  imageStylePrompt: { type: 'string', maxLength: 2000 },
  imagePromptTemplate: { type: 'string', maxLength: 2000 },
  stopPhrases: {
    type: 'array',
    maxItems: 100,
    items: { type: 'string', maxLength: 200 },
  },
  schemeLabels: {
    type: 'array',
    maxItems: 10,
    items: { type: 'string', maxLength: 64 },
  },
  generationLeadHours: { type: 'integer', minimum: 1, maximum: 168 },
  retryDelays: { type: 'string', pattern: '^(\\d+(,\\d+)*)?$', maxLength: 100 },
  maxAttempts: { type: 'integer', minimum: 1, maximum: 10 },
  staleAfterMinutes: { type: 'integer', minimum: 5, maximum: 10080 },
  videoPostsPerDay: { type: 'integer', minimum: 0, maximum: 10 },
  videoSlots: {
    type: 'array',
    maxItems: 24,
    items: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
  },
  videoSearchMode: { type: 'string', enum: ['all', 'plusvibe', 'web', 'sites'] },
  videoSites: { type: 'string', maxLength: 2000 },
  videoSearchResults: { type: 'integer', minimum: 1, maximum: 20 },
  videoMaxAttempts: { type: 'integer', minimum: 1, maximum: 10 },
  videoMinSeconds: { type: 'integer', minimum: 0, maximum: 600 },
  videoMaxSeconds: { type: 'integer', minimum: 3, maximum: 600 },
  videoProcessMode: { type: 'string', enum: ['transcode', 'skip', 'fallback'] },
  videoAttributionMode: { type: 'string', enum: ['auto', 'always', 'never'] },
  videoWhitelistOnly: { type: 'boolean' },
  videoWhitelistSources: { type: 'string', maxLength: 2000 },
  videoFallbackCover: { type: 'boolean' },
  videoRequireSpeech: { type: 'boolean' },
  videoMinWords: { type: 'integer', minimum: 1, maximum: 500 },
  videoRelevanceThreshold: { type: 'number', minimum: 0, maximum: 1 },
  videoLanguageMode: { type: 'string', enum: ['ru_or_translate', 'ru_only'] },
  videoTranslateEnabled: { type: 'boolean' },
  videoTtsEnabled: { type: 'boolean' },
  videoDownloadMode: { type: 'string', enum: ['clip', 'full'] },
  videoTranscribeSeconds: { type: 'integer', minimum: 5, maximum: 1800 },
};

export const contentChannelBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'maxChatId'],
  properties: contentChannelProperties,
};

export const contentChannelPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: contentChannelProperties,
};

export const contentPlanBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['channelId', 'month'],
  properties: {
    channelId: { type: 'integer', minimum: 1 },
    month: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' },
  },
};

export const contentPostPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    topic: { type: 'string', minLength: 1, maxLength: 255 },
    title: { type: 'string', maxLength: 200 },
    text: { type: 'string', maxLength: 4000 },
    ctype: { type: 'string', enum: ['post', 'screenshot', 'scheme', 'video'] },
  },
};

const recurringSlotSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['day', 'time'],
  properties: {
    day: { type: 'integer', minimum: 1, maximum: 7 },
    time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
  },
};

const recurringPostProperties = {
  title: { type: 'string', maxLength: 200 },
  text: { type: 'string', maxLength: 4000 },
  maxChatId: { type: 'string', pattern: '^-?\\d{1,30}$' },
  sourceUrl: { type: 'string', maxLength: 2000 },
  timezone: { type: 'string', minLength: 1, maxLength: 64 },
  slots: { type: 'array', maxItems: 21, items: recurringSlotSchema },
  enabled: { type: 'boolean' },
};

export const recurringPostBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['maxChatId'],
  properties: recurringPostProperties,
};

export const recurringPostPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: recurringPostProperties,
};

export const contentNotificationReadSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    channelId: { type: 'integer', minimum: 1 },
    ids: {
      type: 'array',
      maxItems: 500,
      items: { type: 'integer', minimum: 1 },
    },
    all: { type: 'boolean' },
  },
};
const adRecurrenceSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'interval', 'dates'] },
    time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    days: {
      type: 'array',
      maxItems: 7,
      uniqueItems: true,
      items: { type: 'integer', minimum: 1, maximum: 7 },
    },
    dayOfMonth: { type: 'integer', minimum: 1, maximum: 31 },
    intervalDays: { type: 'integer', minimum: 1, maximum: 365 },
    startDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    dates: {
      type: 'array',
      maxItems: 60,
      items: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T([01]\\d|2[0-3]):[0-5]\\d$' },
    },
  },
};

const adCategoryEnum = [
  'real_estate',
  'education',
  'finance',
  'medicine',
  'bad',
  'goods',
  'services',
  'it',
  'partner',
];

const adTemplateProperties = {
  name: { type: 'string', maxLength: 200 },
  text: { type: 'string', maxLength: 4000 },
  linksText: { type: 'string', maxLength: 1500 },
  legalText: { type: 'string', maxLength: 1000 },
  advertiserId: { type: ['integer', 'null'], minimum: 1 },
  category: { type: 'string', enum: adCategoryEnum },
  subcategory: { type: 'string', maxLength: 80 },
  erid: { type: 'string', maxLength: 120 },
  disclaimers: { type: 'string', maxLength: 1500 },
  licenseInfo: { type: 'string', maxLength: 1000 },
  registrationInfo: { type: 'string', maxLength: 1000 },
  offerConditions: { type: 'string', maxLength: 2000 },
  partnerMaterial: { type: 'boolean' },
};

export const adTemplateBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: adTemplateProperties,
};

export const adTemplatePatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: adTemplateProperties,
};

const adScheduleProperties = {
  templateId: { type: 'integer', minimum: 1 },
  name: { type: 'string', maxLength: 200 },
  maxChatIds: {
    type: 'array',
    minItems: 1,
    maxItems: 50,
    items: { type: 'string', pattern: '^-?\\d{1,30}$' },
  },
  timezone: { type: 'string', minLength: 1, maxLength: 64 },
  scheduleType: { type: 'string', enum: ['once', 'recurring'] },
  publishAtLocal: { type: 'string', maxLength: 32 },
  recurrence: adRecurrenceSchema,
  pinDurationMinutes: { type: 'integer', minimum: 0, maximum: 525600 },
  pinUntilLocal: { type: 'string', maxLength: 32 },
  enabled: { type: 'boolean' },
};

export const adScheduleBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['templateId', 'maxChatIds', 'scheduleType'],
  properties: adScheduleProperties,
};

export const adSchedulePatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: adScheduleProperties,
};

const advertiserProperties = {
  type: { type: 'string', enum: ['legal', 'ip', 'self_employed'] },
  name: { type: 'string', minLength: 1, maxLength: 300 },
  inn: { type: 'string', maxLength: 20 },
  ogrn: { type: 'string', maxLength: 20 },
  site: { type: 'string', maxLength: 500 },
  address: { type: 'string', maxLength: 500 },
};

export const advertiserBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: advertiserProperties,
};

export const advertiserPatchSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: advertiserProperties,
};
