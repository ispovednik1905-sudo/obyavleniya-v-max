import { useEffect, useState } from 'react';
import { getListing } from '../api';
import { localizeError, t } from '../i18n/ru';
import type { ListingDetail } from '../types';

function formatAmount(amount: number): string {
  return new Intl.NumberFormat('ru-RU').format(amount);
}

export default function ListingDetailPage({
  id,
  onBack,
  onOpenSeller,
}: {
  id: number;
  onBack: () => void;
  onOpenSeller: (sellerId: string) => void;
}) {
  const [listing, setListing] = useState<ListingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getListing(id)
      .then((data) => {
        if (!cancelled) setListing(data);
      })
      .catch((cause) => {
        if (!cancelled) setError(localizeError(cause, 'listing.notFound'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  return (
    <section>
      <button type="button" className="link-button" onClick={onBack}>
        ← {t('app.back')}
      </button>
      {loading ? <p className="muted">{t('app.loading')}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {listing ? (
        <article className="detail">
          <div className="detail-heading">
            <h1>{listing.title}</h1>
            <div className="badges">
              {listing.is_sold ? <span className="badge badge-sold">{t('listing.sold')}</span> : null}
              <span className="badge badge-age">{listing.age_rating}</span>
            </div>
          </div>

          {listing.images.length ? (
            <div className="detail-gallery">
              {listing.images.map((image) => (
                <img key={image.id} src={image.url} alt={listing.title} loading="lazy" />
              ))}
            </div>
          ) : (
            <div className="detail-photo-empty">{t('listing.demoImage')}</div>
          )}

          <p className="detail-price">
            {listing.price === null
              ? t('listing.free')
              : t('listing.price', { amount: formatAmount(listing.price) })}
          </p>
          <p>{listing.description}</p>
          <dl className="detail-meta">
            <dt>{t('listing.category')}</dt>
            <dd>
              {listing.category.label}
              {listing.subcategory ? ` · ${listing.subcategory.label}` : ''}
            </dd>
            <dt>{t('listing.phone')}</dt>
            <dd>
              <a href={`tel:${listing.phone.replace(/[^\d+]/g, '')}`}>{listing.phone}</a>
            </dd>
            <dt>{t('listing.age', { rating: listing.age_rating })}</dt>
            <dd>{listing.age_rating}</dd>
          </dl>

          <button type="button" className="seller-card" onClick={() => onOpenSeller(listing.seller.id)}>
            {listing.seller.photo_url ? <img src={listing.seller.photo_url} alt="" /> : <div className="avatar" />}
            <span>
              <strong>{listing.seller.first_name}</strong>
              {listing.seller.username ? <small>@{listing.seller.username}</small> : null}
            </span>
          </button>
        </article>
      ) : null}
    </section>
  );
}