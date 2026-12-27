import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  createAdSchedule,
  createAdTemplate,
  deleteAdSchedule,
  deleteAdTemplate,
  deleteAdTemplateMedia,
  fetchAdTemplateMedia,
  getAdChannels,
  getAdSchedules,
  getAdTemplates,
  runAdSchedule,
  updateAdSchedule,
  updateAdTemplate,
  uploadAdTemplateMedia,
} from '../api';
import { localizeError, t } from '../i18n/ru';
import type { AdChannel, AdPublication, AdSchedule, AdTemplate } from '../types';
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

type TemplateForm = {
  id: number | null;
  name: string;
  text: string;
  linksText: string;
  legalText: string;
};

type ScheduleForm = {
  id: number | null;
  templateId: number | null;
  name: string;
  maxChatIds: string[];
  timezone: string;
  scheduleType: 'once' | 'recurring';
  publishAtLocal: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  time: string;
  days: number[];
  dayOfMonth: number;
  pinCount: number;
  pinUnit: 'hours' | 'days';
  enabled: boolean;
};

const EMPTY_TEMPLATE: TemplateForm = { id: null, name: '', text: '', linksText: '', legalText: '' };

function localInputInTimeZone(date: Date, timeZone: string): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Krasnoyarsk',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts: Record<string, string> = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== 'literal') parts[part.type] = part.value;
    }
    const hour = parts.hour === '24' ? '00' : parts.hour;
    return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`;
  } catch {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
}

function formatDate(value: string | null | undefined, timeZone?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: timeZone || undefined,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString('ru-RU');
  }
}

function toPinFields(minutes: number): { count: number; unit: 'hours' | 'days' } {
  if (minutes > 0 && minutes % 1440 === 0) return { count: minutes / 1440, unit: 'days' };
  if (minutes > 0) return { count: Math.round((minutes / 60) * 10) / 10, unit: 'hours' };
  return { count: 0, unit: 'hours' };
}

function pinLabel(minutes: number): string {
  if (!minutes) return t('content.ads.pub.notPinned');
  const fields = toPinFields(minutes);
  const unit = t(fields.unit === 'days' ? 'content.ads.schedule.pin.days' : 'content.ads.schedule.pin.hours');
  return t('content.ads.schedule.pinValue', { count: fields.count, unit });
}

function defaultScheduleForm(templates: AdTemplate[], channels: AdChannel[]): ScheduleForm {
  const template = templates[0] || null;
  const preferredChannel =
    channels.find((channel) => channel.source === 'content' && channel.enabled)?.chatId ||
    channels[0]?.chatId ||
    '';
  return {
    id: null,
    templateId: template ? template.id : null,
    name: template?.name || '',
    maxChatIds: preferredChannel ? [preferredChannel] : [],
    timezone: 'Asia/Krasnoyarsk',
    scheduleType: 'once',
    publishAtLocal: localInputInTimeZone(new Date(Date.now() + 3_600_000), 'Asia/Krasnoyarsk'),
    frequency: 'weekly',
    time: '10:00',
    days: [1, 3, 5],
    dayOfMonth: 1,
    pinCount: 0,
    pinUnit: 'hours',
    enabled: true,
  };
}

function recurrenceLabel(schedule: AdSchedule): string {
  const recurrence = schedule.recurrence;
  if (recurrence.frequency === 'daily') {
    return t('content.ads.schedule.recurring.daily', { time: recurrence.time });
  }
  if (recurrence.frequency === 'monthly') {
    return t('content.ads.schedule.recurring.monthly', {
      day: recurrence.dayOfMonth || 1,
      time: recurrence.time,
    });
  }
  const days = (recurrence.days || []).map((day) => t(WEEKDAY_KEYS[day] || '')).join(', ');
  return t('content.ads.schedule.recurring.weekly', { days, time: recurrence.time });
}

export default function AdsAdminSection({ token }: { token: string | null }) {
  const toast = useToast();
  const toastSuccess = useCallback((message: string) => toast(message), [toast]);
  const toastError = useCallback((message: string) => toast(message, 'error'), [toast]);

  const [templates, setTemplates] = useState<AdTemplate[]>([]);
  const [schedules, setSchedules] = useState<AdSchedule[]>([]);
  const [publications, setPublications] = useState<AdPublication[]>([]);
  const [channels, setChannels] = useState<AdChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [templateForm, setTemplateForm] = useState<TemplateForm>(EMPTY_TEMPLATE);
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const mediaUrlsRef = useRef<string[]>([]);
  const [scheduleForm, setScheduleForm] = useState<ScheduleForm>(() =>
    defaultScheduleForm([], [])
  );

  const replaceMediaUrls = useCallback((urls: string[]) => {
    for (const url of mediaUrlsRef.current) URL.revokeObjectURL(url);
    mediaUrlsRef.current = urls;
    setMediaUrls(urls);
  }, []);

  const loadMedia = useCallback(
    async (template: AdTemplate | null) => {
      if (!template || !template.media?.length) {
        replaceMediaUrls([]);
        return;
      }
      const urls = await Promise.all(
        template.media.map(async (media) => {
          try {
            const blob = await fetchAdTemplateMedia(token, template.id, media.index);
            return URL.createObjectURL(blob);
          } catch {
            return '';
          }
        })
      );
      replaceMediaUrls(urls);
    },
    [replaceMediaUrls, token]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [templatesResponse, schedulesResponse, channelsResponse] = await Promise.all([
        getAdTemplates(token),
        getAdSchedules(token),
        getAdChannels(token),
      ]);
      setTemplates(templatesResponse.templates);
      setSchedules(schedulesResponse.schedules);
      setPublications(schedulesResponse.publications);
      setChannels(channelsResponse.channels);
      setScheduleForm((current) => {
        if (current.id || current.templateId || current.maxChatIds.length) return current;
        return defaultScheduleForm(templatesResponse.templates, channelsResponse.channels);
      });
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setLoading(false);
    }
  }, [toastError, token]);

  const loadScheduleData = useCallback(async () => {
    try {
      const response = await getAdSchedules(token);
      setSchedules(response.schedules);
      setPublications(response.publications);
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    }
  }, [toastError, token]);

  useEffect(() => {
    void loadAll();
    return () => {
      for (const url of mediaUrlsRef.current) URL.revokeObjectURL(url);
      mediaUrlsRef.current = [];
    };
  }, [loadAll]);

  const editingTemplate = useMemo(
    () => templates.find((item) => item.id === templateForm.id) || null,
    [templateForm.id, templates]
  );
  const previewTemplate = useMemo(
    () => templates.find((item) => item.id === scheduleForm.templateId) || null,
    [scheduleForm.templateId, templates]
  );
  const channelTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const channel of channels) map.set(channel.chatId, channel.title);
    return map;
  }, [channels]);
  const scheduleNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const schedule of schedules) map.set(schedule.id, schedule.name || `#${schedule.id}`);
    return map;
  }, [schedules]);

  function resetTemplateForm() {
    setTemplateForm(EMPTY_TEMPLATE);
    replaceMediaUrls([]);
  }

  function startNewTemplate() {
    resetTemplateForm();
  }

  async function startEditTemplate(template: AdTemplate) {
    setTemplateForm({
      id: template.id,
      name: template.name,
      text: template.text,
      linksText: template.linksText,
      legalText: template.legalText,
    });
    await loadMedia(template);
  }

  async function saveTemplate(event: FormEvent) {
    event.preventDefault();
    setBusy('ads-template-save');
    try {
      const payload = {
        name: templateForm.name.trim(),
        text: templateForm.text.trim(),
        linksText: templateForm.linksText.trim(),
        legalText: templateForm.legalText.trim(),
      };
      const result = templateForm.id
        ? await updateAdTemplate(token, templateForm.id, payload)
        : await createAdTemplate(token, payload);
      const saved = result.template;
      setTemplateForm((current) => ({ ...current, id: saved.id }));
      setTemplates((current) => {
        const exists = current.some((item) => item.id === saved.id);
        return exists
          ? current.map((item) => (item.id === saved.id ? saved : item))
          : [saved, ...current];
      });
      toastSuccess(t('content.ads.saved'));
      if (!templateForm.id) {
        await loadMedia(saved);
      }
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeTemplate(template: AdTemplate) {
    const label = template.name || template.text.slice(0, 40);
    if (!window.confirm(t('content.ads.deleteConfirm', { name: label }))) return;
    setBusy(`ads-template-delete-${template.id}`);
    try {
      await deleteAdTemplate(token, template.id);
      toastSuccess(t('content.ads.deleted'));
      if (templateForm.id === template.id) resetTemplateForm();
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      setScheduleForm((current) =>
        current.templateId === template.id ? { ...current, templateId: null } : current
      );
      await loadScheduleData();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function uploadTemplateMedia(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!templateForm.id || !files.length) return;
    setBusy('ads-template-media');
    try {
      let current = editingTemplate;
      let count = current?.media.length || 0;
      let skipped = false;
      for (const file of files) {
        if (count >= 10) {
          skipped = true;
          break;
        }
        const result = await uploadAdTemplateMedia(token, templateForm.id, file);
        current = result.template;
        count = current.media.length;
        setTemplates((items) =>
          items.map((item) => (item.id === current?.id ? current : item))
        );
      }
      if (current) await loadMedia(current);
      if (skipped) toastError(t('errors.ads.media_limit'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeTemplateMedia(index: number) {
    if (!templateForm.id) return;
    setBusy(`ads-media-delete-${index}`);
    try {
      const result = await deleteAdTemplateMedia(token, templateForm.id, index);
      const saved = result.template;
      setTemplates((items) => items.map((item) => (item.id === saved.id ? saved : item)));
      await loadMedia(saved);
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  function resetScheduleForm(explicitTemplate?: AdTemplate) {
    if (explicitTemplate) {
      setScheduleForm((current) => ({
        ...defaultScheduleForm(templates, channels),
        templateId: explicitTemplate.id,
        name: explicitTemplate.name,
        maxChatIds: current.maxChatIds.length
          ? current.maxChatIds
          : defaultScheduleForm(templates, channels).maxChatIds,
      }));
      return;
    }
    setScheduleForm(defaultScheduleForm(templates, channels));
  }

  function startSchedule(template: AdTemplate) {
    resetScheduleForm(template);
  }

  function startEditSchedule(schedule: AdSchedule) {
    const pin = toPinFields(schedule.pinDurationMinutes);
    setScheduleForm({
      id: schedule.id,
      templateId: schedule.templateId,
      name: schedule.name,
      maxChatIds: schedule.maxChatIds,
      timezone: schedule.timezone || 'Asia/Krasnoyarsk',
      scheduleType: schedule.scheduleType,
      publishAtLocal:
        schedule.publishAtLocal ||
        localInputInTimeZone(new Date(Date.now() + 3_600_000), schedule.timezone || 'Asia/Krasnoyarsk'),
      frequency: schedule.recurrence.frequency || 'weekly',
      time: schedule.recurrence.time || '10:00',
      days: schedule.recurrence.days?.length ? schedule.recurrence.days : [1],
      dayOfMonth: schedule.recurrence.dayOfMonth || 1,
      pinCount: pin.count,
      pinUnit: pin.unit,
      enabled: schedule.enabled,
    });
  }

  function selectScheduleTemplate(templateId: number) {
    const template = templates.find((item) => item.id === templateId) || null;
    setScheduleForm((current) => ({
      ...current,
      templateId,
      name: template ? template.name : current.name,
    }));
  }

  function toggleChannel(chatId: string, checked: boolean) {
    setScheduleForm((current) => ({
      ...current,
      maxChatIds: checked
        ? [...current.maxChatIds, chatId].filter((id, index, list) => list.indexOf(id) === index)
        : current.maxChatIds.filter((id) => id !== chatId),
    }));
  }

  function toggleDay(day: number, checked: boolean) {
    setScheduleForm((current) => ({
      ...current,
      days: checked
        ? [...current.days, day].sort((a, b) => a - b)
        : current.days.filter((item) => item !== day),
    }));
  }

  async function saveSchedule(event: FormEvent) {
    event.preventDefault();
    if (!scheduleForm.templateId || !scheduleForm.maxChatIds.length) {
      toastError(t('content.ads.schedule.fillRequired'));
      return;
    }
    if (scheduleForm.scheduleType === 'once' && !scheduleForm.publishAtLocal) {
      toastError(t('content.ads.schedule.fillRequired'));
      return;
    }
    if (scheduleForm.scheduleType === 'recurring') {
      if (scheduleForm.frequency === 'weekly' && !scheduleForm.days.length) {
        toastError(t('content.ads.schedule.selectDays'));
        return;
      }
      if (!scheduleForm.time) {
        toastError(t('content.ads.schedule.fillRequired'));
        return;
      }
    }
    setBusy('ads-schedule-save');
    try {
      const pinDurationMinutes = Math.max(
        0,
        Math.round(Number(scheduleForm.pinCount || 0) * (scheduleForm.pinUnit === 'days' ? 1440 : 60))
      );
      const payload = {
        templateId: scheduleForm.templateId,
        name: scheduleForm.name.trim(),
        maxChatIds: scheduleForm.maxChatIds,
        timezone: scheduleForm.timezone.trim() || 'Asia/Krasnoyarsk',
        scheduleType: scheduleForm.scheduleType,
        ...(scheduleForm.scheduleType === 'once'
          ? { publishAtLocal: scheduleForm.publishAtLocal }
          : {
              recurrence: {
                frequency: scheduleForm.frequency,
                time: scheduleForm.time,
                days: scheduleForm.frequency === 'weekly' ? scheduleForm.days : [],
                ...(scheduleForm.frequency === 'monthly'
                  ? { dayOfMonth: Number(scheduleForm.dayOfMonth) }
                  : {}),
              },
            }),
        pinDurationMinutes,
        enabled: scheduleForm.enabled,
      };
      if (scheduleForm.id) {
        await updateAdSchedule(token, scheduleForm.id, payload);
      } else {
        await createAdSchedule(token, {
          ...payload,
          templateId: scheduleForm.templateId,
        });
      }
      toastSuccess(t('content.ads.scheduleSaved'));
      resetScheduleForm();
      await loadScheduleData();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeSchedule(schedule: AdSchedule) {
    if (!window.confirm(t('content.ads.scheduleDeleteConfirm', { name: schedule.name || `#${schedule.id}` }))) {
      return;
    }
    setBusy(`ads-schedule-delete-${schedule.id}`);
    try {
      await deleteAdSchedule(token, schedule.id);
      toastSuccess(t('content.ads.scheduleDeleted'));
      if (scheduleForm.id === schedule.id) resetScheduleForm();
      await loadScheduleData();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function runSchedule(schedule: AdSchedule) {
    setBusy(`ads-run-${schedule.id}`);
    try {
      const result = await runAdSchedule(token, schedule.id);
      if (result.ok) {
        toastSuccess(t('content.ads.runNowDone'));
      } else if (result.results.some((item) => item.ok)) {
        toastError(t('content.ads.runNowPartial'));
      } else {
        const firstError = result.results.find((item) => item.error)?.error || '';
        toastError(t('content.ads.runNowFailed', { error: firstError }));
      }
      await loadScheduleData();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function refreshChannels() {
    setBusy('ads-channels');
    try {
      const response = await getAdChannels(token, true);
      setChannels(response.channels);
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
        <strong>{t('content.ads.templatesTitle')}</strong>
        <button type="button" className="secondary-button" onClick={startNewTemplate}>
          {t('content.ads.newTemplate')}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={busy === 'ads-channels'}
          onClick={() => void refreshChannels()}
        >
          {t('content.ads.channelsRefresh')}
        </button>
      </div>

      {templates.length === 0 ? (
        <p className="muted">{t('content.ads.templatesEmpty')}</p>
      ) : (
        <table className="content-table">
          <thead>
            <tr>
              <th>{t('content.ads.field.name')}</th>
              <th>{t('content.ads.field.media')}</th>
              <th>{t('content.ads.field.text')}</th>
              <th>{t('content.table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {templates.map((template) => (
              <tr key={template.id}>
                <td>{template.name || `#${template.id}`}</td>
                <td>{template.media.length}</td>
                <td>{template.text.slice(0, 120)}</td>
                <td>
                  <div className="content-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void startEditTemplate(template)}
                    >
                      {t('content.ads.edit')}
                    </button>
                    <button type="button" className="secondary-button" onClick={() => startSchedule(template)}>
                      {t('content.ads.schedule')}
                    </button>
                    <button
                      type="button"
                      className="danger-button"
                      disabled={busy === `ads-template-delete-${template.id}`}
                      onClick={() => void removeTemplate(template)}
                    >
                      {t('content.ads.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>{templateForm.id ? t('content.ads.editTitle') : t('content.ads.createTitle')}</h3>
      <form className="content-grid" onSubmit={(event) => void saveTemplate(event)}>
        <label>
          {t('content.ads.field.name')}
          <input
            value={templateForm.name}
            onChange={(event) => setTemplateForm({ ...templateForm, name: event.target.value })}
          />
        </label>
        <label>
          {t('content.ads.field.links')}
          <textarea
            rows={3}
            value={templateForm.linksText}
            onChange={(event) => setTemplateForm({ ...templateForm, linksText: event.target.value })}
          />
        </label>
        <label>
          {t('content.ads.field.legal')}
          <textarea
            rows={3}
            value={templateForm.legalText}
            onChange={(event) => setTemplateForm({ ...templateForm, legalText: event.target.value })}
          />
        </label>
        <label>
          {t('content.ads.field.text')}
          <textarea
            rows={8}
            required
            value={templateForm.text}
            onChange={(event) => setTemplateForm({ ...templateForm, text: event.target.value })}
          />
        </label>
        <div className="content-actions">
          <button type="submit" disabled={busy === 'ads-template-save'}>
            {t('common.save')}
          </button>
          <button type="button" className="secondary-button" onClick={resetTemplateForm}>
            {t('common.cancel')}
          </button>
        </div>
      </form>

      <div className="content-media">
        <strong>{t('content.ads.field.media')}</strong>
        {templateForm.id ? (
          <>
            <input
              type="file"
              accept="image/*"
              multiple
              disabled={busy === 'ads-template-media' || mediaUrls.length >= 10}
              onChange={(event) => void uploadTemplateMedia(event)}
            />
            {mediaUrls.length === 0 ? (
              <p className="muted">{t('content.ads.mediaEmpty')}</p>
            ) : (
              <div className="ads-media-grid">
                {templateForm.id && editingTemplate
                  ? editingTemplate.media.map((media, index) =>
                      mediaUrls[index] ? (
                        <div key={`${media.index}-${index}`} className="ads-media-item">
                          <img
                            src={mediaUrls[index]}
                            alt={templateForm.name || t('content.ads.field.media')}
                          />
                          <button
                            type="button"
                            className="danger-button"
                            disabled={busy === `ads-media-delete-${index}`}
                            onClick={() => void removeTemplateMedia(index)}
                          >
                            {t('content.ads.mediaRemove')}
                          </button>
                        </div>
                      ) : null
                    )
                  : null}
              </div>
            )}
          </>
        ) : (
          <p className="muted">{t('content.ads.mediaSaveFirst')}</p>
        )}
      </div>

      <div className="content-card-head">
        <strong>{t('content.ads.channelsTitle')}</strong>
      </div>
      {channels.length === 0 ? (
        <p className="muted">{t('content.ads.channelsEmpty')}</p>
      ) : (
        <ul className="ads-channels">
          {channels.map((channel) => (
            <li key={channel.chatId}>
              <strong>{channel.title}</strong>{' '}
              <small>
                {channel.chatId} ·{' '}
                {channel.source === 'content'
                  ? t('content.ads.channelSourceContent')
                  : channel.isAdmin
                    ? t('content.ads.channelAdmin')
                    : t('content.ads.channelUnknown')}
              </small>
            </li>
          ))}
        </ul>
      )}

      <div className="content-card-head">
        <strong>{t('content.ads.schedulesTitle')}</strong>
        <button
          type="button"
          className="secondary-button"
          disabled={!templates.length}
          onClick={() => resetScheduleForm()}
        >
          {t('content.ads.scheduleCreateTitle')}
        </button>
      </div>
      {schedules.length === 0 ? (
        <p className="muted">{t('content.ads.schedulesEmpty')}</p>
      ) : (
        <table className="content-table">
          <thead>
            <tr>
              <th>{t('content.ads.col.name')}</th>
              <th>{t('content.ads.col.schedule')}</th>
              <th>{t('content.ads.col.channels')}</th>
              <th>{t('content.ads.col.pin')}</th>
              <th>{t('content.ads.col.status')}</th>
              <th>{t('content.table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {schedules.map((schedule) => (
              <tr key={schedule.id}>
                <td>
                  {schedule.name || `#${schedule.id}`}
                  {schedule.lastPublishedAt ? (
                    <>
                      <br />
                      <small>
                        {t('content.ads.schedule.lastPublished', {
                          date: formatDate(schedule.lastPublishedAt, schedule.timezone),
                        })}
                      </small>
                    </>
                  ) : null}
                  {schedule.lastError ? (
                    <>
                      <br />
                      <small className="error">{schedule.lastError}</small>
                    </>
                  ) : null}
                </td>
                <td>
                  {schedule.scheduleType === 'once'
                    ? t('content.ads.schedule.oneTime', {
                        date: formatDate(schedule.publishAt, schedule.timezone),
                      })
                    : recurrenceLabel(schedule)}
                  <br />
                  <small>{schedule.timezone}</small>
                </td>
                <td>
                  {schedule.maxChatIds
                    .map((chatId) => channelTitles.get(chatId) || chatId)
                    .join(', ')}
                </td>
                <td>{pinLabel(schedule.pinDurationMinutes)}</td>
                <td>
                  <span className="status-badge">
                    {t(`content.ads.schedule.status.${schedule.status}`)}
                  </span>
                  <br />
                  <small>{schedule.enabled ? t('content.ads.schedule.field.enabled') : t('content.recurring.disabled')}</small>
                </td>
                <td>
                  <div className="content-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => startEditSchedule(schedule)}
                    >
                      {t('content.ads.edit')}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy === `ads-run-${schedule.id}`}
                      onClick={() => void runSchedule(schedule)}
                    >
                      {t('content.ads.runNow')}
                    </button>
                    <button
                      type="button"
                      className="danger-button"
                      disabled={busy === `ads-schedule-delete-${schedule.id}`}
                      onClick={() => void removeSchedule(schedule)}
                    >
                      {t('content.ads.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>{scheduleForm.id ? t('content.ads.scheduleEditTitle') : t('content.ads.scheduleCreateTitle')}</h3>
      <form className="content-grid" onSubmit={(event) => void saveSchedule(event)}>
        <label>
          {t('content.ads.schedule.field.template')}
          <select
            required
            value={scheduleForm.templateId ?? ''}
            onChange={(event) => selectScheduleTemplate(Number(event.target.value))}
          >
            <option value="" disabled>
              —
            </option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name || `#${template.id}`}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('content.ads.schedule.field.name')}
          <input
            value={scheduleForm.name}
            onChange={(event) => setScheduleForm({ ...scheduleForm, name: event.target.value })}
          />
        </label>
        <label>
          {t('content.ads.schedule.field.type')}
          <select
            value={scheduleForm.scheduleType}
            onChange={(event) =>
              setScheduleForm({
                ...scheduleForm,
                scheduleType: event.target.value as 'once' | 'recurring',
              })
            }
          >
            <option value="once">{t('content.ads.schedule.type.once')}</option>
            <option value="recurring">{t('content.ads.schedule.type.recurring')}</option>
          </select>
        </label>
        <label>
          {t('content.ads.schedule.field.timezone')}
          <input
            required
            value={scheduleForm.timezone}
            onChange={(event) => setScheduleForm({ ...scheduleForm, timezone: event.target.value })}
          />
        </label>
        {scheduleForm.scheduleType === 'once' ? (
          <label>
            {t('content.ads.schedule.field.datetime')}
            <input
              type="datetime-local"
              required
              value={scheduleForm.publishAtLocal}
              onChange={(event) => setScheduleForm({ ...scheduleForm, publishAtLocal: event.target.value })}
            />
          </label>
        ) : (
          <>
            <label>
              {t('content.ads.schedule.field.frequency')}
              <select
                value={scheduleForm.frequency}
                onChange={(event) =>
                  setScheduleForm({
                    ...scheduleForm,
                    frequency: event.target.value as 'daily' | 'weekly' | 'monthly',
                  })
                }
              >
                <option value="daily">{t('content.ads.schedule.freq.daily')}</option>
                <option value="weekly">{t('content.ads.schedule.freq.weekly')}</option>
                <option value="monthly">{t('content.ads.schedule.freq.monthly')}</option>
              </select>
            </label>
            <label>
              {t('content.ads.schedule.field.time')}
              <input
                type="time"
                required
                value={scheduleForm.time}
                onChange={(event) => setScheduleForm({ ...scheduleForm, time: event.target.value })}
              />
            </label>
            {scheduleForm.frequency === 'monthly' ? (
              <label>
                {t('content.ads.schedule.field.dayOfMonth')}
                <input
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={scheduleForm.dayOfMonth}
                  onChange={(event) =>
                    setScheduleForm({ ...scheduleForm, dayOfMonth: Number(event.target.value) })
                  }
                />
              </label>
            ) : null}
            {scheduleForm.frequency === 'weekly' ? (
              <div className="content-days">
                <span>{t('content.ads.schedule.field.days')}</span>
                <div className="content-days-list">
                  {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                    <label key={day} className="check compact">
                      <input
                        type="checkbox"
                        checked={scheduleForm.days.includes(day)}
                        onChange={(event) => toggleDay(day, event.target.checked)}
                      />
                      {t(WEEKDAY_KEYS[day])}
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
        <label>
          {t('content.ads.schedule.field.pin')}
          <div className="content-plan-row">
            <input
              type="number"
              min={0}
              step="0.5"
              value={scheduleForm.pinCount}
              onChange={(event) =>
                setScheduleForm({ ...scheduleForm, pinCount: Number(event.target.value) })
              }
            />
            <select
              value={scheduleForm.pinUnit}
              onChange={(event) =>
                setScheduleForm({ ...scheduleForm, pinUnit: event.target.value as 'hours' | 'days' })
              }
            >
              <option value="hours">{t('content.ads.schedule.pin.hours')}</option>
              <option value="days">{t('content.ads.schedule.pin.days')}</option>
            </select>
          </div>
        </label>
        <label className="check compact">
          <input
            type="checkbox"
            checked={scheduleForm.enabled}
            onChange={(event) => setScheduleForm({ ...scheduleForm, enabled: event.target.checked })}
          />
          {t('content.ads.schedule.field.enabled')}
        </label>
        <div>
          <span>{t('content.ads.schedule.field.channels')}</span>
          {channels.length === 0 ? (
            <p className="muted">{t('content.ads.channelsEmpty')}</p>
          ) : (
            <div className="content-days-list">
              {channels.map((channel) => (
                <label key={channel.chatId} className="check compact">
                  <input
                    type="checkbox"
                    checked={scheduleForm.maxChatIds.includes(channel.chatId)}
                    onChange={(event) => toggleChannel(channel.chatId, event.target.checked)}
                  />
                  {channel.title} ({channel.chatId})
                </label>
              ))}
            </div>
          )}
        </div>
        {previewTemplate ? (
          <div>
            <strong>{t('content.ads.schedule.field.contentPreview')}</strong>
            <pre className="ads-preview">{previewTemplate.text}</pre>
            {previewTemplate.linksText ? <pre className="ads-preview">{previewTemplate.linksText}</pre> : null}
            {previewTemplate.legalText ? <pre className="ads-preview">{previewTemplate.legalText}</pre> : null}
            <small>
              {t('content.ads.field.media')}: {previewTemplate.media.length}
            </small>
          </div>
        ) : null}
        <div className="content-actions">
          <button type="submit" disabled={busy === 'ads-schedule-save'}>
            {t('common.save')}
          </button>
          <button type="button" className="secondary-button" onClick={() => resetScheduleForm()}>
            {t('common.cancel')}
          </button>
        </div>
      </form>

      <div className="content-card-head">
        <strong>{t('content.ads.publicationsTitle')}</strong>
      </div>
      {publications.length === 0 ? (
        <p className="muted">{t('content.ads.publicationsEmpty')}</p>
      ) : (
        <table className="content-table">
          <thead>
            <tr>
              <th>{t('content.ads.publications.col.schedule')}</th>
              <th>{t('content.ads.publications.col.channel')}</th>
              <th>{t('content.ads.publications.col.planned')}</th>
              <th>{t('content.ads.publications.col.status')}</th>
              <th>{t('content.ads.publications.col.pin')}</th>
              <th>{t('content.ads.publications.col.error')}</th>
            </tr>
          </thead>
          <tbody>
            {publications.map((publication) => (
              <tr key={publication.id}>
                <td>{scheduleNames.get(publication.scheduleId) || `#${publication.scheduleId}`}</td>
                <td>{channelTitles.get(publication.maxChatId) || publication.maxChatId}</td>
                <td>{formatDate(publication.scheduledFor)}</td>
                <td>
                  <span
                    className={`status-badge ${
                      publication.status === 'published'
                        ? 'status-sent'
                        : publication.status === 'failed'
                          ? 'status-failed'
                          : publication.status === 'sending'
                            ? 'status-sending'
                            : ''
                    }`}
                  >
                    {t(`content.ads.pub.status.${publication.status}`)}
                  </span>
                </td>
                <td>
                  {publication.pinnedUntil
                    ? publication.unpinnedAt
                      ? t('content.ads.pub.unpinnedAt', { date: formatDate(publication.unpinnedAt) })
                      : t('content.ads.pub.pinnedUntil', { date: formatDate(publication.pinnedUntil) })
                    : t('content.ads.pub.notPinned')}
                </td>
                <td>{publication.error || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
