import { useEffect, useState } from 'react';
import { getSeller, markListingSold, type Listing } from '../api';
import ListingCard from './ListingCard';

export default function ProfilePage() {
  const [seller, setSeller] = useState<{ user_id: string; username: string; first_name: string; photo_url: string | null } | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [error, setError] = useState('');
  const [updatingId, setUpdatingId] = useState<number | null>(null);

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

  const currentUserId = String(
    window.WebApp?.initDataUnsafe?.user?.id
      || (import.meta.env.VITE_DEMO_MODE === 'true' ? '42' : '')
  );
  const canManageListings = Boolean(seller && seller.user_id === currentUserId);

  async function handleMarkSold(listing: Listing) {
    setError('');
    setUpdatingId(listing.id);
    try {
      const updated = await markListingSold(listing.id);
      setListings((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось отметить объявление проданным');
    } finally {
      setUpdatingId(null);
    }
  }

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
        {listings.map((listing) => (
          <div className={updatingId === listing.id ? 'listing-updating' : ''} key={listing.id}>
            <ListingCard
              listing={listing}
              canMarkSold={canManageListings}
              onMarkSold={handleMarkSold}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
