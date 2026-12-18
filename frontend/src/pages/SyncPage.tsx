import { useState, type FormEvent } from 'react';

type Direction = 'max_to_vk' | 'vk_to_max' | 'both';
type SyncRule = {
  id: string;
  maxChatId: string;
  vkGroupId: number;
  direction: Direction;
  vkHashtag: string;
  enabled: boolean;
};
type SyncLog = {
  id: string;
  source_platform: string;
  source_id: string | null;
  target_platform: string;
  target_id: string | null;
  status: 'success' | 'error' | 'skipped';
  error_message: string | null;
  created_at: string;
};

const API = import.meta.env.VITE_API_URL || '/api';

async function adminRequest<T>(path: string, token: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Ошибка сервера (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const directionLabels: Record<Direction, string> = {
  max_to_vk: 'MAX → VK',
  vk_to_max: 'VK → MAX',
  both: 'В обе стороны',
};

export default function SyncPage() {
  const demoMode = import.meta.env.VITE_DEMO_MODE === 'true';
  const [token, setToken] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [rules, setRules] = useState<SyncRule[]>([]);
  const [logs, setLogs] = useState<SyncLog[]>([]);
  const [maxChatId, setMaxChatId] = useState('');
  const [vkGroupId, setVkGroupId] = useState('');
  const [direction, setDirection] = useState<Direction>('both');
  const [hashtag, setHashtag] = useState('#объявление');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadAdminData(secret: string) {
    const [rulesResponse, logsResponse] = await Promise.all([
      adminRequest<{ rules: SyncRule[]; syncEnabled: boolean }>('/sync-rules', secret),
      adminRequest<{ logs: SyncLog[] }>('/sync-logs', secret),
    ]);
    setRules(rulesResponse.rules);
    setSyncEnabled(rulesResponse.syncEnabled);
    setLogs(logsResponse.logs);
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    setError('');
    try {
      await loadAdminData(token);
      setAuthenticated(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось войти');
    }
  }

  async function createRule(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');
    try {
      await adminRequest('/sync-rules', token, {
        method: 'POST',
        body: JSON.stringify({ maxChatId, vkGroupId, direction, vkHashtag: hashtag }),
      });
      setNotice('Правило синхронизации добавлено');
      setMaxChatId('');
      setVkGroupId('');
      await loadAdminData(token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось добавить правило');
    }
  }

  async function updateRule(rule: SyncRule, patch: Partial<Pick<SyncRule, 'direction' | 'enabled'>>) {
    setError('');
    try {
      await adminRequest(`/sync-rules/${rule.id}`, token, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAdminData(token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось изменить правило');
    }
  }

  async function deleteRule(rule: SyncRule) {
    if (!window.confirm(`Удалить правило для VK-группы ${rule.vkGroupId}?`)) return;
    setError('');
    try {
      await adminRequest(`/sync-rules/${rule.id}`, token, { method: 'DELETE' });
      await loadAdminData(token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось удалить правило');
    }
  }

  if (demoMode) {
    return (
      <section>
        <h1>Синхронизация MAX ↔ VK</h1>
        <p className="sync-notice">
          Настройка синхронизации доступна только на серверной версии приложения. Публичная демо-страница
          не подключена к backend и не хранит секреты администратора.
        </p>
        <p>Для включения нужны Redis, серверный backend, MAX bot token, VK access token и настройки Callback API.</p>
      </section>
    );
  }

  if (!authenticated) {
    return (
      <section>
        <h1>Синхронизация MAX ↔ VK</h1>
        <p>Введите административный токен. Он останется только в памяти этой страницы и исчезнет после перезагрузки.</p>
        <form className="sync-form" onSubmit={login}>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="ADMIN_TOKEN"
          />
          <button type="submit">Войти в настройки</button>
        </form>
        {error ? <p className="error">{error}</p> : null}
      </section>
    );
  }

  return (
    <section>
      <h1>Синхронизация MAX ↔ VK</h1>
      {!syncEnabled ? (
        <p className="sync-notice">
          Синхронизация сейчас выключена на сервере. Правила можно настроить заранее, но они начнут работать
          только после настройки Redis и credentials и включения `SYNC_ENABLED=true`.
        </p>
      ) : null}
      <p>Одно правило связывает MAX-чат и VK-сообщество. Входящие записи VK пересылаются только при совпадении хэштега.</p>
      <form className="sync-form" onSubmit={createRule}>
        <label>
          ID MAX-чата
          <input required inputMode="numeric" pattern="[0-9]{1,30}" value={maxChatId} onChange={(event) => setMaxChatId(event.target.value)} />
        </label>
        <label>
          ID VK-сообщества без минуса
          <input required inputMode="numeric" pattern="[0-9]+" value={vkGroupId} onChange={(event) => setVkGroupId(event.target.value)} />
        </label>
        <label>
          Направление
          <select value={direction} onChange={(event) => setDirection(event.target.value as Direction)}>
            <option value="both">В обе стороны</option>
            <option value="max_to_vk">MAX → VK</option>
            <option value="vk_to_max">VK → MAX</option>
          </select>
        </label>
        <label>
          Хэштег для записей VK
          <input required value={hashtag} onChange={(event) => setHashtag(event.target.value)} />
        </label>
        <button type="submit">Добавить правило</button>
      </form>
      {error ? <p className="error">{error}</p> : null}
      {notice ? <p className="success">{notice}</p> : null}

      <h2>Правила синхронизации</h2>
      {rules.length ? (
        <div className="sync-list">
          {rules.map((rule) => (
            <article className="sync-rule" key={rule.id}>
              <div>
                <strong>MAX {rule.maxChatId} ↔ VK {rule.vkGroupId}</strong>
                <p>{directionLabels[rule.direction]} · {rule.vkHashtag}</p>
                <span className={rule.enabled ? 'sync-enabled' : 'sync-disabled'}>
                  {rule.enabled ? 'Включено' : 'Выключено'}
                </span>
              </div>
              <div className="sync-actions">
                <select
                  aria-label={`Направление для правила ${rule.id}`}
                  value={rule.direction}
                  onChange={(event) => updateRule(rule, { direction: event.target.value as Direction })}
                >
                  <option value="both">В обе стороны</option>
                  <option value="max_to_vk">MAX → VK</option>
                  <option value="vk_to_max">VK → MAX</option>
                </select>
                <button className="secondary-button" onClick={() => updateRule(rule, { enabled: !rule.enabled })}>
                  {rule.enabled ? 'Выключить' : 'Включить'}
                </button>
                <button className="danger-button" onClick={() => deleteRule(rule)}>Удалить</button>
              </div>
            </article>
          ))}
        </div>
      ) : <p>Правил пока нет.</p>}

      <h2>Последние операции</h2>
      {logs.length ? (
        <div className="sync-logs">
          {logs.map((log) => (
            <article className="sync-log" key={log.id}>
              <strong className={log.status === 'success' ? 'sync-enabled' : 'error'}>
                {log.status === 'success' ? 'Успешно' : log.status === 'skipped' ? 'Пропущено' : 'Ошибка'}
              </strong>
              <span>{log.source_platform} {log.source_id || '—'} → {log.target_platform} {log.target_id || '—'}</span>
              <time>{new Date(log.created_at).toLocaleString('ru-RU')}</time>
              {log.error_message ? <p>{log.error_message}</p> : null}
            </article>
          ))}
        </div>
      ) : <p>Операций пока нет.</p>}
      <button className="secondary-button" onClick={() => { setAuthenticated(false); setToken(''); setRules([]); setLogs([]); }}>
        Выйти из настроек
      </button>
    </section>
  );
}
