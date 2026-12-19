import { useEffect, useState } from 'react';
import { getPublicConfig } from '../api';
import { privacySections, t } from '../i18n/ru';

export default function PrivacyPage({ onBack }: { onBack: () => void }) {
  const [version, setVersion] = useState('');

  useEffect(() => {
    getPublicConfig()
      .then((config) => setVersion(config.privacyVersion))
      .catch(() => setVersion(''));
  }, []);

  return (
    <section className="privacy">
      <button type="button" className="link-button" onClick={onBack}>
        ← {t('app.back')}
      </button>
      <h1>{t('privacy.title')}</h1>
      {version ? <p className="muted">{t('privacy.version', { version })}</p> : null}
      {privacySections.map((section) => (
        <article key={section.title}>
          <h2>{section.title}</h2>
          <p>{section.body}</p>
        </article>
      ))}
      <h2>{t('privacy.consentTitle')}</h2>
      <p>{t('privacy.consentText')}</p>
      <p className="muted">{t('privacy.more')}</p>
    </section>
  );
}