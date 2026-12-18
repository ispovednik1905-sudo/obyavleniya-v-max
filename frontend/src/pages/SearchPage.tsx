import { useEffect, useState } from 'react';
import { getCategories, getListings, type Category, type Listing } from '../api';
import ListingCard from './ListingCard';

export default function SearchPage() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [search, setSearch] = useState('');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [listings, setListings] = useState<Listing[]>([]);
  const [error, setError] = useState('');

  async function load() {
    setError('');
    const params = new URLSearchParams();
    if (category) params.set('category', categories.find((item) => item.value === category)?.label || category);
    if (subcategory) params.set('subcategory', subcategory);
    if (search) params.set('search', search);
    if (minPrice) params.set('minPrice', minPrice);
    if (maxPrice) params.set('maxPrice', maxPrice);
    try {
      const data = await getListings(params);
      setListings(data.listings);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ошибка поиска');
    }
  }

  useEffect(() => {
    getCategories().then(setCategories).catch((cause) => setError(cause.message));
    load();
  }, []);

  const selected = categories.find((item) => item.value === category);

  return (
    <section>
      <h1>Поиск объявлений</h1>
      <div className="filters">
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Что ищете?" />
        <select value={category} onChange={(event) => { setCategory(event.target.value); setSubcategory(''); }}>
          <option value="">Все категории</option>
          {categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
        {selected?.children.length ? (
          <select value={subcategory} onChange={(event) => setSubcategory(event.target.value)}>
            <option value="">Все подкатегории</option>
            {selected.children.map((item) => <option key={item}>{item}</option>)}
          </select>
        ) : null}
        <input type="number" min="0" value={minPrice} onChange={(event) => setMinPrice(event.target.value)} placeholder="Цена от" />
        <input type="number" min="0" value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} placeholder="Цена до" />
        <button onClick={load}>Найти</button>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <div className="listing-list">
        {listings.map((listing) => <ListingCard key={listing.id} listing={listing} />)}
      </div>
    </section>
  );
}
