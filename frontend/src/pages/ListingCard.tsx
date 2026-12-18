import type { Listing } from '../api';

export default function ListingCard({
  listing,
  canMarkSold = false,
  onMarkSold,
}: {
  listing: Listing;
  canMarkSold?: boolean;
  onMarkSold?: (listing: Listing) => void;
}) {
  const price = listing.price == null ? 'Бесплатно' : `${Number(listing.price).toLocaleString('ru-RU')} ₽`;
  return (
    <article className="listing-card">
      {listing.photo_url ? <img src={listing.photo_url} alt="" /> : null}
      <div>
        {listing.is_sold ? <span className="sold-badge">Продано</span> : null}
        <h3>{listing.title}</h3>
        <p className="price">{price}</p>
        <p>{listing.category}{listing.subcategory ? ` / ${listing.subcategory}` : ''}</p>
        <p className="seller">Продавец: @{listing.username || listing.first_name}</p>
        {canMarkSold && !listing.is_sold && onMarkSold ? (
          <button className="sold-button" onClick={() => onMarkSold(listing)}>Отметить как проданное</button>
        ) : null}
      </div>
    </article>
  );
}
