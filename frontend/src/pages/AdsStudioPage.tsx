import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  createAdSchedule,
  createAdTemplate,
  createAdvertiser,
  deleteAdSchedule,
  deleteAdTemplate,
  deleteAdTemplateMedia,
  deleteAdvertiser,
  downloadAdGuide,
  fetchAdTemplateMedia,
  getAdChannels,
  getAdGuide,
  getAdSchedules,
  getAdTemplates,
  getAdvertisers,
  runAdSchedule,
  updateAdSchedule,
  updateAdTemplate,
  updateAdvertiser,
  uploadAdTemplateMedia,
} from '../api';
import { localizeError, t } from '../i18n/ru';
import type { AdCategory, AdChannel, AdPublication, AdSchedule, AdTemplate, Advertiser } from '../types';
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
const CATEGORIES: AdCategory[] = [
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
const ADVERTISER_TYPES = ['legal', 'ip', 'self_employed'] as const;
const VIDEO_EXT = /\.(mp4|mov|mkv|webm)$/i;
const MAX_VIDEO_BYTES = 250 * 1024 * 1024;

type Tab = 'create' | 'templates' | 'calendar' | 'history' | 'advertisers' | 'guide';

type TemplateForm = {
  id: number | null;
  name: string;
  text: string;
  linksText: string;
  advertiserId: number | null;
  category: AdCategory;
  subcategory: string;
  erid: string;
  disclaimers: string;
  licenseInfo: string;
  registrationInfo: string;
  offerConditions: string;
  partnerMaterial: boolean;
};

type AdvertiserForm = {
  id: number | null;
  type: 'legal' | 'ip' | 'self_employed';
  name: string;
  inn: string;
  ogrn: string;
  site: string;
  address: string;
};

type ScheduleForm = {
  id: number | null;
  name: string;
  maxChatIds: string[];
  timezone: string;
  scheduleType: 'once' | 'recurring';
  publishAtLocal: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'interval' | 'dates';
  time: string;
  days: number[];
  dayOfMonth: number;
  intervalDays: number;
  startDate: string;
  datesText: string;
  pinMode: 'duration' | 'until';
  pinCount: number;
  pinUnit: 'hours' | 'days';
  pinUntilLocal: string;
  enabled: boolean;
};

const EMPTY_TEMPLATE: TemplateForm = {
  id: null,
  name: '',
  text: '',
  linksText: '',
  advertiserId: null,
  category: 'goods',
  subcategory: '',
  erid: '',
  disclaimers: '',
  licenseInfo: '',
  registrationInfo: '',
  offerConditions: '',
  partnerMaterial: false,
};

const EMPTY_ADVERTISER: AdvertiserForm = {
  id: null,
  type: 'legal',
  name: '',
  inn: '',
  ogrn: '',
  site: '',
  address: '',
};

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

function defaultScheduleForm(): ScheduleForm {
  return {
    id: null,
    name: '',
    maxChatIds: [],
    timezone: 'Asia/Krasnoyarsk',
    scheduleType: 'once',
    publishAtLocal: localInputInTimeZone(new Date(Date.now() + 3_600_000), 'Asia/Krasnoyarsk'),
    frequency: 'weekly',
    time: '10:00',
    days: [1, 3, 5],
    dayOfMonth: 1,
    intervalDays: 3,
    startDate: localInputInTimeZone(new Date(), 'Asia/Krasnoyarsk').slice(0, 10),
    datesText: '',
    pinMode: 'duration',
    pinCount: 0,
    pinUnit: 'hours',
    pinUntilLocal: '',
    enabled: true,
  };
}

function formFromTemplate(template: AdTemplate): TemplateForm {
  return {
    id: template.id,
    name: template.name,
    text: template.text,
    linksText: template.linksText,
    advertiserId: template.advertiserId,
    category: template.category,
    subcategory: template.subcategory,
    erid: template.erid,
    disclaimers: template.disclaimers,
    licenseInfo: template.licenseInfo,
    registrationInfo: template.registrationInfo,
    offerConditions: template.offerConditions,
    partnerMaterial: template.partnerMaterial,
  };
}

function templatePayload(form: TemplateForm): Record<string, unknown> {
  return {
    name: form.name.trim(),
    text: form.text.trim(),
    linksText: form.linksText.trim(),
    advertiserId: form.advertiserId,
    category: form.category,
    subcategory: form.subcategory.trim(),
    erid: form.erid.trim(),
    disclaimers: form.disclaimers.trim(),
    licenseInfo: form.licenseInfo.trim(),
    registrationInfo: form.registrationInfo.trim(),
    offerConditions: form.offerConditions.trim(),
    partnerMaterial: form.partnerMaterial,
  };
}

function buildLegalBlock(advertiser: Advertiser | null, erid: string): string {
  if (!advertiser || !advertiser.name.trim()) return '';
  const parts = [advertiser.name.trim()];
  if (advertiser.inn.trim()) parts.push(`ИНН ${advertiser.inn.trim()}`);
  if (advertiser.ogrn.trim()) parts.push(`${advertiser.type === 'legal' ? 'ОГРН' : 'ОГРНИП'} ${advertiser.ogrn.trim()}`);
  if (erid.trim()) parts.push(`erid: ${erid.trim()}`);
  return `Реклама. ${parts.join(', ')}`;
}

function mandatoryDisclaimers(form: TemplateForm): string[] {
  const text = [form.text, form.offerConditions, form.licenseInfo, form.registrationInfo].join('\n');
  const list: string[] = [];
  if (form.category === 'medicine') list.push('Имеются противопоказания. Необходима консультация специалиста.');
  if (form.category === 'bad') list.push('Не является лекарственным средством.');
  if (form.category === 'finance' && /(кредит|займ|ипотек|рассрочк|ставк|процентн|ПСК)/i.test(text)) {
    list.push('Изучите все условия кредита (займа). Оценивайте свои финансовые возможности и риски.');
  } else if (form.category === 'finance') {
    if (/(инвест|доходност|облигац|ценные бумаги|акци[ийя]|форекс)/i.test(text)) {
      list.push('Инвестиции связаны с риском потери денежных средств.');
    }
    list.push('Оценивайте свои финансовые возможности и риски.');
  }
  if (form.partnerMaterial) list.push('Материал содержит партнёрские ссылки.');
  return list;
}

function validateForm(form: TemplateForm, advertiser: Advertiser | null): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const text = form.text.trim();
  if (!text) errors.push('missing_text');
  if (!form.advertiserId || !advertiser || !advertiser.name.trim()) errors.push('missing_advertiser');
  else if (!advertiser.inn.trim()) errors.push('missing_advertiser_inn');
  if (!form.erid.trim()) errors.push('missing_erid');
  if (/(алкогол|спиртн|пивн|водк|табак|никотин|вейп|кальян|казино|букмекер|ставки на спорт|криптовалют|биткоин|наркотик|психотроп|оружи|взрывчат|дипломн|диссертац)/i.test(text)) {
    errors.push('prohibited_goods');
  }
  if (/(\d[\d\s]*\s*(\$|€|usd|eur))/i.test(text) && !/(₽|руб|рубл)/i.test(text)) errors.push('currency_not_rub');
  const forbidden = /(100\s*%|гарантир\w*\s+(доход|результат|эффект|трудоустройств)|гаранти\w*\s+(трудоустройств|доход|результат)|лечит|излечива|вылечива|без противопоказаний|полностью безопас|лучш\w*\s+на рынке)/i.test(text);
  if (forbidden) {
    if (['medicine', 'bad', 'finance', 'education'].includes(form.category)) errors.push('forbidden_claim');
    else warnings.push('forbidden_claim');
  }
  if ((form.category === 'medicine' || form.category === 'education') && !form.licenseInfo.trim()) {
    errors.push('missing_license');
  }
  if (form.category === 'bad' && !form.registrationInfo.trim()) errors.push('missing_registration');
  if (form.category === 'finance' && /(кредит|займ|ипотек|рассрочк|ставк|процентн|ПСК)/i.test(text) && !form.offerConditions.trim()) {
    errors.push('missing_offer_conditions');
  }
  if (form.category === 'real_estate' && /(долев\w*\s+строительств|ДДУ|новостройк)/i.test(text) && !form.offerConditions.trim()) {
    errors.push('missing_offer_conditions');
  }
  if (form.category === 'partner' && !form.partnerMaterial) errors.push('missing_partner_flag');
  if (/(акци[яию]|скидк|промокод|конкурс|розыгрыш|приз)/i.test(text) && !form.offerConditions.trim()) {
    errors.push('missing_offer_conditions');
  }
  return { errors, warnings };
}

