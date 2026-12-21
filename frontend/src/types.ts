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
};

export type ListingStatus = {
  id: number;
  status: string;
  moderation_status: string;
  moderation_reason: string | null;
  published: boolean;
};

export type PublicConfig = {
  privacyVersion: string;
  categoriesVersion: string;
  maxBotUsername: string;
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