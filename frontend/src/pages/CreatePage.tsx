import { useEffect, useState, type FormEvent } from 'react';
import { createListing, getCategories, uploadFile, type Category } from '../api';

export default function CreatePage() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState('');
  const [subcategory, setSubcategory] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [isFree, setIsFree] = useState(false);
  const [phone, setPhone] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    getCategories().then(setCategories).catch((cause) => setMessage(cause.message));
  }, []);

  const selected = categories.find((item) => item.value === category);
  const username = window.WebApp?.initDataUnsafe?.user?.username || '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const tokens: string[] = [];
      const imageAssets: string[] = [];
      for (const file of files) {
        const result = await uploadFile(file);
        tokens.push(result.token);
        imageAssets.push(result.assetId);
      }
      const result = await createListing({
        title,
        description,
        price: isFree ? null : Number(price),
        category,
        subcategory,
        phone,
        imageTokens: tokens,
        imageAssets,
      });
      setMessage(result.syncWarning || (import.meta.env.VITE_DEMO_MODE === 'true'
        ? 'Объявление сохранено в демо в этом браузере. Публикация в MAX отключена.'
        : 'Объявление опубликовано'));
      setTitle('');
      setDescription('');
      setPrice('');
      setPhone('');
      setFiles([]);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Не удалось опубликовать');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h1>Разместить объявление</h1>
      <form className="create-form" onSubmit={submit}>
        <select required value={category} onChange={(event) => { setCategory(event.target.value); setSubcategory(''); }}>
          <option value="">Выберите категорию</option>
          {categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
        {selected?.children.length ? (
          <select value={subcategory} onChange={(event) => setSubcategory(event.target.value)}>
            <option value="">Подкатегория не выбрана</option>
            {selected.children.map((item) => <option key={item}>{item}</option>)}
          </select>
        ) : null}
        <input required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Заголовок" />
        <textarea required maxLength={5000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Описание" />
        <label className="check"><input type="checkbox" checked={isFree} onChange={(event) => { setIsFree(event.target.checked); setPrice(''); }} /> Бесплатно</label>
        {!isFree ? <input required type="number" min="0" value={price} onChange={(event) => setPrice(event.target.value)} placeholder="Цена, ₽" /> : null}
        <input required value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+7..." />
        <input value={username ? `@${username}` : 'Username подставится из MAX'} disabled />
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          onChange={(event) => {
            const selectedFiles = Array.from(event.target.files || []);
            if (selectedFiles.length > 10) setMessage('Максимум 10 фотографий');
            setFiles(selectedFiles.slice(0, 10));
          }}
        />
        <span className="counter">{files.length}/10 фотографий</span>
        {message ? <p className={message.includes('сохранено') || message.includes('опубликовано') ? 'success' : 'error'}>{message}</p> : null}
        <button type="submit" disabled={busy}>{busy ? 'Публикация...' : 'Опубликовать'}</button>
      </form>
    </section>
  );
}
