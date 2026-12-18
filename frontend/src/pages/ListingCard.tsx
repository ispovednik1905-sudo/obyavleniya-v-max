import type { Listing } from '../api';

export default function ListingCard({ listing }: { listing: Listing }) {
  const price = listing.price == null ? 'Бесплатно' : `${Number(listing.price).toLocaleString('ru-RU')} ₽`;
  return (
    <article className="listing-card">
      {listing.photo_url ? <img src={listing.photo_url} alt="" /> : null}
      <div>
        <h3>{listing.title}</h3>
        <p className="price">{price}</p>
        <p>{listing.category}{listing.subcategory ? ` / ${listing.subcategory}` : ''}</p>
        <p className="seller">Продавец: @{listing.username || listing.first_name}</p>
      </div>
    </article>
  );
}
