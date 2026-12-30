import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  checkContentProvider,
  createContentChannel,
  createContentPlan,
  deleteContentChannel,
  deleteContentPost,
  fetchContentPostMedia,
  getContentChannels,
  getContentNotifications,
  getContentPost,
  getContentPosts,
  getContentVideoCandidates,
  getContentVideoStatus,
  approveContentVideoCandidate,
  rejectContentVideoCandidate,
  deleteContentVideoQueueItem,
  markContentNotificationsRead,
  publishContentPost,
  regenerateContentImage,
  regenerateContentPost,
  analyzeContentVideo,
  assignContentVideo,
  downloadAdminTorrent,
  searchAdminTorrents,
  searchContentVideoQueue,
  testContentVideoSearch,
  updateContentChannel,
  updateContentPost,
  uploadContentScreenshot,
  type ContentVideoCandidate,
  type ContentVideoStatus,
  type TorrentSearchResponse,
  type TorrentSearchResult,
} from '../api';
import { errorText, localizeError, t } from '../i18n/ru';
import type {
  ContentChannel,
  ContentNotification,
  ContentPost,
  ContentPostDetail,
  ContentPostStatus,
  ContentProviderInfo,
} from '../types';
import { useToast } from '../components/Toast';
import RecurringAdminSection from './RecurringAdminSection';
type Section = 'posts' | 'recurring' | 'settings' | 'help';
type StatusFilter = 'all' | ContentPostStatus;

type SettingsForm = {
  title: string;
  maxChatId: string;
  link: string;
  enabled: boolean;
  timezone: string;
  days: number[];
  timesText: string;
  postsPerMonth: string;
  dailyCap: string;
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
  stopPhrasesText: string;
  schemeLabelsText: string;
  generationLeadHours: string;
  retryDelays: string;
  maxAttempts: string;
  staleAfterMinutes: string;
  videoPostsPerDay: string;
  videoSlotsText: string;
  videoSearchMode: string;
  videoSites: string;
  videoSearchResults: string;
  videoMaxAttempts: string;
  videoMinSeconds: string;
  videoMaxSeconds: string;
  videoProcessMode: string;
  videoAttributionMode: string;
  videoWhitelistOnly: boolean;
  videoWhitelistSources: string;
  videoFallbackCover: boolean;
  videoRequireSpeech: boolean;
  videoMinWords: string;
  videoRelevanceThreshold: string;
  videoLanguageMode: string;
  videoTranslateEnabled: boolean;
  videoTtsEnabled: boolean;
  videoDownloadMode: 'clip' | 'full';
  videoTranscribeSeconds: string;
};

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const ALL_STATUSES: ContentPostStatus[] = [
  'planned',
  'generating',
  'ready',
  'sending',
  'sent',
  'failed',
  'cancelled',
];

function currentMonthValue(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function channelToForm(channel: ContentChannel): SettingsForm {
  return {
    title: channel.title,
    maxChatId: channel.maxChatId,
    link: channel.link,
    enabled: channel.enabled,
    timezone: channel.timezone,
    days: channel.scheduleDays,
    timesText: channel.scheduleTimes.join(', '),
    postsPerMonth: String(channel.postsPerMonth),
    dailyCap: String(channel.dailyCap),
    imageSize: channel.imageSize,
    useFewshot: channel.useFewshot,
    audienceProfile: channel.audienceProfile,
    webAnalysisEnabled: channel.webAnalysisEnabled,
    visionModel: channel.visionModel,
    searchQueryTemplate: channel.searchQueryTemplate,
    artDirectorSystemPrompt: channel.artDirectorSystemPrompt,
    artDirectorUserTemplate: channel.artDirectorUserTemplate,
    imagePromptSuffix: channel.imagePromptSuffix,
    imageTextTemplate: channel.imageTextTemplate,
    imageNoTextTemplate: channel.imageNoTextTemplate,
    visionCheckPrompt: channel.visionCheckPrompt,
    imageCorrectionTemplate: channel.imageCorrectionTemplate,
    paletteCorrectionPrompt: channel.paletteCorrectionPrompt,
    planModel: channel.planModel,
    textModel: channel.textModel,
    imageModel: channel.imageModel,
    brandBrief: channel.brandBrief,
    planSystemPrompt: channel.planSystemPrompt,
    planUserTemplate: channel.planUserTemplate,
    postSystemPrompt: channel.postSystemPrompt,
    postUserTemplate: channel.postUserTemplate,
    manifestNote: channel.manifestNote,
    imageStylePrompt: channel.imageStylePrompt,
    imagePromptTemplate: channel.imagePromptTemplate,
    stopPhrasesText: channel.stopPhrases.join('\n'),
    schemeLabelsText: channel.schemeLabels.join(', '),
    generationLeadHours: String(channel.generationLeadHours),
    retryDelays: channel.retryDelays,
    maxAttempts: String(channel.maxAttempts),
    staleAfterMinutes: String(channel.staleAfterMinutes),
    videoPostsPerDay: String(channel.videoPostsPerDay ?? 1),
    videoSlotsText: (channel.videoSlots || []).join(', '),
    videoSearchMode: channel.videoSearchMode || 'plusvibe',
    videoSites: channel.videoSites || '',
    videoSearchResults: String(channel.videoSearchResults ?? 5),
    videoMaxAttempts: String(channel.videoMaxAttempts ?? 3),
    videoMinSeconds: String(channel.videoMinSeconds ?? 3),
    videoMaxSeconds: String(channel.videoMaxSeconds ?? 60),
    videoProcessMode: channel.videoProcessMode || 'transcode',
    videoAttributionMode: channel.videoAttributionMode || 'auto',
    videoWhitelistOnly: Boolean(channel.videoWhitelistOnly),
    videoWhitelistSources: channel.videoWhitelistSources || '',
    videoFallbackCover: channel.videoFallbackCover !== false,
    videoRequireSpeech: channel.videoRequireSpeech !== false,
    videoMinWords: String(channel.videoMinWords ?? 20),
    videoRelevanceThreshold: String(channel.videoRelevanceThreshold ?? 0.7),
    videoLanguageMode: channel.videoLanguageMode || 'ru_or_translate',
    videoTranslateEnabled: channel.videoTranslateEnabled !== false,
    videoTtsEnabled: channel.videoTtsEnabled !== false,
    videoDownloadMode: channel.videoDownloadMode === 'full' ? 'full' : 'clip',
    videoTranscribeSeconds: String(channel.videoTranscribeSeconds ?? 40),
  };
}

function formToPatch(form: SettingsForm) {
  return {
    title: form.title,
    maxChatId: form.maxChatId,
    link: form.link,
    enabled: form.enabled,
    timezone: form.timezone,
    scheduleDays: form.days,
    scheduleTimes: form.timesText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    postsPerMonth: Number(form.postsPerMonth),
    dailyCap: Number(form.dailyCap),
    imageSize: form.imageSize.trim(),
    useFewshot: form.useFewshot,
    audienceProfile: form.audienceProfile,
    webAnalysisEnabled: form.webAnalysisEnabled,
    visionModel: form.visionModel.trim(),
    searchQueryTemplate: form.searchQueryTemplate,
    artDirectorSystemPrompt: form.artDirectorSystemPrompt,
    artDirectorUserTemplate: form.artDirectorUserTemplate,
    imagePromptSuffix: form.imagePromptSuffix,
    imageTextTemplate: form.imageTextTemplate,
    imageNoTextTemplate: form.imageNoTextTemplate,
    visionCheckPrompt: form.visionCheckPrompt,
    imageCorrectionTemplate: form.imageCorrectionTemplate,
    paletteCorrectionPrompt: form.paletteCorrectionPrompt,
    planModel: form.planModel.trim(),
    textModel: form.textModel.trim(),
    imageModel: form.imageModel.trim(),
    brandBrief: form.brandBrief,
    planSystemPrompt: form.planSystemPrompt,
    planUserTemplate: form.planUserTemplate,
    postSystemPrompt: form.postSystemPrompt,
    postUserTemplate: form.postUserTemplate,
    manifestNote: form.manifestNote,
    imageStylePrompt: form.imageStylePrompt,
    imagePromptTemplate: form.imagePromptTemplate,
    stopPhrases: form.stopPhrasesText
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean),
    schemeLabels: form.schemeLabelsText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    generationLeadHours: Number(form.generationLeadHours),
    retryDelays: form.retryDelays.trim(),
    maxAttempts: Number(form.maxAttempts),
    staleAfterMinutes: Number(form.staleAfterMinutes),
    videoPostsPerDay: Number(form.videoPostsPerDay),
    videoSlots: form.videoSlotsText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    videoSearchMode: form.videoSearchMode,
    videoSites: form.videoSites,
    videoSearchResults: Number(form.videoSearchResults),
    videoMaxAttempts: Number(form.videoMaxAttempts),
    videoMinSeconds: Number(form.videoMinSeconds),
    videoMaxSeconds: Number(form.videoMaxSeconds),
    videoProcessMode: form.videoProcessMode,
    videoAttributionMode: form.videoAttributionMode,
    videoWhitelistOnly: form.videoWhitelistOnly,
    videoWhitelistSources: form.videoWhitelistSources,
    videoFallbackCover: form.videoFallbackCover,
    videoRequireSpeech: form.videoRequireSpeech,
    videoMinWords: Number(form.videoMinWords),
    videoRelevanceThreshold: Number(form.videoRelevanceThreshold),
    videoLanguageMode: form.videoLanguageMode,
    videoTranslateEnabled: form.videoTranslateEnabled,
    videoTtsEnabled: form.videoTtsEnabled,
    videoDownloadMode: form.videoDownloadMode,
    videoTranscribeSeconds: Number(form.videoTranscribeSeconds),
  };
}

