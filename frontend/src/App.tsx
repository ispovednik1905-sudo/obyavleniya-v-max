import { useEffect, useState } from 'react';
import SearchPage from './pages/SearchPage';
import CreatePage from './pages/CreatePage';
import ProfilePage from './pages/ProfilePage';

type Tab = 'search' | 'create' | 'profile';

export default function App() {
  const [tab, setTab] = useState<Tab>('search');

  useEffect(() => {
    const path = window.location.pathname;
    if (path.includes('/profile')) setTab('profile');
  }, []);

  return (
    <div className="app">
      <main>
        {tab === 'search' && <SearchPage />}
        {tab === 'create' && <CreatePage />}
        {tab === 'profile' && <ProfilePage />}
      </main>
      <nav className="bottom-nav" aria-label="Основная навигация">
        <button className={tab === 'search' ? 'active' : ''} onClick={() => setTab('search')}>Поиск</button>
        <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>Создать</button>
        <button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>Профиль</button>
      </nav>
    </div>
  );
}
