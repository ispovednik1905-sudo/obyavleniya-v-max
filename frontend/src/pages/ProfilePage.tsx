import { useEffect, useState } from 'react';
import { getSeller, type Listing } from '../api';
import ListingCard from './ListingCard';

export default function ProfilePage() {
  const [seller, setSeller] = useState<{ user_id: string; username: string; first_name: string; photo_url: string | null } | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const userId = params.get('user') || String(window.WebApp?.initDataUnsafe?.user?.id || (import.meta.env.VITE_DEMO_MODE === 'true' ? '42' : ''));
    if (!userId) {
      setError('Откройте профиль через кнопку в публикации или из аккаунта MAX');
      return;
    }
    getSeller(userId).then((data) => {
      setSeller(data.seller);
      setListings(data.listings);
    }).catch((cause) => setError(cause.message));
  }, []);

  return (
    <section>
      <h1>Профиль продавца</h1>
      {error ? <p className="error">{error}</p> : null}
      {seller ? (
        <div className="seller-profile">
          {seller.photo_url ? <img src={seller.photo_url} alt="" /> : <div className="avatar" />}
          <h2>{seller.first_name}</h2>
          {seller.username ? <p>@{seller.username}</p> : null}
          <p>Объявлений: {listings.length}</p>
        </div>
      ) : null}
      <div className="listing-list">
        {listings.map((listing) => <ListingCard key={listing.id} listing={listing} />)}
      </div>
    </section>
  );
}
