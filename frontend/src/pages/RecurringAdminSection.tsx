import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  createRecurringPost,
  deleteRecurringPost,
  fetchRecurringMedia,
  getRecurringPosts,
  refreshRecurringPost,
  runRecurringPost,
  updateRecurringPost,
  uploadRecurringMedia,
} from '../api';
import { localizeError, t } from '../i18n/ru';
import type { RecurringPost } from '../types';
import { useToast } from '../components/Toast';

const WEEKDAY_KEYS: Record<number, string> = {
  1: 'content.recurring.day.1',
  2: 'content.recurring.day.2',
  3: 'content.recurring.day.3',
  4: 'content.recurring.day.4',
  5: 'content.recurring.day.5',
  6: 'content.recurring.day.6',
  7: 'content.recurring.day.7',
};

function slotsToText(post: RecurringPost): string {
  return (post.slots || []).map((slot) => `${slot.day} ${slot.time}`).join(', ');
}

function parseSlotsText(value: string): { day: number; time: string }[] {
  const out: { day: number; time: string }[] = [];
  for (const part of String(value || '').split(',')) {
    const match = /^\s*([1-7])\s+([0-2]\d:[0-5]\d)\s*$/.exec(part);
    if (!match) continue;
    const day = Number(match[1]);
    const time = match[2];
    if (day >= 1 && day <= 7) out.push({ day, time });
  }
  return out;
}

