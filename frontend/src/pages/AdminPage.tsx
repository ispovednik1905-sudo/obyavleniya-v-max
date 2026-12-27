import { useEffect, useState, type FormEvent } from 'react';
import { DEMO_MODE, adminRequest, getAdminMe } from '../api';
import { localizeError, t } from '../i18n/ru';
import type {
  AdminCategory,
  AdminMe,
  ListingDetail,
  MaxChat,
  ModerationRule,
  PublicationWindow,
  SyncLog,
  SyncRule,
  VkGroup,
} from '../types';
import { useToast } from '../components/Toast';
import ContentAdminPage from './ContentAdminPage';
import AdsStudioPage from './AdsStudioPage';

type Tab = 'sync' | 'schedule' | 'vk' | 'content' | 'ads' | 'categories' | 'moderation' | 'rules';
type Mode = 'none' | 'initData' | 'token';

function formatAmount(amount: number): string {
  return new Intl.NumberFormat('ru-RU').format(amount);
}

function formatScheduleTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: timeZone || undefined,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .format(date)
      .replace(',', ' в');
  } catch {
    return date.toLocaleString('ru-RU');
  }
}

function categoryPatchPayload(
  patch: Partial<Pick<AdminCategory, 'label' | 'moderationMode' | 'ageRating' | 'enabled'>>
) {
  return JSON.stringify(patch);
}

function CategoryRow({
  category,
  onSave,
  onDelete,
}: {
  category: AdminCategory;
  onSave: (
    code: string,
    patch: Partial<Pick<AdminCategory, 'label' | 'moderationMode' | 'ageRating' | 'enabled'>>
  ) => Promise<void>;
  onDelete: (code: string) => Promise<void>;
}) {
  const [label, setLabel] = useState(category.label);
  const [mode, setMode] = useState(category.moderationMode);
  const [age, setAge] = useState(category.ageRating);
  const [enabled, setEnabled] = useState(category.enabled);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setLabel(category.label);
    setMode(category.moderationMode);
    setAge(category.ageRating);
    setEnabled(category.enabled);
  }, [category]);

  async function save() {
    setBusy(true);
    try {
      await onSave(category.code, { label, moderationMode: mode, ageRating: age, enabled });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`category-row${category.parentCode ? ' child' : ''}`}>
      <code>{category.code}</code>
      <input value={label} onChange={(event) => setLabel(event.target.value)} aria-label={t('categories.label')} />
      <select value={mode} onChange={(event) => setMode(event.target.value as 'normal' | 'strict')}>
        <option value="normal">{t('categories.mode.normal')}</option>
        <option value="strict">{t('categories.mode.strict')}</option>
      </select>
      <select value={age} onChange={(event) => setAge(event.target.value)}>
        {['0+', '6+', '12+', '16+', '18+'].map((rating) => (
          <option key={rating} value={rating}>
            {rating}
          </option>
        ))}
      </select>
      <label className="check compact">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        {enabled ? t('common.enabled') : t('common.disabled')}
      </label>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void save()}>
        {t('common.save')}
      </button>
      <button
        type="button"
        className="danger-button"
        disabled={busy}
        onClick={() => void onDelete(category.code)}
      >
        {t('common.delete')}
      </button>
    </div>
  );
}

