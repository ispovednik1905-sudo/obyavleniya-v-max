import type { Listing } from '../types';
import { t } from '../i18n/ru';

function formatAmount(amount: number): string {
  return new Intl.NumberFormat('ru-RU').format(amount);
}

export default function ListingCard({
  listing,
  canMarkSold = false,
  marking = false,
  onMarkSold,
  canDelete = false,
  deleting = false,
  onDelete,
  onOpen,
}: {
  listing: Listing;
  canMarkSold?: boolean;
  marking?: boolean;
  onMarkSold?: (listing: Listing) => void;
  canDelete?: boolean;
  deleting?: boolean;
  onDelete?: (listing: Listing) => void;
  onOpen?: (listing: Listing) => void;
}) {
  const firstImage = listing.images[0];
  const price = listing.price === null ? t('listing.free') : t('listing.price', { amount: formatAmount(listing.price) });

  return (
    <article
      className={`listing-card${onOpen ? ' clickable' : ''}`}
      onClick={onOpen ? () => onOpen(listing) : undefined}
      onKeyDown={
        onOpen
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') onOpen(listing);
            }
          : undefined
      }
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      {firstImage ? (
        <img className="listing-photo" src={firstImage.url} alt={listing.title} loading="lazy" />
      ) : (
        <div className="listing-photo listing-photo-empty" aria-label={t('listing.noPhoto')} />
      )}
      <div className="listing-body">
        <div className="badges">
          {listing.is_sold ? <span className="badge badge-sold">{t('listing.sold')}</span> : null}
          <span className="badge badge-age">{listing.age_rating}</span>
        </div>
        <h3>{listing.title}</h3>
        <p className="price">{price}</p>
        <p className="meta">
          {listing.category.label}
          {listing.subcategory ? ` · ${listing.subcategory.label}` : ''}
        </p>
        <p className="seller">
          {t('listing.seller')}:{' '}
          {listing.seller.username ? `@${listing.seller.username}` : listing.seller.first_name}
        </p>
        {(canMarkSold && !listing.is_sold && onMarkSold) || (canDelete && onDelete) ? (
          <div className="card-actions">
            {canMarkSold && !listing.is_sold && onMarkSold ? (
              <button
                type="button"
                className="sold-button"
                disabled={marking || deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  onMarkSold(listing);
                }}
              >
                {marking ? t('listing.markingSold') : t('listing.markSold')}
              </button>
            ) : null}
            {canDelete && onDelete ? (
              <button
                type="button"
                className="sold-button danger-button"
                disabled={deleting || marking}
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(listing);
                }}
              >
                {deleting ? t('listing.deleting') : t('listing.delete')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}