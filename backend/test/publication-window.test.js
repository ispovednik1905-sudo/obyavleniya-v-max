import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PUBLICATION_WINDOW,
  expectedPublicationAt,
  getScheduledPublicationTime,
  isWithinPublicationWindow,
  nextPublicationWindowOpen,
  normalizePublicationWindow,
} from '../src/publication-window.js';
import { getPublicationWindow, setPublicationWindow } from '../src/settings.js';

const KRASNOYARSK = 'Asia/Krasnoyarsk';

test('default window is 08:00-20:00 in Asia/Krasnoyarsk', () => {
  assert.deepEqual({ ...DEFAULT_PUBLICATION_WINDOW }, {
    enabled: true,
    start: '08:00',
    end: '20:00',
    timezone: KRASNOYARSK,
  });
});

test('publication window accepts Krasnoyarsk 08:00-20:00 boundaries', () => {
  // 01:00Z = 08:00 Krasnoyarsk (UTC+7)
  assert.equal(isWithinPublicationWindow(new Date('2026-12-26T01:00:00Z'), DEFAULT_PUBLICATION_WINDOW), true);
  // 13:00Z = 20:00 Krasnoyarsk
  assert.equal(isWithinPublicationWindow(new Date('2026-12-26T13:00:00Z'), DEFAULT_PUBLICATION_WINDOW), true);
  // 13:01Z = 20:01 Krasnoyarsk
  assert.equal(isWithinPublicationWindow(new Date('2026-12-26T13:01:00Z'), DEFAULT_PUBLICATION_WINDOW), false);
  // 22:00Z previous day = 05:00 Krasnoyarsk
  assert.equal(isWithinPublicationWindow(new Date('2026-12-25T22:00:00Z'), DEFAULT_PUBLICATION_WINDOW), false);
});

test('outside the window the next slot is 08:00 local', () => {
  const lateEvening = new Date('2026-12-26T13:01:00Z');
  assert.equal(
    nextPublicationWindowOpen(lateEvening, DEFAULT_PUBLICATION_WINDOW).toISOString(),
    '2026-12-27T01:00:00.000Z'
  );
  const earlyMorning = new Date('2026-12-25T22:00:00Z');
  assert.equal(
    nextPublicationWindowOpen(earlyMorning, DEFAULT_PUBLICATION_WINDOW).toISOString(),
    '2026-12-26T01:00:00.000Z'
  );
  const inside = new Date('2026-12-26T05:00:00Z');
  assert.equal(getScheduledPublicationTime(inside, DEFAULT_PUBLICATION_WINDOW).toISOString(), inside.toISOString());
});

test('disabled window and custom timezone work', () => {
  const disabled = normalizePublicationWindow({ enabled: false, start: '09:00', end: '18:00', timezone: 'Europe/Moscow' });
  assert.equal(isWithinPublicationWindow(new Date('2026-12-26T20:00:00Z'), disabled), true);
  const moscow = normalizePublicationWindow({ enabled: true, start: '09:00', end: '18:00', timezone: 'Europe/Moscow' });
  // 06:30Z = 09:30 Moscow
  assert.equal(isWithinPublicationWindow(new Date('2026-12-26T06:30:00Z'), moscow), true);
  // 15:30Z = 18:30 Moscow
  assert.equal(isWithinPublicationWindow(new Date('2026-12-26T15:30:00Z'), moscow), false);
});

test('expectedPublicationAt reports the next window for approved pending listings only', () => {
  const now = new Date('2026-12-26T14:00:00Z');
  const approved = { status: 'pending', moderation_status: 'approved', scheduled_publish_at: null };
  assert.equal(
    expectedPublicationAt(approved, now, DEFAULT_PUBLICATION_WINDOW).toISOString(),
    '2026-12-27T01:00:00.000Z'
  );
  assert.equal(
    expectedPublicationAt({ ...approved, moderation_status: 'pending' }, now, DEFAULT_PUBLICATION_WINDOW),
    null
  );
  assert.equal(
    expectedPublicationAt({ ...approved, status: 'published', max_message_id: 'mid.1' }, now, DEFAULT_PUBLICATION_WINDOW),
    null
  );
  const inside = new Date('2026-12-26T05:00:00Z');
  assert.equal(expectedPublicationAt(approved, inside, DEFAULT_PUBLICATION_WINDOW), null);
  const stored = '2026-12-27T01:00:00.000Z';
  assert.equal(
    expectedPublicationAt({ ...approved, scheduled_publish_at: stored }, now, DEFAULT_PUBLICATION_WINDOW).toISOString(),
    stored
  );
});

test('publication window can be stored and read from app_settings', async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SELECT value FROM app_settings/.test(sql)) {
        return { rows: [{ value: JSON.stringify({ enabled: true, start: '07:30', end: '21:00', timezone: KRASNOYARSK }) }] };
      }
      return { rows: [] };
    },
  };
  const window = await getPublicationWindow(pool);
  assert.deepEqual(window, { enabled: true, start: '07:30', end: '21:00', timezone: KRASNOYARSK });
  await setPublicationWindow(pool, { enabled: false, start: '09:00', end: '18:00', timezone: 'Europe/Moscow' });
  assert.match(calls[1].sql, /INSERT INTO app_settings/);
  assert.equal(calls[1].params[0], 'publication_window');
  assert.deepEqual(JSON.parse(calls[1].params[1]), {
    enabled: false,
    start: '09:00',
    end: '18:00',
    timezone: 'Europe/Moscow',
  });
});