function formatDate(value: string | null, timeZone?: string): string {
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

export default function RecurringAdminSection({ token }: { token: string | null }) {
  const toast = useToast();
  const toastSuccess = useCallback((message: string) => toast(message), [toast]);
  const toastError = useCallback((message: string) => toast(message, 'error'), [toast]);
  const [posts, setPosts] = useState<RecurringPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: '',
    text: '',
    sourceUrl: '',
    maxChatId: '',
    timezone: 'Asia/Krasnoyarsk',
    slotsText: '',
    enabled: true,
  });
  const [linkInfo, setLinkInfo] = useState<RecurringPost | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await getRecurringPosts(token);
      setPosts(response.posts);
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setLoading(false);
    }
  }, [token, toastError]);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setEditingId(null);
    setLinkInfo(null);
    setForm({ title: '', text: '', sourceUrl: '', maxChatId: '', timezone: 'Asia/Krasnoyarsk', slotsText: '', enabled: true });
    setMediaUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return null;
    });
  }

  async function loadMedia(post: RecurringPost) {
    setMediaUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return null;
    });
    if (!post.hasMedia) return;
    try {
      const blob = await fetchRecurringMedia(token, post.id);
      const url = URL.createObjectURL(blob);
      setMediaUrl(url);
    } catch {
      setMediaUrl(null);
    }
  }

  async function startEdit(post: RecurringPost) {
    setEditingId(post.id);
    setLinkInfo(post);
    setForm({
      title: post.title || '',
      text: post.text || '',
      sourceUrl: post.sourceUrl || '',
      maxChatId: post.maxChatId || '',
      timezone: post.timezone || 'Asia/Krasnoyarsk',
      slotsText: slotsToText(post),
      enabled: post.enabled,
    });
    await loadMedia(post);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy('save');
    try {
      const payload = {
        title: form.title.trim(),
        text: form.text.trim(),
        sourceUrl: form.sourceUrl.trim(),
        maxChatId: form.maxChatId.trim(),
        timezone: form.timezone.trim(),
        slots: parseSlotsText(form.slotsText),
        enabled: form.enabled,
      };
      if (editingId) {
        await updateRecurringPost(token, editingId, payload);
      } else {
        await createRecurringPost(token, payload);
      }
      toastSuccess(t('content.recurring.saved'));
      resetForm();
      await load();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function uploadMedia(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !editingId) return;
    setBusy('media');
    try {
      const result = await uploadRecurringMedia(token, editingId, file);
      await loadMedia(result.post);
      setLinkInfo(result.post);
      toastSuccess(t('content.post.uploaded'));
      setPosts((current) =>
        current.map((post) => (post.id === result.post.id ? result.post : post))
      );
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function refreshLink() {
    if (!editingId) return;
    setBusy('refresh-link');
    try {
      const result = await refreshRecurringPost(token, editingId);
      setLinkInfo(result.post);
      await loadMedia(result.post);
      toastSuccess(
        result.post.linkError
          ? t('content.recurring.refreshFailed', { error: result.post.linkError })
          : t('content.recurring.refreshed')
      );
      setPosts((current) =>
        current.map((post) => (post.id === result.post.id ? result.post : post))
      );
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function runNow(post: RecurringPost) {
    setBusy(`run-${post.id}`);
    try {
      await runRecurringPost(token, post.id);
      toastSuccess(t('content.recurring.ran'));
      await load();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function remove(post: RecurringPost) {
    if (!window.confirm(t('content.recurring.deleteConfirm', { title: post.title || post.text.slice(0, 30) }))) return;
    setBusy(`delete-${post.id}`);
    try {
      await deleteRecurringPost(token, post.id);
      toastSuccess(t('content.post.deleted'));
      if (editingId === post.id) resetForm();
      await load();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <p className="muted">{t('common.loading')}</p>;

  return (
    <div className="content-card">
      <div className="content-card-head">
        <strong>{t('content.recurring.title')}</strong>
        <button type="button" className="secondary-button" disabled={busy === 'refresh'} onClick={() => void load()}>
          {t('common.refresh')}
        </button>
      </div>
      {posts.length === 0 ? (
        <p className="muted">{t('content.recurring.empty')}</p>
      ) : (
        <table className="content-table">
          <thead>
            <tr>
              <th>{t('content.recurring.col.title')}</th>
              <th>{t('content.recurring.col.slots')}</th>
              <th>{t('content.recurring.col.status')}</th>
              <th>{t('content.table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {posts.map((post) => (
              <tr key={post.id}>
                <td>{post.title || post.text.slice(0, 70)}</td>
                <td>
                  {(post.slots || [])
                    .map((slot) => `${t(WEEKDAY_KEYS[slot.day] || '')} ${slot.time}`)
                    .join(', ')}
                  <br />
                  <small>{post.maxChatId} · {post.timezone}</small>
                </td>
                <td>
                  {post.enabled ? t('content.recurring.enabled') : t('content.recurring.disabled')}
                  {post.lastPostedAt ? (
                    <>
                      <br />
                      <small>{formatDate(post.lastPostedAt, post.timezone)}</small>
                    </>
                  ) : null}
                  {post.lastError ? (
                    <>
                      <br />
                      <small className="error">{post.lastError}</small>
                    </>
                  ) : null}
                </td>
                <td>
                  <div className="content-actions">
                    <button type="button" className="secondary-button" onClick={() => void startEdit(post)}>
                      {t('content.recurring.edit')}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy === `run-${post.id}`}
                      onClick={() => void runNow(post)}
                    >
                      {t('content.recurring.runNow')}
                    </button>
                    <button
                      type="button"
                      className="danger-button"
                      disabled={busy === `delete-${post.id}`}
                      onClick={() => void remove(post)}
                    >
                      {t('content.recurring.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>{editingId ? t('content.recurring.editTitle') : t('content.recurring.createTitle')}</h3>
      <form className="content-grid" onSubmit={(event) => void save(event)}>
        <label>
          {t('content.recurring.field.sourceUrl')}
          <input
            type="url"
            placeholder="https://example.com/page"
            value={form.sourceUrl}
            onChange={(event) => setForm({ ...form, sourceUrl: event.target.value })}
          />
        </label>
        <label>
          {t('content.recurring.field.title')}
          <input
            placeholder={linkInfo?.linkTitle || ''}
            value={form.title}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
        </label>
        <label>
          {t('content.recurring.field.maxChatId')}
          <input
            required
            value={form.maxChatId}
            onChange={(event) => setForm({ ...form, maxChatId: event.target.value })}
          />
        </label>
        <label>
          {t('content.recurring.field.timezone')}
          <input
            required
            value={form.timezone}
            onChange={(event) => setForm({ ...form, timezone: event.target.value })}
          />
        </label>
        <label>
          {t('content.recurring.field.slots')}
          <input
            value={form.slotsText}
            placeholder="1 19:00, 3 21:00, 7 18:00"
            onChange={(event) => setForm({ ...form, slotsText: event.target.value })}
          />
        </label>
        <label className="check compact">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
          />
          {t('content.recurring.field.enabled')}
        </label>
        <label>
          {t('content.recurring.field.text')}
          <textarea
            rows={6}
            placeholder={linkInfo?.linkDescription || ''}
            value={form.text}
            onChange={(event) => setForm({ ...form, text: event.target.value })}
          />
        </label>
        {linkInfo?.linkFetchedAt || linkInfo?.linkError ? (
          <p className={linkInfo?.linkError ? 'error' : 'muted'}>
            {linkInfo?.linkError
              ? t('content.recurring.linkError', { error: linkInfo.linkError })
              : t('content.recurring.linkFetched', {
                  title: linkInfo?.linkTitle || '',
                })}
          </p>
        ) : null}
        <div className="content-actions">
          <button type="submit" disabled={busy === 'save'}>
            {t('common.save')}
          </button>
          {editingId && form.sourceUrl.trim() ? (
            <button
              type="button"
              className="secondary-button"
              disabled={busy === 'refresh-link'}
              onClick={() => void refreshLink()}
            >
              {busy === 'refresh-link'
                ? t('content.recurring.refreshing')
                : t('content.recurring.refreshLink')}
            </button>
          ) : null}
          {editingId ? (
            <>
              <input
                type="file"
                accept="image/*"
                onChange={(event) => void uploadMedia(event)}
                disabled={busy === 'media'}
              />
              <button type="button" className="secondary-button" onClick={resetForm}>
                {t('common.cancel')}
              </button>
            </>
          ) : null}
        </div>
      </form>
      {editingId && mediaUrl ? (
        <div className="content-media">
          <strong>{t('content.post.media')}</strong>
          <img src={mediaUrl} alt={form.title || ''} />
        </div>
      ) : null}
    </div>
  );
}
