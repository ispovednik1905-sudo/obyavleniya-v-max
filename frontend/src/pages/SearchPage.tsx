import { useCallback, useEffect, useRef, useState } from 'react';
import { getCategories, getListings } from '../api';
import { localizeError, t } from '../i18n/ru';
import type { Category, Listing } from '../types';
import ListingCard from './ListingCard';
import { ListingSkeletonList } from '../components/Skeleton';

function isAbortError(cause: unknown): boolean {
  return (cause as { name?: string } | null)?.name === 'AbortError';
}

export default function SearchPage({ onOpenListing }: { onOpenListing: (id: number) => void }) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryCode, setCategoryCode] = useState('');
  const [subcategoryCode, setSubcategoryCode] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [debouncedMinPrice, setDebouncedMinPrice] = useState('');
  const [debouncedMaxPrice, setDebouncedMaxPrice] = useState('');
  const [listings, setListings] = useState<Listing[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    getCategories()
      .then(setCategories)
      .catch((cause) => setError(localizeError(cause, 'search.error')));
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 400);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedMinPrice(minPrice), 400);
    return () => window.clearTimeout(timer);
  }, [minPrice]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedMaxPrice(maxPrice), 400);
    return () => window.clearTimeout(timer);
  }, [maxPrice]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const load = useCallback(
    async (nextPage: number, append: boolean) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const data = await getListings(
          {
            page: nextPage,
            limit: 20,
            categoryCode: categoryCode || undefined,
            subcategoryCode: subcategoryCode || undefined,
            search: debouncedSearch.trim() || undefined,
            minPrice: debouncedMinPrice ? Number(debouncedMinPrice) : undefined,
            maxPrice: debouncedMaxPrice ? Number(debouncedMaxPrice) : undefined,
          },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setListings((current) => (append ? [...current, ...data.listings] : data.listings));
        setTotal(data.total);
        setPage(nextPage);
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) return;
        setListings([]);
        setTotal(0);
        setError(localizeError(cause, 'search.error'));
      } finally {
        if (abortRef.current === controller) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [categoryCode, subcategoryCode, debouncedSearch, debouncedMinPrice, debouncedMaxPrice]
  );

  useEffect(() => {
    void load(1, false);
  }, [load]);

  const selectedCategory = categories.find((category) => category.code === categoryCode);
  const hasMore = listings.length < total;

  return (
    <section>
      <h1>{t('search.title')}</h1>
      <div className="filters">
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('search.placeholder')}
          aria-label={t('search.placeholder')}
        />
        <select
          value={categoryCode}
          aria-label={t('search.category')}
          onChange={(event) => {
            setCategoryCode(event.target.value);
            setSubcategoryCode('');
          }}
        >
          <option value="">{t('search.categoryAll')}</option>
          {categories.map((category) => (
            <option key={category.code} value={category.code}>
              {category.label}
            </option>
          ))}
        </select>
        {selectedCategory && selectedCategory.children.length ? (
          <select
            value={subcategoryCode}
            aria-label={t('search.subcategory')}
            onChange={(event) => setSubcategoryCode(event.target.value)}
          >
            <option value="">{t('search.subcategoryAll')}</option>
            {selectedCategory.children.map((child) => (
              <option key={child.code} value={child.code}>
                {child.label}
              </option>
            ))}
          </select>
        ) : null}
        <div className="price-row">
          <input
            type="number"
            min="0"
            value={minPrice}
            onChange={(event) => setMinPrice(event.target.value)}
            placeholder={t('search.priceFrom')}
            aria-label={t('search.priceFrom')}
          />
          <input
            type="number"
            min="0"
            value={maxPrice}
            onChange={(event) => setMaxPrice(event.target.value)}
            placeholder={t('search.priceTo')}
            aria-label={t('search.priceTo')}
          />
        </div>
      </div>

      {error ? <p className="error">{error}</p> : null}
      {loading ? <ListingSkeletonList /> : null}
      {!loading && !error && listings.length === 0 ? <p className="muted">{t('search.empty')}</p> : null}
      {!loading && listings.length ? <p className="muted">{t('search.total', { total })}</p> : null}

      <div className="listing-list">
        {listings.map((listing) => (
          <ListingCard key={listing.id} listing={listing} onOpen={() => onOpenListing(listing.id)} />
        ))}
      </div>

      {hasMore ? (
        <button
          type="button"
          className="secondary-button wide"
          disabled={loadingMore}
          onClick={() => void load(page + 1, true)}
        >
          {loadingMore ? t('common.loading') : t('search.more')}
        </button>
      ) : null}
    </section>
  );
}