function scheduleSummary(schedule: AdSchedule): string {
  if (schedule.scheduleType === 'once') {
    return t('content.ads.schedule.oneTime', { date: formatDate(schedule.publishAt, schedule.timezone) });
  }
  const rec = schedule.recurrence;
  if (rec.frequency === 'daily') return t('content.ads.schedule.recurring.daily', { time: rec.time });
  if (rec.frequency === 'monthly') {
    return t('content.ads.schedule.recurring.monthly', { day: rec.dayOfMonth || 1, time: rec.time });
  }
  if (rec.frequency === 'interval') {
    return t('content.ads.schedule.recurring.interval', {
      days: rec.intervalDays || 1,
      start: rec.startDate,
      time: rec.time,
    });
  }
  if (rec.frequency === 'dates') {
    return t('content.ads.schedule.recurring.dates', { dates: (rec.dates || []).join(', ') });
  }
  const days = (rec.days || []).map((day) => t(WEEKDAY_KEYS[day] || '')).join(', ');
  return t('content.ads.schedule.recurring.weekly', { days, time: rec.time });
}

function dateKeyFromLocal(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function eventsForMonth(schedules: AdSchedule[], year: number, month: number): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const add = (key: string, label: string) => {
    const list = map.get(key) || [];
    list.push(label);
    map.set(key, list);
  };
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  for (const schedule of schedules) {
    if (schedule.status === 'cancelled') continue;
    const name = schedule.name || `#${schedule.id}`;
    if (schedule.scheduleType === 'once') {
      if (!schedule.publishAt) continue;
      const date = new Date(schedule.publishAt);
      if (date.getFullYear() === year && date.getMonth() === month) {
        add(dateKeyFromLocal(date), `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')} ${name}`);
      }
      continue;
    }
    const rec = schedule.recurrence;
    if (rec.frequency === 'dates') {
      for (const item of rec.dates || []) {
        const date = new Date(item);
        if (!Number.isNaN(date.getTime()) && date.getFullYear() === year && date.getMonth() === month) {
          add(dateKeyFromLocal(date), `${item.slice(11, 16)} ${name}`);
        }
      }
      continue;
    }
    const [hour, minute] = String(rec.time || '00:00').split(':').map(Number);
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month, day, hour || 0, minute || 0, 0, 0);
      let match = false;
      if (rec.frequency === 'daily') match = true;
      else if (rec.frequency === 'weekly') {
        const iso = date.getDay() === 0 ? 7 : date.getDay();
        match = (rec.days || []).includes(iso);
      } else if (rec.frequency === 'monthly') match = day === rec.dayOfMonth;
      else if (rec.frequency === 'interval') {
        const start = new Date(`${rec.startDate}T00:00:00`);
        const diff = Math.round((new Date(year, month, day).getTime() - start.getTime()) / 86_400_000);
        match = diff >= 0 && diff % (rec.intervalDays || 1) === 0;
      }
      if (match) add(dateKeyFromLocal(date), `${String(hour || 0).padStart(2, '0')}:${String(minute || 0).padStart(2, '0')} ${name}`);
    }
  }
  return map;
}