function formatDateTime(value: string | null | undefined, timeZone?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: timeZone || undefined,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString('ru-RU');
  }
}

function formatBytes(value: number | null | undefined): string {
  const bytes = Number(value) || 0;
  if (bytes <= 0) return '';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 || size >= 10 ? Math.round(size) : size.toFixed(1);
  return `${rounded} ${units[unit]}`;
}

function torrentKey(item: TorrentSearchResult): string {
  return `${item.source}:${item.provider}:${item.id}`;
}

function notificationParams(params: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params || {})) {
    if (typeof value === 'number') out[key] = value;
    else if (value !== null && value !== undefined) out[key] = String(value);
  }
  return out;
}

export default function ContentAdminPage({ token }: { token: string | null }) {
  const toast = useToast();
  const toastSuccess = useCallback((message: string) => toast(message), [toast]);
  const toastError = useCallback((message: string) => toast(message, 'error'), [toast]);
  const [channels, setChannels] = useState<ContentChannel[]>([]);
  const [provider, setProvider] = useState<ContentProviderInfo | null>(null);
  const [channelId, setChannelId] = useState<number | null>(null);
  const [section, setSection] = useState<Section>('posts');
  const [month, setMonth] = useState(currentMonthValue());
  const [posts, setPosts] = useState<ContentPost[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [notifications, setNotifications] = useState<ContentNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const [loading, setLoading] = useState(true);
  const [postsLoading, setPostsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [detail, setDetail] = useState<ContentPostDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [videoStatus, setVideoStatus] = useState<ContentVideoStatus | null>(null);
  const [videoCandidates, setVideoCandidates] = useState<ContentVideoCandidate[]>([]);
  const [candidateVisible, setCandidateVisible] = useState(10);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(window.localStorage.getItem('contentAdmin.sections') || '{}') as Record<
        string,
        boolean
      >;
    } catch {
      return {};
    }
  });
  const [videoDeleteBusy, setVideoDeleteBusy] = useState<number | null>(null);
  const [candidateBusy, setCandidateBusy] = useState<number | null>(null);
  const [videoStatusLoading, setVideoStatusLoading] = useState(false);
  const [videoStatusError, setVideoStatusError] = useState<string | null>(null);
  const [assignVideoId, setAssignVideoId] = useState('');
  const [videoTestQuery, setVideoTestQuery] = useState('');
  const [videoTestBusy, setVideoTestBusy] = useState(false);
  const [videoTestResult, setVideoTestResult] = useState<{
    queries: string[];
    candidates: {
      pageUrl: string;
      videoUrl: string;
      site: string;
      author: string;
      title: string;
      attributionRequired: boolean;
      license: string;
    }[];
    errors: { url: string; error: string }[];
  } | null>(null);
  const [videoAnalyzeUrl, setVideoAnalyzeUrl] = useState('');
  const [videoAnalyzeBusy, setVideoAnalyzeBusy] = useState(false);
  const [videoAnalyzeResult, setVideoAnalyzeResult] = useState<Record<string, unknown> | null>(null);
  const [videoQueueBusy, setVideoQueueBusy] = useState(false);
  const [videoQueueResult, setVideoQueueResult] = useState<Record<string, unknown> | null>(null);
  const [torrentQuery, setTorrentQuery] = useState('');
  const [torrentSearchBusy, setTorrentSearchBusy] = useState(false);
  const [torrentSearchError, setTorrentSearchError] = useState<string | null>(null);
  const [torrentSearchResult, setTorrentSearchResult] = useState<TorrentSearchResponse | null>(null);
  const [torrentDownloadingKey, setTorrentDownloadingKey] = useState<string | null>(null);
  const [torrentDownloadMessage, setTorrentDownloadMessage] = useState<string | null>(null);
  const [torrentDownloadError, setTorrentDownloadError] = useState<string | null>(null);
  const [formTopic, setFormTopic] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formText, setFormText] = useState('');
  const [formCtype, setFormCtype] = useState<ContentPostDetail['ctype']>('post');
  const screenshotInputRef = useRef<HTMLInputElement | null>(null);

  const [settingsForm, setSettingsForm] = useState<SettingsForm | null>(null);
  const [addChannelOpen, setAddChannelOpen] = useState(false);
  const [newChannel, setNewChannel] = useState({ title: '', maxChatId: '', link: '' });

  const activeChannel = useMemo(
    () => channels.find((channel) => channel.id === channelId) || null,
    [channels, channelId]
  );
  const activeTimezone = activeChannel?.timezone;

  const loadChannels = useCallback(async () => {
    const response = await getContentChannels(token);
    setProvider(response.provider);
    setChannels(response.channels);
    setChannelId((current) => {
      if (current && response.channels.some((channel) => channel.id === current)) return current;
      return response.channels[0]?.id ?? null;
    });
  }, [token]);

  const loadNotifications = useCallback(async () => {
    if (!channelId) return;
    const response = await getContentNotifications(token, channelId);
    setNotifications(response.notifications);
    setUnreadCount(response.unreadCount);
  }, [token, channelId]);

  const loadPosts = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!channelId) return;
      if (!options.silent) setPostsLoading(true);
      try {
        const response = await getContentPosts(token, channelId, month);
        setPosts(response.posts);
      } finally {
        if (!options.silent) setPostsLoading(false);
      }
    },
    [token, channelId, month]
  );

  const loadVideoStatus = useCallback(async () => {
    if (!channelId) return;
    setVideoStatusLoading(true);
    setVideoStatusError(null);
    try {
      const [result, candidatesResult] = await Promise.all([
        getContentVideoStatus(token, channelId),
        getContentVideoCandidates(token, channelId).catch(() => ({ candidates: [] })),
      ]);
      setVideoStatus(result);
      setVideoCandidates(candidatesResult.candidates || []);
    } catch (cause) {
      setVideoStatusError(localizeError(cause, 'errors.default'));
    } finally {
      setVideoStatusLoading(false);
    }
  }, [token, channelId]);

  useEffect(() => {
    if (!channelId) return undefined;
    void loadVideoStatus();
    const timer = window.setInterval(() => void loadVideoStatus(), 30_000);
    return () => window.clearInterval(timer);
  }, [channelId, loadVideoStatus]);

  const loadDetail = useCallback(
    async (postId: number, options: { silent?: boolean } = {}) => {
      if (!options.silent) setDetailLoading(true);
      try {
        const response = await getContentPost(token, postId);
        const post = response.post;
        setDetail(post);
        setFormTopic(post.topic);
        setFormTitle(post.title);
        setFormText(post.text);
        setFormCtype(post.ctype);
        if (!options.silent) setDetailLoading(false);
        if (post.hasMedia) {
          setMediaLoading(true);
          try {
            const blob = await fetchContentPostMedia(token, postId);
            const url = URL.createObjectURL(blob);
            setMediaUrl((previous) => {
              if (previous) URL.revokeObjectURL(previous);
              return url;
            });
          } catch {
            setMediaUrl((previous) => {
              if (previous) URL.revokeObjectURL(previous);
              return null;
            });
          } finally {
            setMediaLoading(false);
          }
        } else {
          setMediaLoading(false);
          setMediaUrl((previous) => {
            if (previous) URL.revokeObjectURL(previous);
            return null;
          });
        }
      } finally {
        if (!options.silent) setDetailLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadChannels()
      .catch((cause) => {
        if (!cancelled) setError(localizeError(cause, 'errors.default'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadChannels]);

  useEffect(() => {
    if (!activeChannel) {
      setSettingsForm(null);
      return;
    }
    setSettingsForm(channelToForm(activeChannel));
    setError(null);
    void loadPosts().catch((cause) => setError(localizeError(cause, 'errors.default')));
    void loadNotifications().catch(() => {});
  }, [activeChannel, loadPosts, loadNotifications]);

  useEffect(() => {
    if (section !== 'posts' || detail || !channelId) return undefined;
    const timer = window.setInterval(() => {
      void loadPosts({ silent: true }).catch(() => {});
      void loadNotifications().catch(() => {});
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [section, detail, channelId, loadPosts, loadNotifications]);

  useEffect(() => {
    if (!detail || !['generating', 'sending'].includes(detail.status)) return undefined;
    const timer = window.setInterval(() => {
      void loadDetail(detail.id, { silent: true }).catch(() => {});
      void loadPosts({ silent: true }).catch(() => {});
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [detail, loadDetail, loadPosts]);

  useEffect(
    () => () => {
      setMediaUrl((previous) => {
        if (previous) URL.revokeObjectURL(previous);
        return null;
      });
    },
    []
  );

  async function refreshAll() {
    setBusy('refresh');
    try {
      await loadChannels();
      if (channelId) {
        await loadPosts();
        await loadNotifications();
      }
      if (detail) await loadDetail(detail.id, { silent: true });
    } catch (cause) {
      setError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleCheckProvider() {
    if (!channelId) return;
    setBusy('provider');
    try {
      const result = await checkContentProvider(token, channelId);
      if (result.ok) {
        if (typeof result.balance === 'number') {
          toastSuccess(t('content.provider.balance', { balance: result.balance }));
        } else {
          toastSuccess(t('content.provider.balanceUnknown'));
        }
      } else {
        toastError(t('content.provider.checkFailed', { code: errorText(result.code, result.code || '') }));
      }
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleCreatePlan() {
    if (!channelId) return;
    setBusy('plan');
    try {
      await createContentPlan(token, channelId, month);
      toastSuccess(t('content.plan.started'));
      await loadNotifications();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  function openPost(id: number) {
    setSection('posts');
    setDetailLoading(true);
    void loadDetail(id)
      .catch((cause) => toastError(localizeError(cause, 'errors.default')))
      .finally(() => setDetailLoading(false));
  }

  function closePost() {
    setDetail(null);
    setMediaLoading(false);
    setMediaUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return null;
    });
    void loadPosts({ silent: true }).catch(() => {});
    void loadNotifications().catch(() => {});
  }

  async function handleSavePost() {
    if (!detail) return;
    setBusy('save');
    try {
      const result = await updateContentPost(token, detail.id, {
        topic: formTopic,
        title: formTitle,
        text: formText,
        ctype: formCtype,
      });
      toastSuccess(t('content.post.saved'));
      if (result.republishQueued) toastSuccess(t('content.post.republishQueued'));
      await loadDetail(detail.id, { silent: true });
      await loadPosts({ silent: true });
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleRegenerate() {
    if (!detail) return;
    setBusy('regenerate');
    try {
      const result = await regenerateContentPost(token, detail.id);
      toastSuccess(t('content.post.regenerateQueued'));
      if (result.republish) toastSuccess(t('content.post.republishQueued'));
      await loadDetail(detail.id, { silent: true });
      await loadPosts({ silent: true });
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleAssignVideo() {
    if (!detail || !assignVideoId) return;
    if (!window.confirm(t('content.post.assignVideoConfirm'))) return;
    setBusy('assign-video');
    try {
      await assignContentVideo(token, detail.id, Number(assignVideoId));
      toastSuccess(t('content.post.assignVideoQueued'));
      setAssignVideoId('');
      await loadDetail(detail.id, { silent: true });
      await loadPosts({ silent: true });
      await loadVideoStatus();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleRegenerateImage() {
    if (!detail) return;
    setBusy('regenerate-image');
    try {
      await regenerateContentImage(token, detail.id);
      toastSuccess(t('content.post.imageRegenerateQueued'));
      await loadDetail(detail.id, { silent: true });
      await loadPosts({ silent: true });
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handlePublish() {
    if (!detail) return;
    setBusy('publish');
    try {
      const result = await publishContentPost(token, detail.id);
      toastSuccess(t('content.post.publishQueued'));
      if (result.republish) toastSuccess(t('content.post.republishQueued'));
      await loadDetail(detail.id, { silent: true });
      await loadPosts({ silent: true });
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleDeletePost() {
    if (!detail) return;
    if (!window.confirm(t('content.post.deleteConfirm', { topic: detail.topic }))) return;
    setBusy('delete');
    try {
      await deleteContentPost(token, detail.id);
      toastSuccess(t('content.post.deleted'));
      closePost();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleScreenshot(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !detail) return;
    setBusy('screenshot');
    try {
      const result = await uploadContentScreenshot(token, detail.id, file);
      toastSuccess(t('content.post.uploaded'));
      if (result.republishQueued) toastSuccess(t('content.post.republishQueued'));
      await loadDetail(detail.id, { silent: true });
      await loadPosts({ silent: true });
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveSettings() {
    if (!activeChannel || !settingsForm) return;
    setBusy('settings');
    try {
      const result = await updateContentChannel(token, activeChannel.id, formToPatch(settingsForm));
      setChannels((current) =>
        current.map((channel) => (channel.id === result.channel.id ? result.channel : channel))
      );
      setSettingsForm(channelToForm(result.channel));
      toastSuccess(t('content.settings.saved'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleAddChannel() {
    if (!newChannel.title.trim() || !newChannel.maxChatId.trim()) return;
    setBusy('add-channel');
    try {
      const result = await createContentChannel(token, {
        title: newChannel.title.trim(),
        maxChatId: newChannel.maxChatId.trim(),
        link: newChannel.link.trim(),
      });
      setChannels((current) => [...current, result.channel]);
      setChannelId(result.channel.id);
      setNewChannel({ title: '', maxChatId: '', link: '' });
      setAddChannelOpen(false);
      toastSuccess(t('content.settings.channelCreated'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleDeleteChannel() {
    if (!activeChannel) return;
    if (!window.confirm(t('content.settings.deleteChannelConfirm', { title: activeChannel.title }))) return;
    setBusy('delete-channel');
    try {
      await deleteContentChannel(token, activeChannel.id);
      toastSuccess(t('content.settings.channelDeleted'));
      setDetail(null);
      await loadChannels();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function handleTorrentSearch() {
    const query = torrentQuery.trim();
    if (!query) return;
    setTorrentSearchBusy(true);
    setTorrentSearchError(null);
    setTorrentDownloadMessage(null);
    setTorrentDownloadError(null);
    try {
      const result = await searchAdminTorrents(token, query, 20);
      setTorrentSearchResult(result);
    } catch (cause) {
      setTorrentSearchError(localizeError(cause, 'errors.default'));
      setTorrentSearchResult(null);
    } finally {
      setTorrentSearchBusy(false);
    }
  }

  async function handleTorrentDownload(item: TorrentSearchResult) {
    const key = torrentKey(item);
    if (!window.confirm(t('content.torrents.downloadConfirm', { title: item.title }))) return;
    setTorrentDownloadingKey(key);
    setTorrentDownloadError(null);
    setTorrentDownloadMessage(null);
    try {
      const result = await downloadAdminTorrent(token, {
        source: item.source,
        provider: item.provider,
        id: item.id,
        title: item.title,
        sizeBytes: item.sizeBytes || undefined,
        magnet: item.magnet || undefined,
        torrentUrl: item.torrentUrl || undefined,
      });
      const message = t(
        result.usedMagnet ? 'content.torrents.downloadedMagnet' : 'content.torrents.downloaded',
        {
          title: result.title || item.title,
          hash: result.hash || item.hash || '',
        }
      );
      setTorrentDownloadMessage(message);
      toastSuccess(message);
    } catch (cause) {
      const message = localizeError(cause, 'errors.default');
      setTorrentDownloadError(message);
      toastError(message);
    } finally {
      setTorrentDownloadingKey(null);
    }
  }

  async function handleMarkRead() {
    if (!channelId) return;
    try {
      await markContentNotificationsRead(token, { channelId, all: true });
      await loadNotifications();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    }
  }

  function updateSettings<K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) {
    setSettingsForm((current) => (current ? { ...current, [key]: value } : current));
  }

  if (loading) return <p className="muted">{t('common.loading')}</p>;
  if (!channels.length) {
    return <p className="muted">{t('common.empty')}</p>;
  }

  const filteredPosts =
    statusFilter === 'all' ? posts : posts.filter((post) => post.status === statusFilter);
  const counts = {
    total: posts.length,
    planned: posts.filter((post) => post.status === 'planned').length,
    ready: posts.filter((post) => post.status === 'ready').length,
    sent: posts.filter((post) => post.status === 'sent').length,
    failed: posts.filter((post) => post.status === 'failed').length,
  };
  const detailBusy = Boolean(detail && ['generating', 'sending'].includes(detail.status));
  const readyVideos = (videoStatus?.queue || []).filter((item) => item.status === 'ready');

  function isSectionOpen(key: string, fallback: boolean) {
    return openSections[key] ?? fallback;
  }

  function toggleSection(key: string, fallback: boolean) {
    setOpenSections((current) => {
      const next = { ...current, [key]: !(current[key] ?? fallback) };
      try {
        window.localStorage.setItem('contentAdmin.sections', JSON.stringify(next));
      } catch {
        // ignore storage failures
      }
      return next;
    });
  }

  async function handleRejectQueueVideo(id: number) {
    if (!window.confirm(t('content.videoStatus.deleteConfirm'))) return;
    setVideoDeleteBusy(id);
    try {
      await deleteContentVideoQueueItem(token, id);
      await loadVideoStatus();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setVideoDeleteBusy(null);
    }
  }

  async function handleCandidateAction(id: number, action: 'approve' | 'reject') {
    if (!channelId) return;
    setCandidateBusy(id);
    try {
      if (action === 'approve') {
        await approveContentVideoCandidate(token, channelId, id);
      } else {
        await rejectContentVideoCandidate(token, channelId, id);
      }
      await loadVideoStatus();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setCandidateBusy(null);
    }
  }

  return (
    <div className="content-admin">
      <div className="content-toolbar">
        <label className="content-inline">
          <span>{t('content.channel')}</span>
          <select
            value={channelId ?? ''}
            onChange={(event) => {
              setDetail(null);
              setChannelId(Number(event.target.value));
            }}
          >
            {channels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.title} ({channel.maxChatId})
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="secondary-button"
          disabled={busy === 'refresh'}
          onClick={() => void refreshAll()}
        >
          {t('common.refresh')}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={busy === 'provider'}
          onClick={() => void handleCheckProvider()}
        >
          {busy === 'provider' ? t('content.provider.checking') : t('content.provider.check')}
        </button>
        <span className={provider?.configured ? 'success' : 'error'}>
          {provider?.configured ? t('content.provider.configured') : t('content.provider.missing')}
        </span>
        <button
          type="button"
          className="secondary-button content-notifications-toggle"
          onClick={() => setShowNotifications((current) => !current)}
        >
          {t('content.notifications')}
          {unreadCount > 0 ? ` (${unreadCount})` : ''}
        </button>
      </div>

      {error ? <p className="error">{error}</p> : null}

      {showNotifications ? (
        <div className="content-card">
          <div className="content-card-head">
            <strong>{t('content.notifications')}</strong>
            <span className="muted">{t('content.notifications.unread', { count: unreadCount })}</span>
            <button
              type="button"
              className="secondary-button"
              disabled={unreadCount === 0}
              onClick={() => void handleMarkRead()}
            >
              {t('content.notifications.markRead')}
            </button>
          </div>
          {notifications.length === 0 ? (
            <p className="muted">{t('content.notifications.empty')}</p>
          ) : (
            <ul className="content-notifications">
              {notifications.map((item) => (
                <li key={item.id} className={`notification-${item.level}${item.readAt ? '' : ' unread'}`}>
                  <time>{formatDateTime(item.createdAt, activeTimezone)}</time>
                  <span>
                    {t(`content.notifications.code.${item.code}`, {
                      ...notificationParams(item.params),
                      reason: errorText(
                        String(item.params?.reason || ''),
                        String(item.params?.reason || '')
                      ),
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <nav className="admin-tabs">
        <button
          type="button"
          className={section === 'posts' ? 'active' : ''}
          onClick={() => {
            setDetail(null);
            setSection('posts');
          }}
        >
          {t('content.section.posts')}
        </button>
        <button
          type="button"
          className={section === 'recurring' ? 'active' : ''}
          onClick={() => {
            setDetail(null);
            setSection('recurring');
          }}
        >
          {t('content.section.recurring')}
        </button>
        <button
          type="button"
          className={section === 'settings' ? 'active' : ''}
          onClick={() => setSection('settings')}
        >
          {t('content.section.settings')}
        </button>
        <button
          type="button"
          className={section === 'help' ? 'active' : ''}
          onClick={() => setSection('help')}
        >
          {t('content.section.help')}
        </button>
      </nav>

      {section === 'posts' && detail ? (
        <div className="content-card">
          <div className="content-card-head">
            <button type="button" className="link-button" onClick={closePost}>
              ← {t('content.post.back')}
            </button>
            <span className={`status-badge status-${detail.status}`}>
              {t(`content.status.${detail.status}`)}
            </span>
            {detail.isManifest ? <span className="badge badge-admin">{t('content.badge.manifest')}</span> : null}
            {detail.pinned ? <span className="badge">{t('content.badge.pinned')}</span> : null}
            <span className="muted">{t('content.post.version', { version: detail.version })}</span>
          </div>
          {detail.status === 'sending' && String(detail.mediaMime || '').startsWith('video/') ? (
            <div className="content-upload-progress">
              <progress max={100} value={detail.uploadProgress || 0} />
              <span>{t('content.post.uploadProgress', { percent: detail.uploadProgress || 0 })}</span>
              {detail.uploadStage ? (
                <span className="muted"> · {t(`content.post.uploadStage.${detail.uploadStage}`)}</span>
              ) : null}
            </div>
          ) : null}
          {detailLoading ? <p className="muted">{t('common.loading')}</p> : null}
          <p className="muted">
            {t('content.post.publishAt', {
              date: formatDateTime(detail.publishAt, activeTimezone),
            })}
          </p>
          {detail.error ? (
            <p className="error">{t('content.post.error', { error: detail.error })}</p>
          ) : null}
          {detailBusy ? <p className="sync-notice">{t('content.post.busyHint')}</p> : null}
          <div className="content-grid">
            <label>
              {t('content.post.topic')}
              <input
                value={formTopic}
                disabled={detailBusy}
                onChange={(event) => setFormTopic(event.target.value)}
              />
            </label>
            <label>
              {t('content.post.ctype')}
              <select
                value={formCtype}
                disabled={detailBusy}
                onChange={(event) => setFormCtype(event.target.value as ContentPostDetail['ctype'])}
              >
                <option value="post">{t('content.type.post')}</option>
                <option value="screenshot">{t('content.type.screenshot')}</option>
                <option value="scheme">{t('content.type.scheme')}</option>
              </select>
            </label>
          </div>
          <label>
            {t('content.post.title')}
            <input
              value={formTitle}
              disabled={detailBusy}
              onChange={(event) => setFormTitle(event.target.value)}
            />
          </label>
          <label>
            {t('content.post.text')} ({formText.length}/3500)
            <textarea
              rows={12}
              value={formText}
              disabled={detailBusy}
              onChange={(event) => setFormText(event.target.value)}
            />
          </label>
          <div className="content-actions">
            <button
              type="button"
              disabled={detailBusy || busy === 'save'}
              onClick={() => void handleSavePost()}
            >
              {busy === 'save' ? t('content.post.saving') : t('content.post.save')}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={detailBusy || busy === 'regenerate'}
              onClick={() => void handleRegenerate()}
            >
              {t('content.post.regenerate')}
            </button>
            {detail.ctype === 'post' || (detail.ctype === 'screenshot' && !detail.hasMedia) ? (
              <button
                type="button"
                className="secondary-button"
                disabled={detailBusy || busy === 'regenerate-image'}
                onClick={() => void handleRegenerateImage()}
              >
                {t('content.post.regenerateImage')}
              </button>
            ) : null}
            <button
              type="button"
              className="secondary-button"
              disabled={detailBusy || busy === 'publish'}
              onClick={() => void handlePublish()}
            >
              {detail.status === 'sent' ? t('content.post.republish') : t('content.post.publish')}
            </button>
            {detail.ctype === 'screenshot' ? (
              <>
                <input
                  ref={screenshotInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(event) => void handleScreenshot(event)}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={detailBusy || busy === 'screenshot'}
                  onClick={() => screenshotInputRef.current?.click()}
                >
                  {busy === 'screenshot' ? t('content.post.uploading') : t('content.post.upload')}
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="danger-button"
              disabled={busy === 'delete'}
              onClick={() => void handleDeletePost()}
            >
              {t('content.post.delete')}
            </button>
          </div>
          <p className="muted">
            {t('content.post.attempts', {
              gen: detail.generationAttempts,
              send: detail.sendAttempts,
            })}
            {detail.retryAt
              ? ` · ${t('content.post.retryAt', { date: formatDateTime(detail.retryAt, activeTimezone) })}`
              : ''}
            {detail.sentAt
              ? ` · ${t('content.post.sentAt', { date: formatDateTime(detail.sentAt, activeTimezone) })}`
              : ''}
            {detail.maxMessageId ? ` · ${t('content.post.messageId', { id: detail.maxMessageId })}` : ''}
          </p>
          <div className="content-media">
            <strong>{t('content.post.media')}</strong>
            {mediaLoading ? (
              <p className="muted">{t('content.post.mediaLoading')}</p>
            ) : mediaUrl ? (
              String(detail.mediaMime || '').startsWith('video/') ? (
                <video src={mediaUrl} controls muted playsInline />
              ) : (
                <img src={mediaUrl} alt={detail.topic} />
              )
            ) : (
              <p className="muted">{t('content.post.noMedia')}</p>
            )}
            {detail.imageMeta?.search?.sourceUrl ? (
              <p className="muted">
                {t('content.post.photoSource')}:{' '}
                <a href={detail.imageMeta.search.sourceUrl} target="_blank" rel="noreferrer">
                  {detail.imageMeta.search.author ||
                    detail.imageMeta.search.sourceSite ||
                    detail.imageMeta.search.provider}
                </a>
                {detail.imageMeta.search.license ? ` · ${detail.imageMeta.search.license}` : ''}
              </p>
            ) : null}
          </div>
          <div className="content-plan-row">
            <label>
              {t('content.post.assignVideo')}
              <select value={assignVideoId} onChange={(event) => setAssignVideoId(event.target.value)}>
                <option value="">{t('content.post.assignVideoPlaceholder')}</option>
                {readyVideos.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title || `#${item.id}`}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="secondary-button"
              disabled={!assignVideoId || detailBusy || busy === 'assign-video'}
              onClick={() => void handleAssignVideo()}
            >
              {busy === 'assign-video' ? t('content.post.assigningVideo') : t('content.post.assignVideoSubmit')}
            </button>
          </div>
          <div className="content-versions">
            <strong>{t('content.post.versions')}</strong>
            {detail.versions.length === 0 ? (
              <p className="muted">{t('content.post.versions.empty')}</p>
            ) : (
              <ul>
                {detail.versions.map((version) => (
                  <li key={version.id}>
                    {t('content.post.versionItem', {
                      version: version.version,
                      date: formatDateTime(version.createdAt, activeTimezone),
                      preview: version.textPreview || version.topic,
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {section === 'posts' && !detail ? (
        <div className="content-card">
          <div className="content-card-head">
            <h3>{t('content.videoStatus.title')}</h3>
            <button
              type="button"
              className="secondary-button"
              disabled={videoStatusLoading}
              onClick={() => void loadVideoStatus()}
            >
              {videoStatusLoading ? t('common.loading') : t('content.videoStatus.refresh')}
            </button>
          </div>
          {videoStatusError ? <p className="error">{videoStatusError}</p> : null}
          {videoStatus ? (
            <>
              <p className="muted">
                {t('content.videoStatus.summary', {
                  ready: videoStatus.counts.ready,
                  target: videoStatus.counts.target,
                  assigned: videoStatus.counts.assigned,
                  height: videoStatus.settings.videoMaxHeight,
                  mode: videoStatus.settings.videoDownloadMode,
                })}
              </p>
              <button
                type="button"
                className="section-toggle"
                onClick={() => toggleSection('videoQueue', true)}
              >
                <span className="chevron">{isSectionOpen('videoQueue', true) ? '▾' : '▸'}</span>
                <h4>{t('content.videoStatus.queueTitle', { count: videoStatus.queue.length })}</h4>
              </button>
              {isSectionOpen('videoQueue', true) ? (
                videoStatus.queue.length === 0 ? (
                  <p className="muted">{t('content.videoStatus.queueEmpty')}</p>
                ) : (
                  <table className="content-table compact">
                    <colgroup>
                      <col style={{ width: '19%' }} />
                      <col style={{ width: '27%' }} />
                      <col style={{ width: '8%' }} />
                      <col style={{ width: '9%' }} />
                      <col style={{ width: '8%' }} />
                      <col style={{ width: '12%' }} />
                      <col style={{ width: '6%' }} />
                      <col style={{ width: '11%' }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>{t('content.videoStatus.col.title')}</th>
                        <th>{t('content.videoStatus.col.post')}</th>
                        <th>{t('content.videoStatus.col.status')}</th>
                        <th>{t('content.videoStatus.col.source')}</th>
                        <th>{t('content.videoStatus.col.duration')}</th>
                        <th>{t('content.videoStatus.col.compression')}</th>
                        <th>{t('content.videoStatus.col.preview')}</th>
                        <th>{t('content.videoStatus.col.actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {videoStatus.queue.map((item) => {
                        const titleText = item.title || `#${item.id}`;
                        const slotText = item.post
                          ? `#${item.post.id} ${item.post.topic}${item.post.publishAt ? ` · ${formatDateTime(item.post.publishAt, activeTimezone)}` : ''}`
                          : item.slot
                            ? t('content.videoStatus.plannedSlot', {
                                id: item.slot.id,
                                topic: item.slot.topic,
                                date: item.slot.publishAt
                                  ? formatDateTime(item.slot.publishAt, activeTimezone)
                                  : '',
                              })
                            : t('content.videoStatus.free');
                        const compressionText = item.compression
                          ? `${item.compression.height || '—'}p · ${item.compression.passes || 0} pass · ${formatBytes(item.compression.size) || '—'}`
                          : item.mediaMime || '—';
                        return (
                          <tr key={item.id}>
                            <td title={titleText}>{titleText}</td>
                            <td title={slotText}>{slotText}</td>
                            <td>{t(`content.videoStatus.status.${item.status}` as const)}</td>
                            <td title={item.sourceSite || ''}>{item.sourceSite || '—'}</td>
                            <td>{item.durationSeconds ? `${Math.round(item.durationSeconds)} c` : '—'}</td>
                            <td title={compressionText}>{compressionText}</td>
                            <td>
                              {item.previewUrl ? (
                                <a href={item.previewUrl} target="_blank" rel="noreferrer">
                                  {t('content.videoStatus.watch')}
                                </a>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={videoDeleteBusy === item.id}
                                onClick={() => void handleRejectQueueVideo(item.id)}
                              >
                                {videoDeleteBusy === item.id
                                  ? t('common.loading')
                                  : t('content.videoStatus.reject')}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )
              ) : null}
              <button
                type="button"
                className="section-toggle"
                onClick={() => toggleSection('videoCandidates', false)}
              >
                <span className="chevron">{isSectionOpen('videoCandidates', false) ? '▾' : '▸'}</span>
                <h4>{t('content.videoStatus.candidatesTitle', { count: videoCandidates.length })}</h4>
              </button>
              {isSectionOpen('videoCandidates', false) ? (
                <>
                  <p className="muted">{t('content.videoStatus.candidatesHint')}</p>
                  {videoCandidates.length === 0 ? (
                    <p className="muted">{t('content.videoStatus.candidatesEmpty')}</p>
                  ) : (
                    <>
                      <table className="content-table compact">
                        <colgroup>
                          <col style={{ width: '34%' }} />
                          <col style={{ width: '9%' }} />
                          <col style={{ width: '20%' }} />
                          <col style={{ width: '13%' }} />
                          <col style={{ width: '24%' }} />
                        </colgroup>
                        <thead>
                          <tr>
                            <th>{t('content.videoStatus.col.title')}</th>
                            <th>{t('content.videoStatus.col.original')}</th>
                            <th>{t('content.videoStatus.col.source')}</th>
                            <th>{t('content.videoStatus.col.found')}</th>
                            <th>{t('content.videoStatus.col.actions')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {videoCandidates.slice(0, candidateVisible).map((candidate) => {
                            const titleText = candidate.title || `#${candidate.id}`;
                            const sourceText =
                              candidate.sourceType === 'torrent'
                                ? `торрент${candidate.sourceSite ? ` · ${candidate.sourceSite}` : ''}`
                                : candidate.sourceSite || 'видео';
                            const seedersText =
                              candidate.seeders !== null ? ` · сиды ${candidate.seeders}` : '';
                            return (
                              <tr key={candidate.id}>
                                <td title={titleText}>{titleText}</td>
                                <td>
                                  {candidate.sourceUrl ? (
                                    <a href={candidate.sourceUrl} target="_blank" rel="noreferrer">
                                      {t('content.videoStatus.openOriginal')}
                                    </a>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td title={`${sourceText}${seedersText}`}>
                                  {sourceText}
                                  {seedersText}
                                </td>
                                <td>{formatDateTime(candidate.createdAt, activeTimezone)}</td>
                                <td>
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    disabled={candidateBusy === candidate.id}
                                    onClick={() => void handleCandidateAction(candidate.id, 'approve')}
                                  >
                                    {t('content.videoStatus.approve')}
                                  </button>{' '}
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    disabled={candidateBusy === candidate.id}
                                    onClick={() => void handleCandidateAction(candidate.id, 'reject')}
                                  >
                                    {t('content.videoStatus.reject')}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      {videoCandidates.length > candidateVisible ? (
                        <button
                          type="button"
                          className="secondary-button content-show-more"
                          onClick={() => setCandidateVisible((value) => value + 10)}
                        >
                          {t('content.videoStatus.showMore', {
                            count: videoCandidates.length - candidateVisible,
                          })}
                        </button>
                      ) : null}
                    </>
                  )}
                </>
              ) : null}
              <button
                type="button"
                className="section-toggle"
                onClick={() => toggleSection('videoPosts', false)}
              >
                <span className="chevron">{isSectionOpen('videoPosts', false) ? '▾' : '▸'}</span>
                <h4>{t('content.videoStatus.postsTitle', { count: videoStatus.posts.length })}</h4>
              </button>
              {isSectionOpen('videoPosts', false) ? (
                videoStatus.posts.length === 0 ? (
                  <p className="muted">{t('content.videoStatus.postsEmpty')}</p>
                ) : (
                  <table className="content-table compact">
                    <colgroup>
                      <col style={{ width: '7%' }} />
                      <col style={{ width: '13%' }} />
                      <col style={{ width: '50%' }} />
                      <col style={{ width: '12%' }} />
                      <col style={{ width: '18%' }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>{t('content.videoStatus.col.publishAt')}</th>
                        <th>{t('content.videoStatus.col.topic')}</th>
                        <th>{t('content.videoStatus.col.status')}</th>
                        <th>{t('content.videoStatus.col.video')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {videoStatus.posts.map((post) => {
                        const videoText =
                          post.status === 'sending' && post.hasVideo
                            ? t('content.post.uploadProgress', { percent: post.uploadProgress || 0 })
                            : post.hasVideo
                              ? t('content.videoStatus.hasVideo')
                              : post.fallback
                                ? t('content.videoStatus.fallback')
                                : post.error
                                  ? t('content.videoStatus.waitingRetry', { error: post.error })
                                  : t('content.videoStatus.waiting');
                        return (
                          <tr key={post.id}>
                            <td>{post.id}</td>
                            <td>{formatDateTime(post.publishAt, activeTimezone)}</td>
                            <td title={post.topic}>{post.topic}</td>
                            <td>{post.status}</td>
                            <td title={videoText}>{videoText}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )
              ) : null}
            </>
          ) : videoStatusLoading ? (
            <p className="muted">{t('common.loading')}</p>
          ) : null}
        </div>
      ) : null}

      {section === 'posts' && !detail ? (
        <div className="content-card">
          <button
            type="button"
            className="section-toggle"
            onClick={() => toggleSection('postList', false)}
          >
            <span className="chevron">{isSectionOpen('postList', false) ? '▾' : '▸'}</span>
            <h4>{t('content.postList.title', { count: posts.length })}</h4>
          </button>
          {isSectionOpen('postList', false) ? (
            <>
          <div className="content-plan-row">
            <label>
              {t('content.plan.month')}
              <input type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
            </label>
            <button type="button" disabled={busy === 'plan'} onClick={() => void handleCreatePlan()}>
              {busy === 'plan' ? t('content.plan.creating') : t('content.plan.create')}
            </button>
            <label>
              {t('content.filter.status')}
              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
              >
                <option value="all">{t('content.filter.all')}</option>
                {ALL_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {t(`content.status.${status}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted">
            {t('content.plan.stats', {
              total: counts.total,
              planned: counts.planned,
              ready: counts.ready,
              sent: counts.sent,
              failed: counts.failed,
            })}
          </p>
          {postsLoading ? <p className="muted">{t('common.loading')}</p> : null}
          {!postsLoading && posts.length === 0 ? (
            <p className="muted">{t('content.plan.empty')}</p>
          ) : (
            <table className="content-table compact">
              <colgroup>
                <col style={{ width: '6%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '53%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '9%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>{t('content.table.id')}</th>
                  <th>{t('content.table.date')}</th>
                  <th>{t('content.table.topic')}</th>
                  <th>{t('content.table.type')}</th>
                  <th>{t('content.table.status')}</th>
                  <th>{t('content.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredPosts.map((post) => {
                  const topicText = `${post.isManifest ? `${t('content.badge.manifest')} ` : ''}${post.topic}`;
                  return (
                    <tr key={post.id}>
                      <td>{post.id}</td>
                      <td>{formatDateTime(post.publishAt, activeTimezone)}</td>
                      <td title={topicText}>
                        {post.isManifest ? (
                          <span className="badge badge-admin">{t('content.badge.manifest')}</span>
                        ) : null}{' '}
                        {post.topic}
                      </td>
                      <td>{t(`content.type.${post.ctype}`)}</td>
                      <td>
                        <span className={`status-badge status-${post.status}`}>
                          {t(`content.status.${post.status}`)}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => openPost(post.id)}
                        >
                          {t('content.table.open')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
            </>
          ) : null}
        </div>
      ) : null}

      {section === 'recurring' ? <RecurringAdminSection token={token} /> : null}

      {section === 'settings' && settingsForm && activeChannel ? (
        <div className="content-card">
          <h2>{t('content.settings.title')}</h2>
          <h3>{t('content.settings.basics')}</h3>
          <div className="content-grid">
            <label>
              {t('content.settings.titleField')}
              <input
                value={settingsForm.title}
                onChange={(event) => updateSettings('title', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.maxChatId')}
              <input
                value={settingsForm.maxChatId}
                onChange={(event) => updateSettings('maxChatId', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.link')}
              <input
                value={settingsForm.link}
                onChange={(event) => updateSettings('link', event.target.value)}
              />
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.enabled}
                onChange={(event) => updateSettings('enabled', event.target.checked)}
              />
              {t('content.settings.enabled')}
            </label>
          </div>

          <h3>{t('content.settings.schedule')}</h3>
          <div className="content-grid">
            <label>
              {t('content.settings.timezone')}
              <input
                value={settingsForm.timezone}
                onChange={(event) => updateSettings('timezone', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.times')}
              <input
                value={settingsForm.timesText}
                onChange={(event) => updateSettings('timesText', event.target.value)}
              />
            </label>
            <div className="content-days">
              <span>{t('content.settings.days')}</span>
              <div className="content-days-list">
                {ALL_DAYS.map((day) => (
                  <label key={day} className="check compact">
                    <input
                      type="checkbox"
                      checked={settingsForm.days.includes(day)}
                      onChange={(event) => {
                        const current = new Set(settingsForm.days);
                        if (event.target.checked) current.add(day);
                        else current.delete(day);
                        updateSettings('days', [...current].sort((a, b) => a - b));
                      }}
                    />
                    {t(`content.settings.day.${day}`)}
                  </label>
                ))}
              </div>
            </div>
            <label>
              {t('content.settings.postsPerMonth')}
              <input
                type="number"
                min={0}
                value={settingsForm.postsPerMonth}
                onChange={(event) => updateSettings('postsPerMonth', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.dailyCap')}
              <input
                type="number"
                min={0}
                value={settingsForm.dailyCap}
                onChange={(event) => updateSettings('dailyCap', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.leadHours')}
              <input
                type="number"
                min={1}
                value={settingsForm.generationLeadHours}
                onChange={(event) => updateSettings('generationLeadHours', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.retryDelays')}
              <input
                value={settingsForm.retryDelays}
                onChange={(event) => updateSettings('retryDelays', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.maxAttempts')}
              <input
                type="number"
                min={1}
                value={settingsForm.maxAttempts}
                onChange={(event) => updateSettings('maxAttempts', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.staleMinutes')}
              <input
                type="number"
                min={5}
                value={settingsForm.staleAfterMinutes}
                onChange={(event) => updateSettings('staleAfterMinutes', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.imageSize')}
              <input
                value={settingsForm.imageSize}
                onChange={(event) => updateSettings('imageSize', event.target.value)}
              />
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.useFewshot}
                onChange={(event) => updateSettings('useFewshot', event.target.checked)}
              />
              {t('content.settings.useFewshot')}
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.webAnalysisEnabled}
                onChange={(event) => updateSettings('webAnalysisEnabled', event.target.checked)}
              />
              {t('content.settings.webAnalysis')}
            </label>
            <label>
              {t('content.settings.searchQueryTemplate')}
              <input
                value={settingsForm.searchQueryTemplate}
                onChange={(event) => updateSettings('searchQueryTemplate', event.target.value)}
              />
            </label>
          </div>

          <h3>{t('content.settings.video')}</h3>
          <div className="content-grid">
            <label>
              {t('content.settings.videoPostsPerDay')}
              <input
                type="number"
                min={0}
                max={10}
                value={settingsForm.videoPostsPerDay}
                onChange={(event) => updateSettings('videoPostsPerDay', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoSlots')}
              <input
                value={settingsForm.videoSlotsText}
                onChange={(event) => updateSettings('videoSlotsText', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoSearchMode')}
              <select
                value={settingsForm.videoSearchMode}
                onChange={(event) => updateSettings('videoSearchMode', event.target.value)}
              >
                <option value="all">{t('content.settings.videoSearchMode.all')}</option>
                <option value="plusvibe">PlusVibe Web Search</option>
                <option value="web">DuckDuckGo / веб-поиск</option>
                <option value="sites">Фиксированные сайты</option>
              </select>
            </label>
            <label>
              {t('content.settings.videoSites')}
              <textarea
                rows={2}
                value={settingsForm.videoSites}
                onChange={(event) => updateSettings('videoSites', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoResults')}
              <input
                type="number"
                min={1}
                max={20}
                value={settingsForm.videoSearchResults}
                onChange={(event) => updateSettings('videoSearchResults', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoAttempts')}
              <input
                type="number"
                min={1}
                max={10}
                value={settingsForm.videoMaxAttempts}
                onChange={(event) => updateSettings('videoMaxAttempts', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoMinSeconds')}
              <input
                type="number"
                min={0}
                value={settingsForm.videoMinSeconds}
                onChange={(event) => updateSettings('videoMinSeconds', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoMaxSeconds')}
              <input
                type="number"
                min={3}
                value={settingsForm.videoMaxSeconds}
                onChange={(event) => updateSettings('videoMaxSeconds', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoProcessMode')}
              <select
                value={settingsForm.videoProcessMode}
                onChange={(event) => updateSettings('videoProcessMode', event.target.value)}
              >
                <option value="transcode">{t('content.settings.videoProcess.transcode')}</option>
                <option value="fallback">{t('content.settings.videoProcess.fallback')}</option>
                <option value="skip">{t('content.settings.videoProcess.skip')}</option>
              </select>
            </label>
            <label>
              {t('content.settings.videoAttributionMode')}
              <select
                value={settingsForm.videoAttributionMode}
                onChange={(event) => updateSettings('videoAttributionMode', event.target.value)}
              >
                <option value="auto">{t('content.settings.videoAttribution.auto')}</option>
                <option value="always">{t('content.settings.videoAttribution.always')}</option>
                <option value="never">{t('content.settings.videoAttribution.never')}</option>
              </select>
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.videoWhitelistOnly}
                onChange={(event) => updateSettings('videoWhitelistOnly', event.target.checked)}
              />
              {t('content.settings.videoWhitelistOnly')}
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.videoFallbackCover}
                onChange={(event) => updateSettings('videoFallbackCover', event.target.checked)}
              />
              {t('content.settings.videoFallbackCover')}
            </label>
            <label>
              {t('content.settings.videoWhitelistSources')}
              <textarea
                rows={3}
                value={settingsForm.videoWhitelistSources}
                onChange={(event) => updateSettings('videoWhitelistSources', event.target.value)}
              />
              <small className="muted">{t('content.settings.videoWhitelistHint')}</small>
              <span className="ads-preset-row">
                <small>{t('content.settings.videoWhitelistPresets')}</small>
                {['pexels.com', 'pixabay.com', 'mixkit.co', 'coverr.co'].map((domain) => (
                  <button
                    key={domain}
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      const current = settingsForm.videoWhitelistSources
                        .split(/[\n,;]+/)
                        .map((item) => item.trim())
                        .filter(Boolean);
                      if (!current.includes(domain)) {
                        updateSettings('videoWhitelistSources', [...current, domain].join('\n'));
                      }
                    }}
                  >
                    + {domain}
                  </button>
                ))}
              </span>
              <span className="ads-chip-row">
                <small>{t('content.settings.videoWhitelistChips')}</small>
                {settingsForm.videoWhitelistSources
                  .split(/[\n,;]+/)
                  .map((item) => item.trim())
                  .filter(Boolean).length === 0 ? (
                  <small className="muted">{t('content.settings.videoWhitelistEmpty')}</small>
                ) : (
                  settingsForm.videoWhitelistSources
                    .split(/[\n,;]+/)
                    .map((item) => item.trim())
                    .filter(Boolean)
                    .map((domain) => (
                      <button
                        key={domain}
                        type="button"
                        className="secondary-button"
                        title={t('content.settings.videoWhitelistRemove', { domain })}
                        onClick={() =>
                          updateSettings(
                            'videoWhitelistSources',
                            settingsForm.videoWhitelistSources
                              .split(/[\n,;]+/)
                              .map((item) => item.trim())
                              .filter((item) => item && item !== domain)
                              .join('\n')
                          )
                        }
                      >
                        {domain} ×
                      </button>
                    ))
                )}
              </span>
            </label>
          </div>
          <div className="content-grid">
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.videoRequireSpeech}
                onChange={(event) => updateSettings('videoRequireSpeech', event.target.checked)}
              />
              {t('content.settings.videoRequireSpeech')}
            </label>
            <label>
              {t('content.settings.videoMinWords')}
              <input
                type="number"
                min={1}
                value={settingsForm.videoMinWords}
                onChange={(event) => updateSettings('videoMinWords', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoRelevanceThreshold')}
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={settingsForm.videoRelevanceThreshold}
                onChange={(event) => updateSettings('videoRelevanceThreshold', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.videoLanguageMode')}
              <select
                value={settingsForm.videoLanguageMode}
                onChange={(event) => updateSettings('videoLanguageMode', event.target.value)}
              >
                <option value="ru_or_translate">{t('content.settings.videoLanguage.ru_or_translate')}</option>
                <option value="ru_only">{t('content.settings.videoLanguage.ru_only')}</option>
              </select>
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.videoTranslateEnabled}
                onChange={(event) => updateSettings('videoTranslateEnabled', event.target.checked)}
              />
              {t('content.settings.videoTranslateEnabled')}
            </label>
            <label className="check compact">
              <input
                type="checkbox"
                checked={settingsForm.videoTtsEnabled}
                onChange={(event) => updateSettings('videoTtsEnabled', event.target.checked)}
              />
              {t('content.settings.videoTtsEnabled')}
            </label>
            <label>
              {t('content.settings.videoDownloadMode')}
              <select
                value={settingsForm.videoDownloadMode}
                onChange={(event) =>
                  updateSettings('videoDownloadMode', event.target.value as 'clip' | 'full')
                }
              >
                <option value="clip">{t('content.settings.videoDownloadMode.clip')}</option>
                <option value="full">{t('content.settings.videoDownloadMode.full')}</option>
              </select>
            </label>
            <label>
              {t('content.settings.videoTranscribeSeconds')}
              <input
                type="number"
                min={5}
                max={1800}
                value={settingsForm.videoTranscribeSeconds}
                onChange={(event) => updateSettings('videoTranscribeSeconds', event.target.value)}
              />
            </label>
          </div>
          <div className="content-plan-row">
            <label>
              {t('content.settings.videoAnalyzeUrl')}
              <input
                value={videoAnalyzeUrl}
                onChange={(event) => setVideoAnalyzeUrl(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="secondary-button"
              disabled={videoAnalyzeBusy || !videoAnalyzeUrl.trim()}
              onClick={async () => {
                if (!activeChannel) return;
                setVideoAnalyzeBusy(true);
                try {
                  const result = await analyzeContentVideo(token, {
                    channelId: activeChannel.id,
                    url: videoAnalyzeUrl.trim(),
                  });
                  setVideoAnalyzeResult(result);
                } catch (cause) {
                  toastError(localizeError(cause, 'errors.default'));
                } finally {
                  setVideoAnalyzeBusy(false);
                }
              }}
            >
              {videoAnalyzeBusy ? t('content.settings.videoAnalyzing') : t('content.settings.videoAnalyze')}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={videoQueueBusy}
              onClick={async () => {
                if (!activeChannel) return;
                setVideoQueueBusy(true);
                try {
                  const result = await searchContentVideoQueue(token, activeChannel.id);
                  setVideoQueueResult(result);
                } catch (cause) {
                  toastError(localizeError(cause, 'errors.default'));
                } finally {
                  setVideoQueueBusy(false);
                }
              }}
            >
              {videoQueueBusy ? t('content.settings.videoQueueSearching') : t('content.settings.videoQueueSearch')}
            </button>
          </div>
          {videoAnalyzeResult ? (
            <pre className="ads-preview">{JSON.stringify(videoAnalyzeResult, null, 2).slice(0, 4000)}</pre>
          ) : null}
          {videoQueueResult ? (
            <pre className="ads-preview">{JSON.stringify(videoQueueResult, null, 2).slice(0, 2000)}</pre>
          ) : null}
          <div className="content-plan-row">
            <label>
              {t('content.settings.videoTestQuery')}
              <input
                value={videoTestQuery}
                onChange={(event) => setVideoTestQuery(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="secondary-button"
              disabled={videoTestBusy || !videoTestQuery.trim()}
              onClick={async () => {
                if (!activeChannel) return;
                setVideoTestBusy(true);
                try {
                  const result = await testContentVideoSearch(token, {
                    channelId: activeChannel.id,
                    query: videoTestQuery,
                    mode: settingsForm.videoSearchMode as 'all' | 'plusvibe' | 'web' | 'sites',
                    sites: settingsForm.videoSites,
                    whitelistOnly: settingsForm.videoWhitelistOnly,
                    whitelistSources: settingsForm.videoWhitelistSources,
                    results: Number(settingsForm.videoSearchResults) || 5,
                  });
                  setVideoTestResult(result);
                } catch (cause) {
                  toastError(localizeError(cause, 'errors.default'));
                } finally {
                  setVideoTestBusy(false);
                }
              }}
            >
              {videoTestBusy ? t('content.settings.videoTesting') : t('content.settings.videoTest')}
            </button>
          </div>
          {videoTestResult ? (
            <div className="content-card">
              <small>{videoTestResult.queries.join(' · ')}</small>
              {videoTestResult.errors?.length ? (
                <small className="error">
                  {t('content.settings.videoTestErrors')}{' '}
                  {videoTestResult.errors.map((item) => item.error).join('; ')}
                </small>
              ) : null}
              {videoTestResult.candidates.length === 0 ? (
                <p className="muted">{t('content.settings.videoTestEmpty')}</p>
              ) : (
                <ul className="ads-channels">
                  {videoTestResult.candidates.map((candidate) => (
                    <li key={candidate.videoUrl}>
                      <a href={candidate.videoUrl} target="_blank" rel="noreferrer">
                        {candidate.title || candidate.videoUrl.slice(0, 80)}
                      </a>{' '}
                      <small>
                        {candidate.site} · {candidate.author} ·{' '}
                        {candidate.attributionRequired ? t('content.settings.videoAttribution.always') : candidate.license}
                      </small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <h3>{t('content.torrents.title')}</h3>
          <div className="content-plan-row">
            <label>
              {t('content.torrents.query')}
              <input
                value={torrentQuery}
                onChange={(event) => setTorrentQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleTorrentSearch();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="secondary-button"
              disabled={torrentSearchBusy || !torrentQuery.trim()}
              onClick={() => void handleTorrentSearch()}
            >
              {torrentSearchBusy ? t('content.torrents.searching') : t('content.torrents.search')}
            </button>
          </div>
          {torrentSearchError ? <p className="error">{torrentSearchError}</p> : null}
          {torrentDownloadMessage ? <p className="success">{torrentDownloadMessage}</p> : null}
          {torrentDownloadError ? <p className="error">{torrentDownloadError}</p> : null}
          {torrentSearchResult ? (
            <div className="content-card">
              <small>
                {t('content.torrents.sources', {
                  torapi: t(
                    torrentSearchResult.sources.torapi === 'ok'
                      ? 'content.torrents.sourceOk'
                      : 'content.torrents.sourceError'
                  ),
                  prowlarr: t(
                    torrentSearchResult.sources.prowlarr === 'ok'
                      ? 'content.torrents.sourceOk'
                      : 'content.torrents.sourceError'
                  ),
                })}
              </small>
              {torrentSearchResult.errors.length ? (
                <small className="error">
                  {t('content.torrents.errors')} {torrentSearchResult.errors.join('; ')}
                </small>
              ) : null}
              {torrentSearchResult.results.length === 0 ? (
                <p className="muted">{t('content.torrents.empty')}</p>
              ) : (
                <table className="content-table">
                  <thead>
                    <tr>
                      <th>{t('content.torrents.col.title')}</th>
                      <th>{t('content.torrents.col.source')}</th>
                      <th>{t('content.torrents.col.size')}</th>
                      <th>{t('content.torrents.col.seeders')}</th>
                      <th>{t('content.torrents.col.category')}</th>
                      <th>{t('content.torrents.col.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {torrentSearchResult.results.map((item) => {
                      const key = torrentKey(item);
                      return (
                        <tr key={key}>
                          <td>
                            {item.preferred ? (
                              <span className="badge">{t('content.torrents.preferred')}</span>
                            ) : null}{' '}
                            {item.title}
                          </td>
                          <td>
                            {item.source} / {item.provider}
                          </td>
                          <td>{formatBytes(item.sizeBytes) || item.sizeText || '—'}</td>
                          <td>{item.seeders}</td>
                          <td>{item.category || '—'}</td>
                          <td>
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={torrentDownloadingKey !== null}
                              onClick={() => void handleTorrentDownload(item)}
                            >
                              {torrentDownloadingKey === key
                                ? t('content.torrents.downloading')
                                : t('content.torrents.download')}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ) : null}

          <h3>{t('content.settings.audience')}</h3>
          <label>
            {t('content.settings.audienceProfile')}
            <textarea
              rows={4}
              value={settingsForm.audienceProfile}
              onChange={(event) => updateSettings('audienceProfile', event.target.value)}
            />
          </label>

          <h3>{t('content.settings.models')}</h3>
          <div className="content-grid">
            <label>
              {t('content.settings.planModel')}
              <input
                value={settingsForm.planModel}
                placeholder={provider?.models.plan || ''}
                onChange={(event) => updateSettings('planModel', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.textModel')}
              <input
                value={settingsForm.textModel}
                placeholder={provider?.models.text || ''}
                onChange={(event) => updateSettings('textModel', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.imageModel')}
              <input
                value={settingsForm.imageModel}
                placeholder={provider?.models.image || ''}
                onChange={(event) => updateSettings('imageModel', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.visionModel')}
              <input
                value={settingsForm.visionModel}
                placeholder="google/gemini-3.1-flash-lite"
                onChange={(event) => updateSettings('visionModel', event.target.value)}
              />
            </label>
          </div>

          <h3>{t('content.settings.prompts')}</h3>
          <label>
            {t('content.settings.brandBrief')}
            <textarea
              rows={6}
              value={settingsForm.brandBrief}
              onChange={(event) => updateSettings('brandBrief', event.target.value)}
            />
          </label>
          <label>
            {t('content.settings.planSystemPrompt')}
            <textarea
              rows={4}
              value={settingsForm.planSystemPrompt}
              onChange={(event) => updateSettings('planSystemPrompt', event.target.value)}
            />
          </label>
          <label>
            {t('content.settings.planUserTemplate')}
            <textarea
              rows={3}
              value={settingsForm.planUserTemplate}
              onChange={(event) => updateSettings('planUserTemplate', event.target.value)}
            />
          </label>
          <label>
            {t('content.settings.postSystemPrompt')}
            <textarea
              rows={6}
              value={settingsForm.postSystemPrompt}
              onChange={(event) => updateSettings('postSystemPrompt', event.target.value)}
            />
          </label>
          <label>
            {t('content.settings.postUserTemplate')}
            <textarea
              rows={3}
              value={settingsForm.postUserTemplate}
              onChange={(event) => updateSettings('postUserTemplate', event.target.value)}
            />
          </label>
          <div className="content-grid">
            <label>
              {t('content.settings.manifestNote')}
              <textarea
                rows={2}
                value={settingsForm.manifestNote}
                onChange={(event) => updateSettings('manifestNote', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.imageStylePrompt')}
              <textarea
                rows={2}
                value={settingsForm.imageStylePrompt}
                onChange={(event) => updateSettings('imageStylePrompt', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.imagePromptTemplate')}
              <textarea
                rows={3}
                value={settingsForm.imagePromptTemplate}
                onChange={(event) => updateSettings('imagePromptTemplate', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.stopPhrases')}
              <textarea
                rows={4}
                value={settingsForm.stopPhrasesText}
                onChange={(event) => updateSettings('stopPhrasesText', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.schemeLabels')}
              <input
                value={settingsForm.schemeLabelsText}
                onChange={(event) => updateSettings('schemeLabelsText', event.target.value)}
              />
            </label>
          </div>

          <h3>{t('content.settings.artDirector')}</h3>
          <label>
            {t('content.settings.artDirectorSystemPrompt')}
            <textarea
              rows={7}
              value={settingsForm.artDirectorSystemPrompt}
              onChange={(event) => updateSettings('artDirectorSystemPrompt', event.target.value)}
            />
          </label>
          <label>
            {t('content.settings.artDirectorUserTemplate')}
            <textarea
              rows={4}
              value={settingsForm.artDirectorUserTemplate}
              onChange={(event) => updateSettings('artDirectorUserTemplate', event.target.value)}
            />
          </label>
          <label>
            {t('content.settings.imagePromptSuffix')}
            <textarea
              rows={2}
              value={settingsForm.imagePromptSuffix}
              onChange={(event) => updateSettings('imagePromptSuffix', event.target.value)}
            />
          </label>
          <div className="content-grid">
            <label>
              {t('content.settings.imageTextTemplate')}
              <textarea
                rows={2}
                value={settingsForm.imageTextTemplate}
                onChange={(event) => updateSettings('imageTextTemplate', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.imageNoTextTemplate')}
              <textarea
                rows={2}
                value={settingsForm.imageNoTextTemplate}
                onChange={(event) => updateSettings('imageNoTextTemplate', event.target.value)}
              />
            </label>
          </div>
          <label>
            {t('content.settings.visionCheckPrompt')}
            <textarea
              rows={6}
              value={settingsForm.visionCheckPrompt}
              onChange={(event) => updateSettings('visionCheckPrompt', event.target.value)}
            />
          </label>
          <div className="content-grid">
            <label>
              {t('content.settings.imageCorrectionTemplate')}
              <textarea
                rows={2}
                value={settingsForm.imageCorrectionTemplate}
                onChange={(event) => updateSettings('imageCorrectionTemplate', event.target.value)}
              />
            </label>
            <label>
              {t('content.settings.paletteCorrectionPrompt')}
              <textarea
                rows={2}
                value={settingsForm.paletteCorrectionPrompt}
                onChange={(event) => updateSettings('paletteCorrectionPrompt', event.target.value)}
              />
            </label>
          </div>

          <div className="content-actions">
            <button
              type="button"
              disabled={busy === 'settings'}
              onClick={() => void handleSaveSettings()}
            >
              {t('common.save')}
            </button>
            <button
              type="button"
              className="danger-button"
              disabled={busy === 'delete-channel'}
              onClick={() => void handleDeleteChannel()}
            >
              {t('content.settings.deleteChannel')}
            </button>
          </div>

          <h3>{t('content.settings.addChannel')}</h3>
          {!addChannelOpen ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => setAddChannelOpen(true)}
            >
              {t('content.settings.addChannel')}
            </button>
          ) : (
            <div className="content-grid">
              <label>
                {t('content.settings.newTitle')}
                <input
                  value={newChannel.title}
                  onChange={(event) => setNewChannel({ ...newChannel, title: event.target.value })}
                />
              </label>
              <label>
                {t('content.settings.newChatId')}
                <input
                  value={newChannel.maxChatId}
                  onChange={(event) => setNewChannel({ ...newChannel, maxChatId: event.target.value })}
                />
              </label>
              <label>
                {t('content.settings.newLink')}
                <input
                  value={newChannel.link}
                  onChange={(event) => setNewChannel({ ...newChannel, link: event.target.value })}
                />
              </label>
              <div className="content-actions">
                <button
                  type="button"
                  disabled={busy === 'add-channel'}
                  onClick={() => void handleAddChannel()}
                >
                  {t('common.add')}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setAddChannelOpen(false)}
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {section === 'help' ? (
        <div className="content-card">
          <h2>{t('content.help.title')}</h2>
          <p className="content-help">{t('content.help.body')}</p>
        </div>
      ) : null}
    </div>
  );
}
