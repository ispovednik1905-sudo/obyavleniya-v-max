import { useCallback, useEffect, useState } from 'react';
import { DEMO_MODE } from './api';
import { t } from './i18n/ru';
import SearchPage from './pages/SearchPage';
import CreatePage from './pages/CreatePage';
import ProfilePage from './pages/ProfilePage';
import AdminPage from './pages/AdminPage';
import ListingDetailPage from './pages/ListingDetailPage';
import PrivacyPage from './pages/PrivacyPage';

type Tab = 'search' | 'create' | 'profile' | 'admin';

function readDetailId(): number | null {
  const raw = new URLSearchParams(window.location.search).get('listing');
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function clearListingParam() {
  const url = new URL(window.location.href);
  url.searchParams.delete('listing');
  window.history.replaceState({}, '', url);
}

export default function App() {
  const demoMode = DEMO_MODE;
  const [tab, setTab] = useState<Tab>('create');
  const [detailId, setDetailId] = useState<number | null>(() => readDetailId());
  const [profileUserId, setProfileUserId] = useState<string | undefined>(undefined);
  const [privacyOpen, setPrivacyOpen] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const explicitUser = params.get('user');
    const startParam = window.WebApp?.initDataUnsafe?.start_param;
    const startUser = startParam?.startsWith('user_') ? startParam.slice(5) : undefined;
    if (explicitUser || startUser) {
      setProfileUserId(explicitUser || startUser);
      setTab('profile');
    } else if (window.location.pathname.includes('/profile')) {
      setTab('profile');
    }
    const onPopState = () => setDetailId(readDetailId());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((next: Tab) => {
    setDetailId(null);
    setPrivacyOpen(false);
    if (next !== 'profile') setProfileUserId(undefined);
    setTab(next);
    clearListingParam();
  }, []);

  const openListing = useCallback((id: number) => {
    setDetailId(id);
    const url = new URL(window.location.href);
    url.searchParams.set('listing', String(id));
    window.history.pushState({}, '', url);
  }, []);

  const closeDetail = useCallback(() => {
    setDetailId(null);
    clearListingParam();
  }, []);

  const openSeller = useCallback((sellerId: string) => {
    setDetailId(null);
    setPrivacyOpen(false);
    setProfileUserId(sellerId);
    setTab('profile');
    clearListingParam();
  }, []);

  return (
    <div className="app">
      <nav className="top-nav" aria-label={t('app.name')}>
        <button className={tab === 'search' && !detailId ? 'active' : ''} onClick={() => navigate('search')}>
          {t('nav.search')}
        </button>
        <button className={tab === 'create' && !detailId ? 'active' : ''} onClick={() => navigate('create')}>
          {t('nav.create')}
        </button>
        <button className={tab === 'profile' && !detailId ? 'active' : ''} onClick={() => navigate('profile')}>
          {t('nav.profile')}
        </button>
        <button className={tab === 'admin' && !detailId ? 'active' : ''} onClick={() => navigate('admin')}>
          {t('nav.admin')}
        </button>
      </nav>

      <main>
        {demoMode ? <p className="demo-notice">{t('app.demoNotice')}</p> : null}
        {privacyOpen ? (
          <PrivacyPage onBack={() => setPrivacyOpen(false)} />
        ) : detailId ? (
          <ListingDetailPage id={detailId} onBack={closeDetail} onOpenSeller={openSeller} />
        ) : tab === 'search' ? (
          <SearchPage onOpenListing={openListing} />
        ) : tab === 'create' ? (
          <CreatePage onOpenPrivacy={() => setPrivacyOpen(true)} />
        ) : tab === 'profile' ? (
          <ProfilePage
            key={profileUserId || 'own'}
            userId={profileUserId}
            onOpenListing={openListing}
          />
        ) : (
          <AdminPage />
        )}
      </main>
    </div>
  );
}