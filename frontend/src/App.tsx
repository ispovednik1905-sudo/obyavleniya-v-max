import { useEffect, useState } from 'react';
import SearchPage from './pages/SearchPage';
import CreatePage from './pages/CreatePage';
import ProfilePage from './pages/ProfilePage';
import SyncPage from './pages/SyncPage';

type Tab = 'search' | 'create' | 'profile' | 'sync';

export default function App() {
  const [tab, setTab] = useState<Tab>('create');
  const demoMode = import.meta.env.VITE_DEMO_MODE === 'true';

  useEffect(() => {
    const path = window.location.pathname;
    if (path.includes('/profile') || new URLSearchParams(window.location.search).has('user')) setTab('profile');
  }, []);

  return (
    <div className="app">
      <nav className="top-nav" aria-label="Основная навигация">
        <button className={tab === 'search' ? 'active' : ''} onClick={() => setTab('search')}>Поиск объявлений</button>
        <button className={tab === 'create' ? 'active' : ''} onClick={() => setTab('create')}>Создать объявление</button>
        <button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>Профиль</button>
        <button className={tab === 'sync' ? 'active' : ''} onClick={() => setTab('sync')}>Синхронизация</button>
      </nav>
      <main>
        {demoMode ? <p className="demo-notice">Демо-режим: объявления сохраняются только в этом браузере. Публикация в MAX не выполняется.</p> : null}
        {tab === 'search' && <SearchPage />}
        {tab === 'create' && <CreatePage />}
        {tab === 'profile' && <ProfilePage />}
        {tab === 'sync' && <SyncPage />}
      </main>
    </div>
  );
}
