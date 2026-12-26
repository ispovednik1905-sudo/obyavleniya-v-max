import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ApiError,
  DEMO_MODE,
  createListing,
  getCategories,
  getListingStatus,
  getPublicConfig,
  newClientRequestId,
  uploadFile,
} from '../api';
import { localizeError, t } from '../i18n/ru';
import type { Category, PublicationWindow } from '../types';
import { useToast } from '../components/Toast';

type Phase = 'idle' | 'uploading' | 'publishing';
type Photo = { file: File; url: string };

const MAX_PHOTOS = 10;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function delay(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function timezoneLabel(timeZone?: string): string {
  if (!timeZone) return '';
  if (timeZone === 'Asia/Krasnoyarsk') return t('publication.timezone.krasnoyarsk');
  return timeZone;
}

function formatScheduled(iso: string, timeZone?: string): string {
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

export default function CreatePage({ onOpenPrivacy }: { onOpenPrivacy: () => void }) {
  const toast = useToast();
  const [categories, setCategories] = useState<Category[]>([]);
  const [privacyVersion, setPrivacyVersion] = useState('');
  const [publicationWindow, setPublicationWindow] = useState<PublicationWindow | null>(null);
  const [categoryCode, setCategoryCode] = useState('');
  const [subcategoryCode, setSubcategoryCode] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [isFree, setIsFree] = useState(false);
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const photosRef = useRef<Photo[]>([]);
  const clientRequestId = useRef(newClientRequestId());

  photosRef.current = photos;

  useEffect(() => {
    getCategories()
      .then(setCategories)
      .catch((cause) => setError(localizeError(cause)));
    getPublicConfig()
      .then((config) => {
        setPrivacyVersion(config.privacyVersion);
        setPublicationWindow(config.publicationWindow || null);
      })
      .catch(() => setPrivacyVersion(''));
  }, []);

  useEffect(
    () => () => {
      photosRef.current.forEach((photo) => URL.revokeObjectURL(photo.url));
    },
    []
  );

  const selectedCategory = categories.find((category) => category.code === categoryCode);
  const username = window.WebApp?.initDataUnsafe?.user?.username || '';
  const busy = phase !== 'idle';

  function addPhotos(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files || []);
    event.target.value = '';
    if (!selected.length) return;
    if (selected.some((file) => file.size > MAX_FILE_BYTES)) {
      toast(t('create.fileTooLarge'), 'error');
      return;
    }
    const available = MAX_PHOTOS - photos.length;
    if (selected.length > available) toast(t('create.photoLimit'), 'error');
    const accepted = selected.slice(0, available).map((file) => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setPhotos((current) => [...current, ...accepted]);
  }

  function removePhoto(photo: Photo) {
    URL.revokeObjectURL(photo.url);
    setPhotos((current) => current.filter((item) => item !== photo));
  }

  function resetForm() {
    photos.forEach((photo) => URL.revokeObjectURL(photo.url));
    setPhotos([]);
    setTitle('');
    setDescription('');
    setPrice('');
    setPhone('');
    setConsent(false);
    setIsFree(false);
    setSubcategoryCode('');
    clientRequestId.current = newClientRequestId();
  }

  async function waitForPublication(id: number) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const status = await getListingStatus(id);
      if (
        status.status === 'published' ||
        status.status === 'failed' ||
        status.status === 'blocked' ||
        status.scheduled_publish_at ||
        (status.status === 'pending' && status.moderation_status === 'pending')
      ) {
        return status;
      }
      await delay(1500);
    }
    return null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!consent) {
      setError(t('create.consentRequired'));
      return;
    }
    const priceValue = isFree ? null : Number(price);
    if (!isFree && (priceValue === null || !Number.isFinite(priceValue) || priceValue < 0)) {
      setError(t('create.priceInvalid'));
      return;
    }
    if (!categoryCode) {
      setError(t('errors.validation.category'));
      return;
    }

    try {
      setPhase('uploading');
      const imageAssetIds: string[] = [];
      for (const photo of photos) {
        if (photo.file.size > MAX_FILE_BYTES) throw new ApiError('media.size', 'Image is too large');
        const uploaded = await uploadFile(photo.file);
        imageAssetIds.push(uploaded.assetId);
      }

      setPhase('publishing');
      const result = await createListing({
        title: title.trim(),
        description: description.trim(),
        price: priceValue,
        categoryCode,
        subcategoryCode: subcategoryCode || null,
        phone: phone.trim(),
        phoneConsent: true,
        privacyVersion,
        clientRequestId: clientRequestId.current,
        imageAssetIds,
      });

      if (DEMO_MODE) {
        toast(t('create.demoSuccess'));
        resetForm();
        return;
      }

      const status = await waitForPublication(result.id);
      if (status?.status === 'published') {
        toast(t('create.published'));
        resetForm();
        return;
      }
      if (status?.scheduled_publish_at) {
        toast(
          t('create.scheduled', {
            time: formatScheduled(status.scheduled_publish_at, publicationWindow?.timezone),
            timezone: timezoneLabel(publicationWindow?.timezone),
          })
        );
        resetForm();
        return;
      }
      if (status && status.status === 'pending' && status.moderation_status === 'pending') {
        toast(
          t('create.moderationPending', {
            start: publicationWindow?.start || '08:00',
            end: publicationWindow?.end || '20:00',
            timezone: timezoneLabel(publicationWindow?.timezone),
          })
        );
        resetForm();
        return;
      }
      if (!status) {
        setError(t('create.publishingDelayed'));
        return;
      }
      if (status.moderation_status === 'rejected') {
        setError(t('errors.listing.rejected'));
      } else if (status.status === 'failed') {
        setError(t('create.failedRetry'));
      } else {
        setError(t('create.failed'));
      }
    } catch (cause) {
      setError(localizeError(cause, 'create.error'));
    } finally {
      setPhase('idle');
    }
  }

  return (
    <section>
      <h1>{t('create.title')}</h1>
      {publicationWindow?.enabled ? (
        <p className="sync-notice">
          {t('publication.windowNotice', {
            start: publicationWindow.start,
            end: publicationWindow.end,
            timezone: timezoneLabel(publicationWindow.timezone),
          })}
        </p>
      ) : null}
      <form className="create-form" onSubmit={submit}>
        <select
          required
          value={categoryCode}
          aria-label={t('create.categoryPlaceholder')}
          onChange={(event) => {
            setCategoryCode(event.target.value);
            setSubcategoryCode('');
          }}
        >
          <option value="">{t('create.categoryPlaceholder')}</option>
          {categories.map((category) => (
            <option key={category.code} value={category.code}>
              {category.label}
            </option>
          ))}
        </select>

        {selectedCategory && selectedCategory.children.length ? (
          <select
            value={subcategoryCode}
            aria-label={t('create.subcategoryPlaceholder')}
            onChange={(event) => setSubcategoryCode(event.target.value)}
          >
            <option value="">{t('create.subcategoryPlaceholder')}</option>
            {selectedCategory.children.map((child) => (
              <option key={child.code} value={child.code}>
                {child.label}
              </option>
            ))}
          </select>
        ) : null}

        <input
          required
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t('create.titlePlaceholder')}
        />
        <textarea
          required
          maxLength={3000}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder={t('create.descriptionPlaceholder')}
        />
        <span className="counter">{t('create.descriptionCounter', { count: description.length })}</span>

        <label className="check">
          <input
            type="checkbox"
            checked={isFree}
            onChange={(event) => {
              setIsFree(event.target.checked);
              setPrice('');
            }}
          />
          {t('create.free')}
        </label>
        {!isFree ? (
          <input
            required
            type="number"
            min="0"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            placeholder={t('create.pricePlaceholder')}
          />
        ) : null}

        <input
          required
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          placeholder={t('create.phonePlaceholder')}
        />
        <input value={username ? `@${username}` : t('create.usernamePlaceholder')} disabled />

        <div className="photo-picker">
          <label className="photo-button">
            {t('create.photos')}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              onChange={addPhotos}
            />
          </label>
          <span className="counter">{t('create.photosCounter', { count: photos.length })}</span>
        </div>
        {photos.some((photo) => photo.file.type === 'image/gif') ? (
          <p className="muted">{t('create.gifWarning')}</p>
        ) : null}
        {photos.length ? (
          <div className="photo-previews">
            {photos.map((photo) => (
              <div className="photo-preview" key={photo.url}>
                <img src={photo.url} alt="" />
                <button
                  type="button"
                  className="remove-photo"
                  aria-label={t('create.removePhoto')}
                  onClick={() => removePhoto(photo)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="consent">
          <label className="check">
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
            <span>{t('create.consent')}</span>
          </label>
          <button type="button" className="link-button" onClick={onOpenPrivacy}>
            {t('create.consentLink')}
          </button>
        </div>

        {error ? <p className="error">{error}</p> : null}
        {phase === 'uploading' ? <p className="muted">{t('create.uploading')}</p> : null}
        {phase === 'publishing' ? <p className="muted">{t('create.publishing')}</p> : null}

        <button type="submit" disabled={busy}>
          {phase === 'idle' ? t('create.submit') : phase === 'uploading' ? t('create.uploading') : t('create.publishing')}
        </button>
      </form>
    </section>
  );
}