export default function AdsStudioPage({ token }: { token: string | null }) {
  const toast = useToast();
  const toastSuccess = useCallback((message: string) => toast(message), [toast]);
  const toastError = useCallback((message: string) => toast(message, 'error'), [toast]);
  const [tab, setTab] = useState<Tab>('create');
  const [templates, setTemplates] = useState<AdTemplate[]>([]);
  const [schedules, setSchedules] = useState<AdSchedule[]>([]);
  const [publications, setPublications] = useState<AdPublication[]>([]);
  const [channels, setChannels] = useState<AdChannel[]>([]);
  const [advertisers, setAdvertisers] = useState<Advertiser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState<TemplateForm>(EMPTY_TEMPLATE);
  const [advertiserForm, setAdvertiserForm] = useState<AdvertiserForm>(EMPTY_ADVERTISER);
  const [scheduleForm, setScheduleForm] = useState<ScheduleForm>(() => defaultScheduleForm());
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const mediaUrlsRef = useRef<string[]>([]);
  const [guide, setGuide] = useState('');
  const [calendarDate, setCalendarDate] = useState(() => new Date());

  const replaceMediaUrls = useCallback((urls: string[]) => {
    for (const url of mediaUrlsRef.current) URL.revokeObjectURL(url);
    mediaUrlsRef.current = urls;
    setMediaUrls(urls);
  }, []);

  const currentTemplate = useMemo(
    () => templates.find((item) => item.id === form.id) || null,
    [form.id, templates]
  );
  const currentAdvertiser = useMemo(
    () => advertisers.find((item) => item.id === form.advertiserId) || null,
    [advertisers, form.advertiserId]
  );
  const validation = useMemo(() => validateForm(form, currentAdvertiser), [currentAdvertiser, form]);
  const legalBlock = useMemo(() => buildLegalBlock(currentAdvertiser, form.erid), [currentAdvertiser, form.erid]);
  const previewText = useMemo(() => {
    const parts = [
      form.text,
      form.linksText,
      form.disclaimers,
      ...mandatoryDisclaimers(form),
      form.licenseInfo,
      form.registrationInfo,
      form.offerConditions,
      legalBlock,
    ]
      .map((item) => String(item || '').trim())
      .filter(Boolean);
    return [...new Set(parts)].join('\n\n');
  }, [form, legalBlock]);

  const loadMedia = useCallback(
    async (template: AdTemplate | null) => {
      if (!template || !template.media?.length) {
        replaceMediaUrls([]);
        return;
      }
      const urls = await Promise.all(
        template.media.map(async (item) => {
          try {
            const blob = await fetchAdTemplateMedia(token, template.id, item.index);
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
      const [templatesResponse, schedulesResponse, channelsResponse, advertisersResponse] = await Promise.all([
        getAdTemplates(token),
        getAdSchedules(token),
        getAdChannels(token),
        getAdvertisers(token),
      ]);
      setTemplates(templatesResponse.templates);
      setSchedules(schedulesResponse.schedules);
      setPublications(schedulesResponse.publications);
      setChannels(channelsResponse.channels);
      setAdvertisers(advertisersResponse.advertisers);
      setForm((current) => {
        if (current.id || current.text) return current;
        const preferred =
          channelsResponse.channels.find((channel) => channel.source === 'content' && channel.enabled)?.chatId ||
          channelsResponse.channels[0]?.chatId ||
          '';
        setScheduleForm((s) => ({ ...s, maxChatIds: s.maxChatIds.length ? s.maxChatIds : preferred ? [preferred] : [] }));
        return {
          ...current,
          advertiserId: current.advertiserId ?? advertisersResponse.advertisers[0]?.id ?? null,
        };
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

  useEffect(() => {
    if (tab !== 'guide' || guide) return;
    getAdGuide(token)
      .then((response) => setGuide(response.markdown))
      .catch((cause) => toastError(localizeError(cause, 'errors.default')));
  }, [guide, tab, token, toastError]);

  function upd<K extends keyof TemplateForm>(key: K, value: TemplateForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function ups<K extends keyof ScheduleForm>(key: K, value: ScheduleForm[K]) {
    setScheduleForm((current) => ({ ...current, [key]: value }));
  }

  function newTemplate() {
    setForm({ ...EMPTY_TEMPLATE, advertiserId: advertisers[0]?.id ?? null });
    replaceMediaUrls([]);
    setScheduleForm({ ...defaultScheduleForm(), name: '' });
  }

  async function useTemplate(template: AdTemplate) {
    setForm(formFromTemplate(template));
    setScheduleForm((current) => ({ ...current, name: template.name }));
    await loadMedia(template);
    setTab('create');
  }

  async function saveTemplate(showToast = true): Promise<AdTemplate | null> {
    const payload = templatePayload(form);
    if (!form.text.trim()) {
      toastError(t('content.ads.check.missing_text'));
      return null;
    }
    const result = form.id
      ? await updateAdTemplate(token, form.id, payload)
      : await createAdTemplate(token, payload);
    const saved = result.template;
    setForm((current) => ({ ...current, id: saved.id }));
    setTemplates((current) => {
      const exists = current.some((item) => item.id === saved.id);
      return exists ? current.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...current];
    });
    if (showToast) toastSuccess(t('content.ads.saved'));
    return saved;
  }

  async function handleSaveTemplate(event: FormEvent) {
    event.preventDefault();
    setBusy('template-save');
    try {
      await saveTemplate(true);
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeTemplate(template: AdTemplate) {
    if (!window.confirm(t('content.ads.deleteConfirm', { name: template.name || `#${template.id}` }))) return;
    setBusy(`template-delete-${template.id}`);
    try {
      await deleteAdTemplate(token, template.id);
      toastSuccess(t('content.ads.deleted'));
      if (form.id === template.id) newTemplate();
      setTemplates((current) => current.filter((item) => item.id !== template.id));
      await loadScheduleData();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function ensureTemplate(): Promise<AdTemplate | null> {
    if (form.id) {
      return saveTemplate(false);
    }
    return saveTemplate(false);
  }

  async function uploadMedia(event: ChangeEvent<HTMLInputElement>, kind: 'image' | 'video') {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    setBusy('media');
    try {
      const saved = await ensureTemplate();
      if (!saved) return;
      let current = saved;
      for (const file of files) {
        if (kind === 'video') {
          if (!VIDEO_EXT.test(file.name)) {
            toastError(t('errors.ads.video_format'));
            continue;
          }
          if (file.size > MAX_VIDEO_BYTES) {
            toastError(t('errors.media.size'));
            continue;
          }
          if ((current.mediaCounts?.videos || 0) >= 2) {
            toastError(t('errors.ads.video_limit'));
            break;
          }
        } else if ((current.mediaCounts?.images || 0) >= 10) {
          toastError(t('errors.ads.photo_limit'));
          break;
        }
        const response = await uploadAdTemplateMedia(token, saved.id, file, kind);
        current = response.template;
        setTemplates((items) => items.map((item) => (item.id === current.id ? current : item)));
      }
      await loadMedia(current);
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeMedia(index: number) {
    if (!form.id) return;
    setBusy(`media-delete-${index}`);
    try {
      const response = await deleteAdTemplateMedia(token, form.id, index);
      const saved = response.template;
      setTemplates((items) => items.map((item) => (item.id === saved.id ? saved : item)));
      await loadMedia(saved);
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function saveAdvertiser(event: FormEvent) {
    event.preventDefault();
    setBusy('advertiser-save');
    try {
      const payload = {
        type: advertiserForm.type,
        name: advertiserForm.name.trim(),
        inn: advertiserForm.inn.trim(),
        ogrn: advertiserForm.ogrn.trim(),
        site: advertiserForm.site.trim(),
        address: advertiserForm.address.trim(),
      };
      const result = advertiserForm.id
        ? await updateAdvertiser(token, advertiserForm.id, payload)
        : await createAdvertiser(token, payload);
      const saved = result.advertiser;
      setAdvertisers((current) =>
        current.some((item) => item.id === saved.id)
          ? current.map((item) => (item.id === saved.id ? saved : item))
          : [saved, ...current]
      );
      setAdvertiserForm(EMPTY_ADVERTISER);
      toastSuccess(t('content.ads.advertiser.saved'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeAdvertiser(advertiser: Advertiser) {
    if (!window.confirm(t('content.ads.advertiser.deleteConfirm', { name: advertiser.name }))) return;
    setBusy(`advertiser-delete-${advertiser.id}`);
    try {
      await deleteAdvertiser(token, advertiser.id);
      setAdvertisers((current) => current.filter((item) => item.id !== advertiser.id));
      toastSuccess(t('content.ads.advertiser.deleted'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function startEditSchedule(schedule: AdSchedule) {
    if (schedule.templateId) {
      const template = templates.find((item) => item.id === schedule.templateId);
      if (template) {
        setForm(formFromTemplate(template));
        await loadMedia(template);
      }
    }
    const pin = toPinFields(schedule.pinDurationMinutes);
    setScheduleForm({
      id: schedule.id,
      name: schedule.name,
      maxChatIds: schedule.maxChatIds,
      timezone: schedule.timezone || 'Asia/Krasnoyarsk',
      scheduleType: schedule.scheduleType,
      publishAtLocal:
        schedule.publishAtLocal || localInputInTimeZone(new Date(Date.now() + 3_600_000), schedule.timezone),
      frequency: schedule.recurrence.frequency || 'weekly',
      time: schedule.recurrence.time || '10:00',
      days: schedule.recurrence.days?.length ? schedule.recurrence.days : [1],
      dayOfMonth: schedule.recurrence.dayOfMonth || 1,
      intervalDays: schedule.recurrence.intervalDays || 3,
      startDate:
        schedule.recurrence.startDate || localInputInTimeZone(new Date(), schedule.timezone).slice(0, 10),
      datesText: (schedule.recurrence.dates || []).join(', '),
      pinMode: schedule.pinUntil ? 'until' : 'duration',
      pinCount: pin.count,
      pinUnit: pin.unit,
      pinUntilLocal: schedule.pinUntilLocal || '',
      enabled: schedule.enabled,
    });
    setTab('create');
  }

  async function submitSchedule(publishNow: boolean) {
    if (validation.errors.length) {
      toastError(t('content.ads.create.errors'));
      return;
    }
    if (!scheduleForm.maxChatIds.length) {
      toastError(t('content.ads.schedule.fillRequired'));
      return;
    }
    setBusy(publishNow ? 'publish-now' : 'schedule-save');
    try {
      const saved = await ensureTemplate();
      if (!saved) return;
      const pinDurationMinutes =
        scheduleForm.pinMode === 'duration'
          ? Math.max(0, Math.round(Number(scheduleForm.pinCount || 0) * (scheduleForm.pinUnit === 'days' ? 1440 : 60)))
          : 0;
      const dates = scheduleForm.datesText
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const payload: Record<string, unknown> = {
        templateId: saved.id,
        name: scheduleForm.name.trim() || saved.name,
        maxChatIds: scheduleForm.maxChatIds,
        timezone: scheduleForm.timezone.trim() || 'Asia/Krasnoyarsk',
        scheduleType: scheduleForm.scheduleType,
        pinDurationMinutes,
        ...(scheduleForm.pinMode === 'until' ? { pinUntilLocal: scheduleForm.pinUntilLocal } : {}),
        enabled: true,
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
                ...(scheduleForm.frequency === 'interval'
                  ? { intervalDays: Number(scheduleForm.intervalDays), startDate: scheduleForm.startDate }
                  : {}),
                ...(scheduleForm.frequency === 'dates' ? { dates } : {}),
              },
            }),
      };
      let scheduleId: number;
      if (scheduleForm.id) {
        await updateAdSchedule(token, scheduleForm.id, payload);
        scheduleId = scheduleForm.id;
      } else {
        const created = await createAdSchedule(token, payload as never);
        scheduleId = created.schedule.id;
      }
      if (publishNow) {
        await runAdSchedule(token, scheduleId);
        toastSuccess(t('content.ads.runNowDone'));
      } else {
        toastSuccess(t('content.ads.scheduleSaved'));
      }
      setScheduleForm({ ...defaultScheduleForm(), maxChatIds: scheduleForm.maxChatIds });
      await loadScheduleData();
      if (publishNow) setTab('history');
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function removeSchedule(id: number) {
    if (!window.confirm(t('content.ads.scheduleDeleteConfirm', { name: `#${id}` }))) return;
    setBusy(`schedule-delete-${id}`);
    try {
      await deleteAdSchedule(token, id);
      await loadScheduleData();
      toastSuccess(t('content.ads.scheduleDeleted'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function runScheduleNow(id: number) {
    setBusy(`run-${id}`);
    try {
      const result = await runAdSchedule(token, id);
      toastSuccess(result.ok ? t('content.ads.runNowDone') : t('content.ads.runNowPartial'));
      await loadScheduleData();
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  async function downloadGuide(format: 'md' | 'pdf') {
    setBusy(`guide-${format}`);
    try {
      const blob = await downloadAdGuide(token, format);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ad-studio-guide.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toastSuccess(t('content.ads.guide.downloaded'));
    } catch (cause) {
      toastError(localizeError(cause, 'errors.default'));
    } finally {
      setBusy(null);
    }
  }

  const channelTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const channel of channels) map.set(channel.chatId, channel.title);
    return map;
  }, [channels]);
  const calendarEvents = useMemo(
    () => eventsForMonth(schedules, calendarDate.getFullYear(), calendarDate.getMonth()),
    [calendarDate, schedules]
  );
  const calendarCells = useMemo(() => {
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    const first = new Date(year, month, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: { key: string; day: number | null; dateKey: string }[] = [];
    for (let i = 0; i < startOffset; i += 1) cells.push({ key: `empty-${i}`, day: null, dateKey: '' });
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(year, month, day);
      cells.push({ key: dateKeyFromLocal(date), day, dateKey: dateKeyFromLocal(date) });
    }
    return cells;
  }, [calendarDate]);
  const todayKey = dateKeyFromLocal(new Date());
  const monthLabel = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' }).format(calendarDate);

  if (loading) return <p className="muted">{t('common.loading')}</p>;

  const errorsBlock = validation.errors.length ? (
    <div className="ads-checklist errors">
      <strong>{t('content.ads.create.errors')}</strong>
      <ul>
        {validation.errors.map((code) => (
          <li key={code}>{t(`content.ads.check.${code}`)}</li>
        ))}
      </ul>
    </div>
  ) : (
    <div className="ads-checklist ok">{t('content.ads.create.ok')}</div>
  );

  const warningsBlock = validation.warnings.length ? (
    <div className="ads-checklist warnings">
      <strong>{t('content.ads.create.warnings')}</strong>
      <ul>
        {validation.warnings.map((code) => (
          <li key={code}>{t(`content.ads.check.${code}`)}</li>
        ))}
      </ul>
    </div>
  ) : null;

  const formFields = (
    <form className="content-grid" onSubmit={(event) => void handleSaveTemplate(event)}>
      <label>
        {t('content.ads.field.name')}
        <input value={form.name} onChange={(event) => upd('name', event.target.value)} />
      </label>
      <label>
        {t('content.ads.field.category')}
        <select
          value={form.category}
          onChange={(event) => upd('category', event.target.value as AdCategory)}
        >
          {CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {t(`content.ads.category.${category}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('content.ads.field.subcategory')}
        <input value={form.subcategory} onChange={(event) => upd('subcategory', event.target.value)} />
      </label>
      <label>
        {t('content.ads.field.advertiser')}
        <select
          required
          value={form.advertiserId ?? ''}
          onChange={(event) => upd('advertiserId', event.target.value ? Number(event.target.value) : null)}
        >
          <option value="" disabled>
            —
          </option>
          {advertisers.map((advertiser) => (
            <option key={advertiser.id} value={advertiser.id}>
              {advertiser.name} ({advertiser.inn || 'ИНН не указан'})
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('content.ads.field.erid')}
        <input required value={form.erid} onChange={(event) => upd('erid', event.target.value)} />
      </label>
      <label>
        {t('content.ads.field.links')}
        <textarea rows={3} value={form.linksText} onChange={(event) => upd('linksText', event.target.value)} />
      </label>
      <label>
        {t('content.ads.field.disclaimers')}
        <textarea rows={2} value={form.disclaimers} onChange={(event) => upd('disclaimers', event.target.value)} />
      </label>
      <label>
        {t('content.ads.field.license')}
        <textarea rows={2} value={form.licenseInfo} onChange={(event) => upd('licenseInfo', event.target.value)} />
      </label>
      <label>
        {t('content.ads.field.registration')}
        <textarea
          rows={2}
          value={form.registrationInfo}
          onChange={(event) => upd('registrationInfo', event.target.value)}
        />
      </label>
      <label>
        {t('content.ads.field.offerConditions')}
        <textarea
          rows={3}
          value={form.offerConditions}
          onChange={(event) => upd('offerConditions', event.target.value)}
        />
      </label>
      <label className="check compact">
        <input
          type="checkbox"
          checked={form.partnerMaterial}
          onChange={(event) => upd('partnerMaterial', event.target.checked)}
        />
        {t('content.ads.field.partner')}
      </label>
      <label>
        {t('content.ads.field.text')}
        <textarea
          rows={9}
          required
          value={form.text}
          onChange={(event) => upd('text', event.target.value)}
        />
      </label>
      <div className="content-actions">
        <button type="submit" disabled={busy === 'template-save'}>
          {t('common.save')}
        </button>
        <button type="button" className="secondary-button" onClick={newTemplate}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );

  const mediaBlock = (
    <div className="content-media">
      <strong>{t('content.ads.field.media')}</strong>
      <small>{t('content.ads.media.total', { total: currentTemplate?.mediaCounts?.total || 0, images: currentTemplate?.mediaCounts?.images || 0, videos: currentTemplate?.mediaCounts?.videos || 0 })}</small>
      <div className="content-actions">
        <label className="secondary-button ads-upload-button">
          {busy === 'media' ? t('content.ads.media.saving') : t('content.ads.media.uploadPhoto')}
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            disabled={busy === 'media'}
            onChange={(event) => void uploadMedia(event, 'image')}
          />
        </label>
        <label className="secondary-button ads-upload-button">
          {busy === 'media' ? t('content.ads.media.saving') : t('content.ads.media.uploadVideo')}
          <input
            type="file"
            accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm"
            multiple
            hidden
            disabled={busy === 'media'}
            onChange={(event) => void uploadMedia(event, 'video')}
          />
        </label>
      </div>
      <small>{t('content.ads.media.videoLimit')}</small>
      {mediaUrls.length === 0 ? (
        <p className="muted">{t('content.ads.mediaEmpty')}</p>
      ) : (
        <div className="ads-media-grid">
          {currentTemplate?.media.map((media, index) =>
            mediaUrls[index] ? (
              <div key={`${media.index}-${index}`} className="ads-media-item">
                {media.kind === 'video' ? (
                  <video src={mediaUrls[index]} controls muted playsInline />
                ) : (
                  <img src={mediaUrls[index]} alt={media.originalName || form.name} />
                )}
                {media.kind === 'video' ? <span className="badge">{t('content.ads.media.videoBadge')}</span> : null}
                <button
                  type="button"
                  className="danger-button"
                  disabled={busy === `media-delete-${index}`}
                  onClick={() => void removeMedia(index)}
                >
                  {t('content.ads.mediaRemove')}
                </button>
              </div>
            ) : null
          )}
        </div>
      )}
    </div>
  );

  const previewBlock = (
    <div className="ads-preview-card">
      <strong>{t('content.ads.create.preview')}</strong>
      {mediaUrls.length ? (
        <div className="ads-preview-media">
          {mediaUrls.slice(0, 3).map((url, index) =>
            url ? currentTemplate?.media[index]?.kind === 'video' ? (
              <video key={index} src={url} controls muted playsInline />
            ) : (
              <img key={index} src={url} alt="" />
            ) : null
          )}
        </div>
      ) : null}
      <pre className="ads-preview">{previewText}</pre>
      <small>{t('content.ads.field.legalPreview')}: {legalBlock || '—'}</small>
    </div>
  );

  const scheduleControls = (
    <div className="content-grid">
      <label>
        {t('content.ads.schedule.field.name')}
        <input value={scheduleForm.name} onChange={(event) => ups('name', event.target.value)} />
      </label>
      <label>
        {t('content.ads.schedule.field.timezone')}
        <input required value={scheduleForm.timezone} onChange={(event) => ups('timezone', event.target.value)} />
      </label>
      <label>
        {t('content.ads.schedule.field.type')}
        <select
          value={scheduleForm.scheduleType}
          onChange={(event) => ups('scheduleType', event.target.value as 'once' | 'recurring')}
        >
          <option value="once">{t('content.ads.schedule.type.once')}</option>
          <option value="recurring">{t('content.ads.schedule.type.recurring')}</option>
        </select>
      </label>
      {scheduleForm.scheduleType === 'once' ? (
        <label>
          {t('content.ads.schedule.field.datetime')}
          <input
            type="datetime-local"
            required
            value={scheduleForm.publishAtLocal}
            onChange={(event) => ups('publishAtLocal', event.target.value)}
          />
        </label>
      ) : (
        <>
          <label>
            {t('content.ads.schedule.field.frequency')}
            <select
              value={scheduleForm.frequency}
              onChange={(event) => ups('frequency', event.target.value as ScheduleForm['frequency'])}
            >
              <option value="daily">{t('content.ads.schedule.freq.daily')}</option>
              <option value="weekly">{t('content.ads.schedule.freq.weekly')}</option>
              <option value="monthly">{t('content.ads.schedule.freq.monthly')}</option>
              <option value="interval">{t('content.ads.schedule.freq.interval')}</option>
              <option value="dates">{t('content.ads.schedule.freq.dates')}</option>
            </select>
          </label>
          {scheduleForm.frequency !== 'dates' ? (
            <label>
              {t('content.ads.schedule.field.time')}
              <input type="time" required value={scheduleForm.time} onChange={(event) => ups('time', event.target.value)} />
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
                      onChange={(event) =>
                        ups(
                          'days',
                          event.target.checked
                            ? [...scheduleForm.days, day].sort((a, b) => a - b)
                            : scheduleForm.days.filter((item) => item !== day)
                        )
                      }
                    />
                    {t(WEEKDAY_KEYS[day])}
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          {scheduleForm.frequency === 'monthly' ? (
            <label>
              {t('content.ads.schedule.field.dayOfMonth')}
              <input
                type="number"
                min={1}
                max={31}
                value={scheduleForm.dayOfMonth}
                onChange={(event) => ups('dayOfMonth', Number(event.target.value))}
              />
            </label>
          ) : null}
          {scheduleForm.frequency === 'interval' ? (
            <>
              <label>
                {t('content.ads.schedule.field.intervalDays')}
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={scheduleForm.intervalDays}
                  onChange={(event) => ups('intervalDays', Number(event.target.value))}
                />
              </label>
              <label>
                {t('content.ads.schedule.field.startDate')}
                <input value={scheduleForm.startDate} onChange={(event) => ups('startDate', event.target.value)} />
              </label>
            </>
          ) : null}
          {scheduleForm.frequency === 'dates' ? (
            <label>
              {t('content.ads.schedule.field.dates')}
              <textarea
                rows={2}
                value={scheduleForm.datesText}
                onChange={(event) => ups('datesText', event.target.value)}
              />
            </label>
          ) : null}
        </>
      )}
      <label>
        {t('content.ads.schedule.field.pin')}
        <select
          value={scheduleForm.pinMode}
          onChange={(event) => ups('pinMode', event.target.value as 'duration' | 'until')}
        >
          <option value="duration">{t('content.ads.schedule.pin.mode.duration')}</option>
          <option value="until">{t('content.ads.schedule.pin.mode.until')}</option>
        </select>
      </label>
      {scheduleForm.pinMode === 'duration' ? (
        <label>
          {t('content.ads.schedule.field.pin')}
          <div className="content-plan-row">
            <input
              type="number"
              min={0}
              step="0.5"
              value={scheduleForm.pinCount}
              onChange={(event) => ups('pinCount', Number(event.target.value))}
            />
            <select
              value={scheduleForm.pinUnit}
              onChange={(event) => ups('pinUnit', event.target.value as 'hours' | 'days')}
            >
              <option value="hours">{t('content.ads.schedule.pin.hours')}</option>
              <option value="days">{t('content.ads.schedule.pin.days')}</option>
            </select>
          </div>
        </label>
      ) : (
        <label>
          {t('content.ads.schedule.field.pinUntil')}
          <input
            type="datetime-local"
            value={scheduleForm.pinUntilLocal}
            onChange={(event) => ups('pinUntilLocal', event.target.value)}
          />
        </label>
      )}
      <label className="check compact">
        <input type="checkbox" checked={scheduleForm.enabled} onChange={(event) => ups('enabled', event.target.checked)} />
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
                  onChange={(event) =>
                    ups(
                      'maxChatIds',
                      event.target.checked
                        ? [...scheduleForm.maxChatIds, channel.chatId].filter((id, index, list) => list.indexOf(id) === index)
                        : scheduleForm.maxChatIds.filter((id) => id !== channel.chatId)
                    )
                  }
                />
                {channel.title} ({channel.chatId})
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="content-card ads-studio">
      <div className="content-card-head">
        <h2>{t('content.ads.studio.title')}</h2>
        <button type="button" className="secondary-button" onClick={() => void loadAll()}>
          {t('common.refresh')}
        </button>
      </div>
      <nav className="admin-tabs">
        {(['create', 'templates', 'calendar', 'history', 'advertisers', 'guide'] as Tab[]).map((item) => (
          <button key={item} type="button" className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>
            {t(`content.ads.studio.tab.${item}`)}
          </button>
        ))}
      </nav>

      {tab === 'create' ? (
        <div className="ads-create-grid">
          <div className="ads-create-main">
            <div className="content-card-head">
              <strong>{form.id ? t('content.ads.editTitle') : t('content.ads.createTitle')}</strong>
              <select
                value={form.id ?? ''}
                onChange={(event) => {
                  const template = templates.find((item) => item.id === Number(event.target.value));
                  if (template) void useTemplate(template);
                }}
              >
                <option value="">{t('content.ads.create.fromTemplate')}</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name || `#${template.id}`}
                  </option>
                ))}
              </select>
              <button type="button" className="secondary-button" onClick={newTemplate}>
                {t('content.ads.newTemplate')}
              </button>
            </div>
            {formFields}
            {mediaBlock}
            <h3>{t('content.ads.scheduleCreateTitle')}</h3>
            {scheduleControls}
            <div className="content-actions">
              <button
                type="button"
                disabled={busy === 'schedule-save' || validation.errors.length > 0}
                onClick={() => void submitSchedule(false)}
              >
                {t('content.ads.create.schedule')}
              </button>
              <button
                type="button"
                disabled={busy === 'publish-now' || validation.errors.length > 0}
                onClick={() => void submitSchedule(true)}
              >
                {t('content.ads.create.publishNow')}
              </button>
            </div>
          </div>
          <div className="ads-create-side">
            {previewBlock}
            <div className="ads-checklist-wrap">
              <strong>{t('content.ads.create.checklist')}</strong>
              {errorsBlock}
              {warningsBlock}
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'templates' ? (
        <>
          <div className="content-card-head">
            <strong>{t('content.ads.templatesTitle')}</strong>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                newTemplate();
                setTab('create');
              }}
            >
              {t('content.ads.newTemplate')}
            </button>
          </div>
          {templates.length === 0 ? (
            <p className="muted">{t('content.ads.templatesEmpty')}</p>
          ) : (
            <table className="content-table">
              <thead>
                <tr>
                  <th>{t('content.ads.field.name')}</th>
                  <th>{t('content.ads.field.category')}</th>
                  <th>{t('content.ads.field.media')}</th>
                  <th>{t('content.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((template) => (
                  <tr key={template.id}>
                    <td>{template.name || `#${template.id}`}</td>
                    <td>{t(`content.ads.category.${template.category}`)}</td>
                    <td>
                      {template.mediaCounts?.total || 0} ({template.mediaCounts?.images || 0} фото /{' '}
                      {template.mediaCounts?.videos || 0} видео)
                    </td>
                    <td>
                      <div className="content-actions">
                        <button type="button" className="secondary-button" onClick={() => void useTemplate(template)}>
                          {t('content.ads.schedule')}
                        </button>
                        <button type="button" className="secondary-button" onClick={() => void useTemplate(template)}>
                          {t('content.ads.edit')}
                        </button>
                        <button
                          type="button"
                          className="danger-button"
                          disabled={busy === `template-delete-${template.id}`}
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
        </>
      ) : null}

      {tab === 'calendar' ? (
        <>
          <div className="content-card-head">
            <strong>{t('content.ads.calendar.title')}</strong>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setCalendarDate(new Date(calendarDate.getFullYear(), calendarDate.getMonth() - 1, 1))}
            >
              {t('content.ads.calendar.prev')}
            </button>
            <span>{monthLabel}</span>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setCalendarDate(new Date(calendarDate.getFullYear(), calendarDate.getMonth() + 1, 1))}
            >
              {t('content.ads.calendar.next')}
            </button>
            <button type="button" className="secondary-button" onClick={() => setCalendarDate(new Date())}>
              {t('content.ads.calendar.today')}
            </button>
          </div>
          <div className="ads-calendar-grid">
            {[1, 2, 3, 4, 5, 6, 7].map((day) => (
              <div key={day} className="ads-calendar-head">
                {t(WEEKDAY_KEYS[day])}
              </div>
            ))}
            {calendarCells.map((cell) => (
              <div
                key={cell.key}
                className={`ads-calendar-cell${cell.dateKey === todayKey ? ' today' : ''}${cell.day ? '' : ' empty'}`}
              >
                {cell.day ? <strong>{cell.day}</strong> : null}
                {cell.dateKey
                  ? (calendarEvents.get(cell.dateKey) || []).map((event, index) => (
                      <span key={index} className="ads-calendar-event">
                        {event}
                      </span>
                    ))
                  : null}
              </div>
            ))}
          </div>
          {calendarEvents.size === 0 ? <p className="muted">{t('content.ads.calendar.empty')}</p> : null}
        </>
      ) : null}

      {tab === 'history' ? (
        <>
          <div className="content-card-head">
            <strong>{t('content.ads.history.schedulesTitle')}</strong>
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
                    <td>{schedule.name || `#${schedule.id}`}</td>
                    <td>
                      {scheduleSummary(schedule)}
                      <br />
                      <small>{schedule.timezone}</small>
                    </td>
                    <td>{schedule.maxChatIds.map((id) => channelTitles.get(id) || id).join(', ')}</td>
                    <td>{schedule.pinUntilLocal ? formatDate(schedule.pinUntil, schedule.timezone) : pinLabel(schedule.pinDurationMinutes)}</td>
                    <td>
                      <span className="status-badge">{t(`content.ads.schedule.status.${schedule.status}`)}</span>
                    </td>
                    <td>
                      <div className="content-actions">
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => void startEditSchedule(schedule)}
                        >
                          {t('content.ads.edit')}
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busy === `run-${schedule.id}`}
                          onClick={() => void runScheduleNow(schedule.id)}
                        >
                          {t('content.ads.runNow')}
                        </button>
                        <button
                          type="button"
                          className="danger-button"
                          disabled={busy === `schedule-delete-${schedule.id}`}
                          onClick={() => void removeSchedule(schedule.id)}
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
          <div className="content-card-head">
            <strong>{t('content.ads.history.publicationsTitle')}</strong>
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
                    <td>#{publication.scheduleId}</td>
                    <td>{channelTitles.get(publication.maxChatId) || publication.maxChatId}</td>
                    <td>{formatDate(publication.scheduledFor)}</td>
                    <td>
                      <span className="status-badge">{t(`content.ads.pub.status.${publication.status}`)}</span>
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
        </>
      ) : null}

      {tab === 'advertisers' ? (
        <>
          <form className="content-grid" onSubmit={(event) => void saveAdvertiser(event)}>
            <label>
              {t('content.ads.advertiser.field.type')}
              <select
                value={advertiserForm.type}
                onChange={(event) =>
                  setAdvertiserForm({ ...advertiserForm, type: event.target.value as AdvertiserForm['type'] })
                }
              >
                {ADVERTISER_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(`content.ads.advertiser.type.${type}`)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('content.ads.advertiser.field.name')}
              <input
                required
                value={advertiserForm.name}
                onChange={(event) => setAdvertiserForm({ ...advertiserForm, name: event.target.value })}
              />
            </label>
            <label>
              {t('content.ads.advertiser.field.inn')}
              <input
                value={advertiserForm.inn}
                onChange={(event) => setAdvertiserForm({ ...advertiserForm, inn: event.target.value })}
              />
            </label>
            <label>
              {t('content.ads.advertiser.field.ogrn')}
              <input
                value={advertiserForm.ogrn}
                onChange={(event) => setAdvertiserForm({ ...advertiserForm, ogrn: event.target.value })}
              />
            </label>
            <label>
              {t('content.ads.advertiser.field.site')}
              <input
                value={advertiserForm.site}
                onChange={(event) => setAdvertiserForm({ ...advertiserForm, site: event.target.value })}
              />
            </label>
            <label>
              {t('content.ads.advertiser.field.address')}
              <input
                value={advertiserForm.address}
                onChange={(event) => setAdvertiserForm({ ...advertiserForm, address: event.target.value })}
              />
            </label>
            <div className="content-actions">
              <button type="submit" disabled={busy === 'advertiser-save'}>
                {t('common.save')}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setAdvertiserForm(EMPTY_ADVERTISER)}
              >
                {t('common.cancel')}
              </button>
            </div>
          </form>
          <table className="content-table">
            <thead>
              <tr>
                <th>{t('content.ads.advertiser.field.name')}</th>
                <th>{t('content.ads.advertiser.field.inn')}</th>
                <th>{t('content.ads.advertiser.field.ogrn')}</th>
                <th>{t('content.ads.advertiser.field.site')}</th>
                <th>{t('content.table.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {advertisers.map((advertiser) => (
                <tr key={advertiser.id}>
                  <td>
                    {advertiser.name} ({t(`content.ads.advertiser.type.${advertiser.type}`)})
                  </td>
                  <td>{advertiser.inn}</td>
                  <td>{advertiser.ogrn}</td>
                  <td>{advertiser.site}</td>
                  <td>
                    <div className="content-actions">
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setAdvertiserForm({ ...advertiser })}
                      >
                        {t('content.ads.advertiser.edit')}
                      </button>
                      <button
                        type="button"
                        className="danger-button"
                        disabled={busy === `advertiser-delete-${advertiser.id}`}
                        onClick={() => void removeAdvertiser(advertiser)}
                      >
                        {t('content.ads.delete')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}

      {tab === 'guide' ? (
        <>
          <div className="content-card-head">
            <strong>{t('content.ads.studio.tab.guide')}</strong>
            <button type="button" disabled={busy === 'guide-md'} onClick={() => void downloadGuide('md')}>
              {t('content.ads.guide.download')}
            </button>
            <button type="button" disabled={busy === 'guide-pdf'} onClick={() => void downloadGuide('pdf')}>
              {t('content.ads.guide.downloadPdf')}
            </button>
          </div>
          {guide ? (
            <pre className="ads-guide">{guide}</pre>
          ) : (
            <p className="muted">{t('content.ads.guide.loading')}</p>
          )}
        </>
      ) : null}
    </div>
  );
}
