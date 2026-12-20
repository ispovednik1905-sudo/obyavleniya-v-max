import { useCallback, useEffect, useState } from 'react';
import { ApiError, DEMO_MODE, deleteListing, getSeller, markListingSold } from '../api';
import { localizeError, t } from '../i18n/ru';
import type { Listing } from '../types';
import ListingCard from './ListingCard';
import { ListingSkeletonList } from '../components/Skeleton';
import { useToast } from '../components/Toast';

type Seller = { id: string; username: string; first_name: string; photo_url: string | null };

export default function ProfilePage({
  userId,
  onOpenListing,
}: {
  userId?: string;
  onOpenListing: (id: number) => void;
}) {
  const toast = useToast();
  const ownId = String(
    window.WebApp?.initDataUnsafe?.user?.id || (DEMO_MODE ? '42' : '')
  );
  const targetId = userId || ownId;
  const [seller, setSeller] = useState<Seller | null>(null);
  const [listings, setListings] = useState<Listing[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!targetId) {
      setError(t('profile.openVia'));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getSeller(targetId);
      setSeller(data.seller);
      setListings(data.listings);
      setIsOwner(Boolean(data.is_owner) || targetId === ownId);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'seller.not_found' && targetId === ownId) {
        const webUser = window.WebApp?.initDataUnsafe?.user;
        setSeller({
          id: targetId,
          username: webUser?.username || '',
          first_name: webUser?.first_name || '',
          photo_url: webUser?.photo_url || null,
        });
        setListings([]);
        setIsOwner(true);
      } else {
        setError(localizeError(cause, 'profile.notFound'));
      }
    } finally {
      setLoading(false);
    }
  }, [targetId, ownId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleMarkSold(listing: Listing) {
    setMarkingId(listing.id);
    setError(null);
    try {
      const updated = await markListingSold(listing.id);
      setListings((current) => current.map((item) => (item.id === updated.id ? { ...item, is_sold: true } : item)));
      toast(t('listing.soldDone'));
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setMarkingId(null);
    }
  }

  async function handleDelete(listing: Listing) {
    if (!window.confirm(t('listing.deleteConfirm', { title: listing.title }))) return;
    setDeletingId(listing.id);
    setError(null);
    try {
      await deleteListing(listing.id);
      setListings((current) => current.filter((item) => item.id !== listing.id));
      toast(t('listing.deletedToast'));
    } catch (cause) {
      setError(localizeError(cause));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section>
      <h1>{t('profile.title')}</h1>
      {loading ? <ListingSkeletonList count={2} /> : null}
      {error ? <p className="error">{error}</p> : null}
      {seller ? (
        <div className="seller-profile">
          {seller.photo_url ? <img src={seller.photo_url} alt="" /> : <div className="avatar" />}
          <h2>{seller.first_name || t('listing.seller')}</h2>
          {seller.username ? <p>@{seller.username}</p> : null}
          <p>{isOwner ? t('profile.own') : ''}</p>
          <p>{t('profile.count', { count: listings.length })}</p>
        </div>
      ) : null}

      {!loading && seller && listings.length === 0 ? <p className="muted">{t('profile.empty')}</p> : null}
      <div className="listing-list">
        {listings.map((listing) => (
          <ListingCard
            key={listing.id}
            listing={listing}
            canMarkSold={isOwner}
            marking={markingId === listing.id}
            onMarkSold={handleMarkSold}
            canDelete={isOwner}
            deleting={deletingId === listing.id}
            onDelete={handleDelete}
            onOpen={() => onOpenListing(listing.id)}
          />
        ))}
      </div>
    </section>
  );
}