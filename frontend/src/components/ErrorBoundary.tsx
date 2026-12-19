import { Component, type ReactNode } from 'react';
import { t } from '../i18n/ru';

export class ErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <section className="error-panel">
          <p>{t('errors.default')}</p>
          <button type="button" onClick={() => window.location.reload()}>
            {t('common.retry')}
          </button>
        </section>
      );
    }
    return this.props.children;
  }
}