export default function AdminPage() {
  const toast = useToast();
  const [me, setMe] = useState<AdminMe | null>(null);
  const [mode, setMode] = useState<Mode>('none');
  const [token, setToken] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [tab, setTab] = useState<Tab>('sync');
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [rules, setRules] = useState<SyncRule[]>([]);
  const [logs, setLogs] = useState<SyncLog[]>([]);
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [ruleForm, setRuleForm] = useState({
    maxChatId: '',
    vkGroupId: '',
    direction: 'both' as SyncRule['direction'],
    vkHashtag: '#объявление',
  });

  const [vkGroups, setVkGroups] = useState<VkGroup[]>([]);
  const [vkOauthConfigured, setVkOauthConfigured] = useState(false);
  const [vkOauthLoginDisabled, setVkOauthLoginDisabled] = useState(false);
  const [vkOauthRedirectUri, setVkOauthRedirectUri] = useState('');
  const [maxChats, setMaxChats] = useState<MaxChat[]>([]);
  const [publishChatId, setPublishChatId] = useState('');
  const [publishChatIdSource, setPublishChatIdSource] = useState<'override' | 'env' | 'none'>('none');
  const [maxWebhookConfigured, setMaxWebhookConfigured] = useState(false);
  const [maxWebhookUrl, setMaxWebhookUrl] = useState('');
  const [publicationWindow, setPublicationWindow] = useState<PublicationWindow | null>(null);
  const [nextPublicationAt, setNextPublicationAt] = useState('');
  const [vkForm, setVkForm] = useState({
    vkGroupId: '',
    name: '',
    token: '',
    callbackSecret: '',
    confirmationCode: '',
  });

  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [categoryForm, setCategoryForm] = useState({
    code: '',
    label: '',
    parentCode: '',
    moderationMode: 'normal' as 'normal' | 'strict',
    ageRating: '0+',
  });

  const [queue, setQueue] = useState<ListingDetail[]>([]);

  const [moderationRules, setModerationRules] = useState<ModerationRule[]>([]);
  const [ruleModForm, setRuleModForm] = useState({
    code: '',
    kind: 'term' as ModerationRule['kind'],
    value: '',
    action: 'review' as ModerationRule['action'],
  });

  const authedRole = me?.role || null;
  const authed = mode !== 'none' && Boolean(authedRole);
  const currentMaxId =
    me?.maxUserId ||
    (window.WebApp?.initDataUnsafe?.user?.id ? String(window.WebApp.initDataUnsafe.user.id) : '');

  function api<T>(path: string, options: RequestInit = {}) {
    return adminRequest<T>(mode === 'token' ? token : null, path, options);
  }

  function refresh() {
    setRefreshKey((current) => current + 1);
  }

  useEffect(() => {
    let cancelled = false;
    getAdminMe()
      .then((result) => {
        if (cancelled) return;
        setMe(result);
        if (result?.role) {
          setMode('initData');
          setTab(result.role === 'moderator' ? 'moderation' : 'sync');
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(localizeError(cause, 'admin.loginError'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!authed) return undefined;
    let cancelled = false;
    setTabLoading(true);
    setError(null);

    async function load() {
      if (tab === 'sync') {
        const [rulesResponse, logsResponse] = await Promise.all([
          api<{ rules: SyncRule[]; syncEnabled: boolean }>('/sync-rules'),
          api<{ logs: SyncLog[] }>('/sync-logs'),
        ]);
        if (cancelled) return;
        setRules(rulesResponse.rules);
        setSyncEnabled(rulesResponse.syncEnabled);
        setLogs(logsResponse.logs);
      } else if (tab === 'vk') {
        const [response, maxChatsResponse] = await Promise.all([
          api<{
            groups: VkGroup[];
            oauthConfigured: boolean;
            oauthLoginDisabled?: boolean;
            oauthRedirectUri: string;
          }>('/admin/vk-groups'),
          api<{
            chats: MaxChat[];
            publishChatId: string;
            publishChatIdSource: 'override' | 'env' | 'none';
            webhookConfigured: boolean;
            webhookUrl: string;
          }>('/admin/max-chats'),
        ]);
        if (!cancelled) {
          setVkGroups(response.groups);
          setVkOauthConfigured(Boolean(response.oauthConfigured));
          setVkOauthLoginDisabled(Boolean(response.oauthLoginDisabled));
          setVkOauthRedirectUri(response.oauthRedirectUri || '');
          setMaxChats(maxChatsResponse.chats || []);
          setPublishChatId(maxChatsResponse.publishChatId || '');
          setPublishChatIdSource(maxChatsResponse.publishChatIdSource || 'none');
          setMaxWebhookConfigured(Boolean(maxChatsResponse.webhookConfigured));
          setMaxWebhookUrl(maxChatsResponse.webhookUrl || '');
        }
      } else if (tab === 'schedule') {
        const response = await api<{
          window: PublicationWindow;
          nextPublicationAt: string;
          serverTime: string;
        }>('/admin/publication-window');
        if (!cancelled) {
          setPublicationWindow(response.window);
          setNextPublicationAt(response.nextPublicationAt || '');
        }
      } else if (tab === 'categories') {
        const response = await api<{ categories: AdminCategory[] }>('/admin/categories');
        if (!cancelled) setCategories(response.categories);
      } else if (tab === 'moderation') {
        const response = await api<{ listings: ListingDetail[] }>('/moderation/queue');
        if (!cancelled) setQueue(response.listings);
      } else if (tab === 'rules') {
        const response = await api<{ rules: ModerationRule[] }>('/admin/moderation-rules');
        if (!cancelled) setModerationRules(response.rules);
      }
    }

    load()
      .catch((cause) => {
        if (!cancelled) setError(localizeError(cause));
      })
      .finally(() => {
        if (!cancelled) setTabLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authed, tab, refreshKey, token, mode]);

  async function login(event: FormEvent) {
    event.preventDefault();
    setBusyId('login');
    setError(null);
    try {
      const result = await getAdminMe(tokenInput.trim() || null);
      if (!result?.role) {
        setError(t('admin.loginError'));
        return;
      }
      setToken(tokenInput.trim());
      setMode(tokenInput.trim() ? 'token' : 'initData');
      setMe(result);
      setTab(result.role === 'moderator' ? 'moderation' : 'sync');
    } catch (cause) {
      setError(localizeError(cause, 'admin.loginError'));
    } finally {
      setBusyId(null);
    }
  }

  async function addRule(event: FormEvent) {
    event.preventDefault();
    setBusyId('add-rule');
    setError(null);
    try {
      await api('/sync-rules', {
        method: 'POST',
        body: JSON.stringify({
          maxChatId: ruleForm.maxChatId,
          vkGroupId: Number(ruleForm.vkGroupId),
          direction: ruleForm.direction,
          vkHashtag: ruleForm.vkHashtag,
        }),
      });
      setRuleForm({ maxChatId: '', vkGroupId: '', direction: 'both', vkHashtag: '#объявление' });
      toast(t('toast.saved'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function patchRule(rule: SyncRule, patch: Partial<Pick<SyncRule, 'direction' | 'enabled'>>) {
    setBusyId(`rule-${rule.id}`);
    try {
      await api(`/sync-rules/${rule.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function deleteRule(rule: SyncRule) {
    if (!window.confirm(t('sync.deleteConfirm', { id: rule.vkGroupId }))) return;
    setBusyId(`rule-${rule.id}`);
    try {
      await api(`/sync-rules/${rule.id}`, { method: 'DELETE' });
      toast(t('toast.deleted'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  useEffect(() => {
    if (!authed || tab !== 'vk') return undefined;
    const onFocus = () => setRefreshKey((current) => current + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [authed, tab]);

  async function savePublicationWindow(event: FormEvent) {
    event.preventDefault();
    if (!publicationWindow) return;
    setBusyId('publication-window');
    setError(null);
    try {
      const response = await api<{
        window: PublicationWindow;
        nextPublicationAt: string;
        serverTime: string;
      }>('/admin/publication-window', {
        method: 'PUT',
        body: JSON.stringify(publicationWindow),
      });
      setPublicationWindow(response.window);
      setNextPublicationAt(response.nextPublicationAt || '');
      toast(t('schedule.saved'));
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function choosePublishChat(chat: MaxChat) {
    setBusyId(`max-chat-${chat.chatId}`);
    setError(null);
    try {
      const response = await api<{ publishChatId: string }>('/admin/publish-chat', {
        method: 'PUT',
        body: JSON.stringify({ chatId: chat.chatId }),
      });
      setPublishChatId(response.publishChatId);
      setPublishChatIdSource('override');
      toast(t('maxChats.saved'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function resetPublishChat() {
    setBusyId('max-chat-reset');
    setError(null);
    try {
      const response = await api<{ publishChatId: string }>('/admin/publish-chat', {
        method: 'DELETE',
      });
      setPublishChatId(response.publishChatId || '');
      setPublishChatIdSource(response.publishChatId ? 'env' : 'none');
      toast(t('maxChats.resetDone'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function subscribeMaxEvents() {
    setBusyId('max-webhook');
    setError(null);
    try {
      await api('/admin/max-webhook/subscribe', { method: 'POST' });
      toast(t('maxChats.subscribed'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function startVkOAuth() {
    setBusyId('vk-oauth');
    setError(null);
    const popup = window.WebApp ? null : window.open('', '_blank');
    try {
      const response = await api<{ url: string }>('/admin/vk/oauth/start', { method: 'POST' });
      if (window.WebApp?.openLink) {
        window.WebApp.openLink(response.url);
      } else if (popup) {
        popup.location.href = response.url;
      } else {
        window.location.href = response.url;
      }
      toast(t('vk.oauthOpening'));
    } catch (cause) {
      popup?.close();
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function addVkGroup(event: FormEvent) {
    event.preventDefault();
    setBusyId('add-vk');
    setError(null);
    try {
      const payload: Record<string, unknown> = { vkGroupId: Number(vkForm.vkGroupId) };
      if (vkForm.name.trim()) payload.name = vkForm.name.trim();
      if (vkForm.token.trim()) payload.token = vkForm.token.trim();
      if (vkForm.callbackSecret.trim()) payload.callbackSecret = vkForm.callbackSecret.trim();
      if (vkForm.confirmationCode.trim()) payload.confirmationCode = vkForm.confirmationCode.trim();
      await api('/admin/vk-groups', { method: 'POST', body: JSON.stringify(payload) });
      setVkForm({ vkGroupId: '', name: '', token: '', callbackSecret: '', confirmationCode: '' });
      toast(t('vk.saved'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleVkGroup(group: VkGroup) {
    setBusyId(`vk-${group.id}`);
    try {
      await api(`/admin/vk-groups/${group.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !group.enabled }),
      });
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function checkVkGroup(group: VkGroup) {
    setBusyId(`vk-${group.id}`);
    try {
      const response = await api<{ group: VkGroup }>(`/admin/vk-groups/${group.id}/check`, {
        method: 'POST',
      });
      toast(t('vk.checked', { name: response.group.name || response.group.vkGroupId }));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function disconnectVkGroup(group: VkGroup) {
    if (!window.confirm(t('vk.disconnectConfirm', { name: group.name || String(group.vkGroupId) }))) {
      return;
    }
    setBusyId(`vk-${group.id}`);
    setError(null);
    try {
      await api(`/admin/vk-groups/${group.id}/disconnect`, { method: 'POST' });
      toast(t('vk.disconnected'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function addCategory(event: FormEvent) {
    event.preventDefault();
    setBusyId('add-category');
    setError(null);
    try {
      await api('/admin/categories', {
        method: 'POST',
        body: JSON.stringify({
          code: categoryForm.code,
          label: categoryForm.label,
          parentCode: categoryForm.parentCode || null,
          moderationMode: categoryForm.moderationMode,
          ageRating: categoryForm.ageRating,
        }),
      });
      setCategoryForm({
        code: '',
        label: '',
        parentCode: '',
        moderationMode: 'normal',
        ageRating: '0+',
      });
      toast(t('categories.saved'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function saveCategory(
    code: string,
    patch: Partial<Pick<AdminCategory, 'label' | 'moderationMode' | 'ageRating' | 'enabled'>>
  ) {
    try {
      await api(`/admin/categories/${encodeURIComponent(code)}`, {
        method: 'PATCH',
        body: categoryPatchPayload(patch),
      });
      toast(t('categories.saved'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    }
  }

  async function deleteCategory(code: string) {
    if (!window.confirm(t('categories.deleteConfirm', { code }))) return;
    try {
      await api(`/admin/categories/${encodeURIComponent(code)}`, { method: 'DELETE' });
      toast(t('toast.deleted'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    }
  }

  async function moderate(listing: ListingDetail, action: 'approve' | 'reject' | 'hide') {
    setBusyId(`moderation-${listing.id}`);
    setError(null);
    try {
      await api(`/moderation/${listing.id}/${action}`, { method: 'POST' });
      toast(
        action === 'approve'
          ? t('moderation.approved')
          : action === 'reject'
            ? t('moderation.rejected')
            : t('moderation.hidden')
      );
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function addModerationRule(event: FormEvent) {
    event.preventDefault();
    setBusyId('add-rules');
    setError(null);
    try {
      await api('/admin/moderation-rules', {
        method: 'POST',
        body: JSON.stringify(ruleModForm),
      });
      setRuleModForm({ code: '', kind: 'term', value: '', action: 'review' });
      toast(t('rules.saved'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function toggleModerationRule(rule: ModerationRule) {
    setBusyId(`mod-rule-${rule.id}`);
    try {
      await api(`/admin/moderation-rules/${rule.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  async function deleteModerationRule(rule: ModerationRule) {
    if (!window.confirm(t('rules.deleteConfirm', { code: rule.code }))) return;
    setBusyId(`mod-rule-${rule.id}`);
    try {
      await api(`/admin/moderation-rules/${rule.id}`, { method: 'DELETE' });
      toast(t('toast.deleted'));
      refresh();
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setBusyId(null);
    }
  }

  if (DEMO_MODE) {
    return (
      <section>
        <h1>{t('admin.title')}</h1>
        <p className="sync-notice">{t('common.demoUnavailable')}</p>
      </section>
    );
  }

  if (loading) return <section><p className="muted">{t('common.loading')}</p></section>;

  const topCategories = categories.filter((category) => !category.parentCode);
  const maxChatChannels = maxChats.filter((chat) => chat.type !== 'dialog');
  const visibleTabs: Tab[] =
    authedRole === 'moderator'
      ? ['moderation']
      : authedRole === 'admin'
        ? ['sync', 'schedule', 'vk', 'content', 'ads', 'categories', 'moderation', 'rules']
        : [];

  return (
    <section>
      <h1>{t('admin.title')}</h1>

      {!authed ? (
        <div className="admin-login">
          <h2>{t('admin.loginTitle')}</h2>
          <p className="muted">{t('admin.loginHint')}</p>
          <p className="muted">
            {currentMaxId ? t('admin.currentId', { id: currentMaxId }) : t('admin.unknownId')}
          </p>
          {me && !me.role && me.maxUserId ? (
            <p className="sync-notice">{t('admin.noRights')}</p>
          ) : null}
          <form className="sync-form" onSubmit={login}>
            <input
              type="password"
              autoComplete="current-password"
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
              placeholder={t('admin.tokenPlaceholder')}
            />
            <button type="submit" disabled={busyId === 'login'}>
              {t('admin.login')}
            </button>
          </form>
          {error ? <p className="error">{error}</p> : null}
        </div>
      ) : (
        <>
          <div className="admin-header">
            <div>
              <span className={`badge ${authedRole === 'admin' ? 'badge-admin' : 'badge-age'}`}>
                {authedRole === 'admin' ? t('admin.role.admin') : t('admin.role.moderator')}
              </span>
              <span className="muted">
                {' '}
                {mode === 'token' ? t('admin.via.token') : t('admin.via.initData')}
              </span>
              <p className="muted">
                {currentMaxId ? t('admin.currentId', { id: currentMaxId }) : t('admin.unknownId')}
              </p>
            </div>
            {mode === 'token' ? (
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setToken('');
                  setTokenInput('');
                  setMode('none');
                  setMe(null);
                }}
              >
                {t('admin.logout')}
              </button>
            ) : null}
          </div>

          <nav className="admin-tabs">
            {visibleTabs.map((item) => (
              <button
                key={item}
                type="button"
                className={tab === item ? 'active' : ''}
                onClick={() => setTab(item)}
              >
                {t(`admin.tabs.${item}`)}
              </button>
            ))}
          </nav>

          {tabLoading ? <p className="muted">{t('common.loading')}</p> : null}
          {error ? <p className="error">{error}</p> : null}

          {tab === 'content' ? <ContentAdminPage token={mode === 'token' ? token : null} /> : null}
          {tab === 'ads' ? <AdsStudioPage token={mode === 'token' ? token : null} /> : null}

          {tab === 'schedule' ? (
            <div className="admin-section">
              <h2>{t('schedule.title')}</h2>
              <p className="muted">{t('schedule.description')}</p>
              {publicationWindow ? (
                <form className="sync-form" onSubmit={savePublicationWindow}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={publicationWindow.enabled}
                      onChange={(event) =>
                        setPublicationWindow({
                          ...publicationWindow,
                          enabled: event.target.checked,
                        })
                      }
                    />
                    {t('schedule.enabled')}
                  </label>
                  <label>
                    {t('schedule.start')}
                    <input
                      type="time"
                      required
                      value={publicationWindow.start}
                      onChange={(event) =>
                        setPublicationWindow({ ...publicationWindow, start: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    {t('schedule.end')}
                    <input
                      type="time"
                      required
                      value={publicationWindow.end}
                      onChange={(event) =>
                        setPublicationWindow({ ...publicationWindow, end: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    {t('schedule.timezone')}
                    <input
                      required
                      value={publicationWindow.timezone}
                      onChange={(event) =>
                        setPublicationWindow({
                          ...publicationWindow,
                          timezone: event.target.value,
                        })
                      }
                    />
                  </label>
                  <p className="muted">{t('schedule.hint')}</p>
                  {nextPublicationAt ? (
                    <p className="muted">
                      {t('schedule.nextPublication', {
                        time: formatScheduleTime(nextPublicationAt, publicationWindow.timezone),
                        timezone: publicationWindow.timezone,
                      })}
                    </p>
                  ) : null}
                  <button type="submit" disabled={busyId === 'publication-window'}>
                    {busyId === 'publication-window' ? t('schedule.saving') : t('schedule.save')}
                  </button>
                </form>
              ) : tabLoading ? (
                <p className="muted">{t('common.loading')}</p>
              ) : null}
            </div>
          ) : null}

          {tab === 'sync' ? (
            <div>
              <p>{t('sync.description')}</p>
              {!syncEnabled ? <p className="sync-notice">{t('sync.disabledNotice')}</p> : null}
              <form className="sync-form" onSubmit={addRule}>
                <label>
                  {t('sync.maxChat')}
                  <input
                    required
                    value={ruleForm.maxChatId}
                    onChange={(event) => setRuleForm({ ...ruleForm, maxChatId: event.target.value })}
                  />
                </label>
                <label>
                  {t('sync.vkGroup')}
                  <input
                    required
                    inputMode="numeric"
                    value={ruleForm.vkGroupId}
                    onChange={(event) => setRuleForm({ ...ruleForm, vkGroupId: event.target.value })}
                  />
                </label>
                <label>
                  {t('sync.direction')}
                  <select
                    value={ruleForm.direction}
                    onChange={(event) =>
                      setRuleForm({ ...ruleForm, direction: event.target.value as SyncRule['direction'] })
                    }
                  >
                    <option value="both">{t('sync.direction.both')}</option>
                    <option value="max_to_vk">{t('sync.direction.maxToVk')}</option>
                    <option value="vk_to_max">{t('sync.direction.vkToMax')}</option>
                  </select>
                </label>
                <label>
                  {t('sync.hashtag')}
                  <input
                    required
                    value={ruleForm.vkHashtag}
                    onChange={(event) => setRuleForm({ ...ruleForm, vkHashtag: event.target.value })}
                  />
                </label>
                <button type="submit" disabled={busyId === 'add-rule'}>
                  {t('sync.add')}
                </button>
              </form>

              <h2>{t('sync.rules')}</h2>
              {rules.length === 0 ? <p className="muted">{t('sync.empty')}</p> : null}
              <div className="sync-list">
                {rules.map((rule) => (
                  <article className="sync-rule" key={rule.id}>
                    <div>
                      <strong>
                        MAX {rule.maxChatId} ↔ VK {rule.vkGroupId}
                      </strong>
                      <p>
                        {rule.direction === 'both'
                          ? t('sync.direction.both')
                          : rule.direction === 'max_to_vk'
                            ? t('sync.direction.maxToVk')
                            : t('sync.direction.vkToMax')}{' '}
                        · {rule.vkHashtag}
                      </p>
                      <span className={rule.enabled ? 'sync-enabled' : 'sync-disabled'}>
                        {rule.enabled ? t('common.enabled') : t('common.disabled')}
                      </span>
                    </div>
                    <div className="sync-actions">
                      <select
                        value={rule.direction}
                        aria-label={t('sync.direction')}
                        onChange={(event) =>
                          void patchRule(rule, {
                            direction: event.target.value as SyncRule['direction'],
                          })
                        }
                      >
                        <option value="both">{t('sync.direction.both')}</option>
                        <option value="max_to_vk">{t('sync.direction.maxToVk')}</option>
                        <option value="vk_to_max">{t('sync.direction.vkToMax')}</option>
                      </select>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busyId === `rule-${rule.id}`}
                        onClick={() => void patchRule(rule, { enabled: !rule.enabled })}
                      >
                        {rule.enabled ? t('common.disable') : t('common.enable')}
                      </button>
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busyId === `rule-${rule.id}`}
                        onClick={() => void deleteRule(rule)}
                      >
                        {t('common.delete')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>

              <h2>{t('sync.logs')}</h2>
              {logs.length === 0 ? <p className="muted">{t('sync.logsEmpty')}</p> : null}
              <div className="sync-logs">
                {logs.slice(0, 30).map((log) => (
                  <article className="sync-log" key={log.id}>
                    <strong className={log.status === 'success' ? 'sync-enabled' : 'error'}>
                      {t(`sync.status.${log.status}`)}
                    </strong>
                    <span>
                      {log.source_platform} {log.source_id || '—'} → {log.target_platform}{' '}
                      {log.target_id || '—'}
                    </span>
                    <time>{new Date(log.created_at).toLocaleString('ru-RU')}</time>
                    {log.error_message ? <p>{log.error_message}</p> : null}
                  </article>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'vk' ? (
            <div>
              <div className="sync-notice">
                <h2>{t('maxChats.title')}</h2>
                <p>{t('maxChats.description')}</p>
                <p>
                  {publishChatId
                    ? t('maxChats.current', { id: publishChatId })
                    : t('maxChats.notSet')}{' '}
                  · {t(`maxChats.source.${publishChatIdSource}`)}
                </p>
                <div className="sync-actions">
                  <button
                    type="button"
                    disabled={!maxWebhookConfigured || busyId === 'max-webhook'}
                    onClick={() => void subscribeMaxEvents()}
                  >
                    {t('maxChats.subscribe')}
                  </button>
                  {publishChatIdSource === 'override' ? (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busyId === 'max-chat-reset'}
                      onClick={() => void resetPublishChat()}
                    >
                      {t('maxChats.reset')}
                    </button>
                  ) : null}
                </div>
                {!maxWebhookConfigured ? (
                  <p className="muted">{t('maxChats.notConfigured')}</p>
                ) : null}
                {maxWebhookUrl ? (
                  <p className="muted">{t('maxChats.webhookUrl', { url: maxWebhookUrl })}</p>
                ) : null}
              </div>
              {maxChatChannels.length === 0 ? (
                <p className="muted">{t('maxChats.empty')}</p>
              ) : (
                <div className="sync-list">
                  {maxChatChannels.map((chat) => (
                    <article className="sync-rule" key={chat.chatId}>
                      <div>
                        <strong>{chat.title || chat.chatId}</strong>
                        <p>
                          {t(`maxChats.type.${chat.type}`)} · {chat.chatId}
                        </p>
                        {publishChatId === chat.chatId ? (
                          <span className="sync-enabled">{t('maxChats.chosen')}</span>
                        ) : null}
                      </div>
                      <div className="sync-actions">
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={
                            busyId === `max-chat-${chat.chatId}` || publishChatId === chat.chatId
                          }
                          onClick={() => void choosePublishChat(chat)}
                        >
                          {t('maxChats.choose')}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
              <div className="sync-notice">
                <h2>{t('vk.oauthTitle')}</h2>
                <p>{t('vk.oauthHint')}</p>
                <div className="sync-actions">
                  <button
                    type="button"
                    onClick={() => void startVkOAuth()}
                    disabled={!vkOauthConfigured || !publishChatId || busyId === 'vk-oauth'}
                  >
                    {t('vk.oauthButton')}
                  </button>
                </div>
                {publishChatId ? null : <p className="muted">{t('vk.needMaxChat')}</p>}
                {vkOauthLoginDisabled ? (
                  <p className="muted">{t('vk.oauthDisabled')}</p>
                ) : !vkOauthConfigured ? (
                  <p className="muted">{t('vk.oauthNotConfigured')}</p>
                ) : null}
                {vkOauthRedirectUri ? (
                  <p className="muted">{t('vk.oauthRedirectUri', { uri: vkOauthRedirectUri })}</p>
                ) : null}
              </div>

              <h2>{t('vk.connected')}</h2>
              {vkGroups.length === 0 ? <p className="muted">{t('vk.empty')}</p> : null}
              <div className="sync-list">
                {vkGroups.map((group) => (
                  <article className="sync-rule" key={group.id}>
                    <div>
                      <strong>
                        {group.name || `VK ${group.vkGroupId}`} · {group.vkGroupId}
                      </strong>
                      <p>
                        {group.hasToken ? t('vk.hasToken') : t('vk.noToken')} ·{' '}
                        {group.hasSecret ? t('vk.hasSecret') : t('vk.noSecret')}
                        {group.confirmationCode ? ` · ${group.confirmationCode}` : ''}
                      </p>
                      <span className={group.rulesCount > 0 ? 'sync-enabled' : 'sync-disabled'}>
                        {group.rulesCount > 0 ? t('vk.ruleActive') : t('vk.ruleMissing')}
                      </span>
                    </div>
                    <div className="sync-actions">
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busyId === `vk-${group.id}`}
                        onClick={() => void toggleVkGroup(group)}
                      >
                        {group.enabled ? t('common.disable') : t('common.enable')}
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busyId === `vk-${group.id}`}
                        onClick={() => void checkVkGroup(group)}
                      >
                        {t('vk.check')}
                      </button>
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busyId === `vk-${group.id}`}
                        onClick={() => void disconnectVkGroup(group)}
                      >
                        {t('vk.disconnect')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>

              <details className="manual-vk">
                <summary>{t('vk.manualTitle')}</summary>
                <p>{t('vk.description')}</p>
                <form className="sync-form" onSubmit={addVkGroup}>
                  <label>
                    {t('vk.groupId')}
                    <input
                      required
                      inputMode="numeric"
                      value={vkForm.vkGroupId}
                      onChange={(event) => setVkForm({ ...vkForm, vkGroupId: event.target.value })}
                    />
                  </label>
                  <label>
                    {t('vk.name')}
                    <input
                      value={vkForm.name}
                      onChange={(event) => setVkForm({ ...vkForm, name: event.target.value })}
                    />
                  </label>
                  <label>
                    {t('vk.token')}
                    <input
                      type="password"
                      autoComplete="off"
                      value={vkForm.token}
                      onChange={(event) => setVkForm({ ...vkForm, token: event.target.value })}
                      placeholder={t('vk.tokenKeep')}
                    />
                  </label>
                  <label>
                    {t('vk.secret')}
                    <input
                      type="password"
                      autoComplete="off"
                      value={vkForm.callbackSecret}
                      onChange={(event) =>
                        setVkForm({ ...vkForm, callbackSecret: event.target.value })
                      }
                      placeholder={t('vk.secretKeep')}
                    />
                  </label>
                  <label>
                    {t('vk.confirmation')}
                    <input
                      value={vkForm.confirmationCode}
                      onChange={(event) =>
                        setVkForm({ ...vkForm, confirmationCode: event.target.value })
                      }
                    />
                  </label>
                  <button type="submit" disabled={busyId === 'add-vk'}>
                    {t('vk.add')}
                  </button>
                </form>
              </details>
            </div>
          ) : null}

          {tab === 'categories' ? (
            <div>
              <p>{t('categories.description')}</p>
              <form className="sync-form" onSubmit={addCategory}>
                <label>
                  {t('categories.code')}
                  <input
                    required
                    value={categoryForm.code}
                    onChange={(event) => setCategoryForm({ ...categoryForm, code: event.target.value })}
                  />
                </label>
                <label>
                  {t('categories.label')}
                  <input
                    required
                    value={categoryForm.label}
                    onChange={(event) => setCategoryForm({ ...categoryForm, label: event.target.value })}
                  />
                </label>
                <label>
                  {t('categories.parent')}
                  <select
                    value={categoryForm.parentCode}
                    onChange={(event) =>
                      setCategoryForm({ ...categoryForm, parentCode: event.target.value })
                    }
                  >
                    <option value="">{t('categories.topLevel')}</option>
                    {topCategories.map((category) => (
                      <option key={category.code} value={category.code}>
                        {category.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('categories.mode')}
                  <select
                    value={categoryForm.moderationMode}
                    onChange={(event) =>
                      setCategoryForm({
                        ...categoryForm,
                        moderationMode: event.target.value as 'normal' | 'strict',
                      })
                    }
                  >
                    <option value="normal">{t('categories.mode.normal')}</option>
                    <option value="strict">{t('categories.mode.strict')}</option>
                  </select>
                </label>
                <label>
                  {t('categories.age')}
                  <select
                    value={categoryForm.ageRating}
                    onChange={(event) =>
                      setCategoryForm({ ...categoryForm, ageRating: event.target.value })
                    }
                  >
                    {['0+', '6+', '12+', '16+', '18+'].map((rating) => (
                      <option key={rating} value={rating}>
                        {rating}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" disabled={busyId === 'add-category'}>
                  {t('categories.add')}
                </button>
              </form>

              {topCategories.length === 0 ? <p className="muted">{t('categories.empty')}</p> : null}
              <div className="category-list">
                {topCategories.map((parent) => (
                  <div key={parent.code} className="category-group">
                    <CategoryRow category={parent} onSave={saveCategory} onDelete={deleteCategory} />
                    {categories
                      .filter((category) => category.parentCode === parent.code)
                      .map((child) => (
                        <CategoryRow
                          key={child.code}
                          category={child}
                          onSave={saveCategory}
                          onDelete={deleteCategory}
                        />
                      ))}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'moderation' ? (
            <div>
              <h2>{t('moderation.title')}</h2>
              {queue.length === 0 ? <p className="muted">{t('moderation.queueEmpty')}</p> : null}
              <div className="moderation-list">
                {queue.map((listing) => (
                  <article className="moderation-card" key={listing.id}>
                    <div className="moderation-head">
                      <h3>{listing.title}</h3>
                      <span className="badge badge-age">{listing.age_rating}</span>
                    </div>
                    <p className="price">
                      {listing.price === null
                        ? t('listing.free')
                        : t('listing.price', { amount: formatAmount(listing.price) })}
                    </p>
                    <p className="meta">
                      {listing.category.label}
                      {listing.subcategory ? ` · ${listing.subcategory.label}` : ''}
                    </p>
                    <p>{listing.description}</p>
                    <p>
                      {t('moderation.phone')}: <a href={`tel:${listing.phone}`}>{listing.phone}</a>
                    </p>
                    <p className="muted">
                      {t('listing.seller')}:{' '}
                      {listing.seller.username ? `@${listing.seller.username}` : listing.seller.first_name}
                      {listing.moderation_reason
                        ? ` · ${t('moderation.reason')}: ${listing.moderation_reason}`
                        : ''}
                    </p>
                    <div className="sync-actions">
                      <button
                        type="button"
                        disabled={busyId === `moderation-${listing.id}`}
                        onClick={() => void moderate(listing, 'approve')}
                      >
                        {t('moderation.approve')}
                      </button>
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busyId === `moderation-${listing.id}`}
                        onClick={() => void moderate(listing, 'reject')}
                      >
                        {t('moderation.reject')}
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busyId === `moderation-${listing.id}`}
                        onClick={() => void moderate(listing, 'hide')}
                      >
                        {t('moderation.hide')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'rules' ? (
            <div>
              <p>{t('rules.description')}</p>
              <form className="sync-form" onSubmit={addModerationRule}>
                <label>
                  {t('rules.code')}
                  <input
                    required
                    value={ruleModForm.code}
                    onChange={(event) => setRuleModForm({ ...ruleModForm, code: event.target.value })}
                  />
                </label>
                <label>
                  {t('rules.kind')}
                  <select
                    value={ruleModForm.kind}
                    onChange={(event) =>
                      setRuleModForm({
                        ...ruleModForm,
                        kind: event.target.value as ModerationRule['kind'],
                      })
                    }
                  >
                    <option value="term">{t('rules.kind.term')}</option>
                    <option value="regex">{t('rules.kind.regex')}</option>
                    <option value="category">{t('rules.kind.category')}</option>
                  </select>
                </label>
                <label>
                  {t('rules.value')}
                  <input
                    required
                    value={ruleModForm.value}
                    onChange={(event) => setRuleModForm({ ...ruleModForm, value: event.target.value })}
                  />
                </label>
                <label>
                  {t('rules.action')}
                  <select
                    value={ruleModForm.action}
                    onChange={(event) =>
                      setRuleModForm({
                        ...ruleModForm,
                        action: event.target.value as ModerationRule['action'],
                      })
                    }
                  >
                    <option value="reject">{t('rules.action.reject')}</option>
                    <option value="review">{t('rules.action.review')}</option>
                  </select>
                </label>
                <button type="submit" disabled={busyId === 'add-rules'}>
                  {t('rules.add')}
                </button>
              </form>

              {moderationRules.length === 0 ? <p className="muted">{t('rules.empty')}</p> : null}
              <div className="sync-list">
                {moderationRules.map((rule) => (
                  <article className="sync-rule" key={rule.id}>
                    <div>
                      <strong>{rule.code}</strong>
                      <p>
                        {t(`rules.kind.${rule.kind}`)}: {rule.value} ·{' '}
                        {t(`rules.action.${rule.action}`)}
                      </p>
                      <span className={rule.enabled ? 'sync-enabled' : 'sync-disabled'}>
                        {rule.enabled ? t('common.enabled') : t('common.disabled')} · v{rule.version}
                      </span>
                    </div>
                    <div className="sync-actions">
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busyId === `mod-rule-${rule.id}`}
                        onClick={() => void toggleModerationRule(rule)}
                      >
                        {rule.enabled ? t('common.disable') : t('common.enable')}
                      </button>
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busyId === `mod-rule-${rule.id}`}
                        onClick={() => void deleteModerationRule(rule)}
                      >
                        {t('common.delete')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}