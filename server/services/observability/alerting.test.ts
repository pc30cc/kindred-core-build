/**
 * The alerting settings and what they decide:
 *
 *   · settings that could not be read are not "no webhook": pending alerts
 *     wait, and the settings read last stay in force meanwhile;
 *   · a message about an alert that is over reads 'resolved', whatever its
 *     severity was, which the row keeps;
 *   · switching alerting off ends the open alerts, once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from '../../../src/test/seo/testUtils/fakeSupabase.js';
import type { ServerConfig } from '../../config.js';

let tables: FakeTables;
let settingsRead: 'ok' | 'error' | 'throws';
let fake: ReturnType<typeof makeFakeSupabase>;

vi.mock('../../supabase.js', () => ({
  getServiceClient: () => ({
    from: (name: string) => {
      if (name === 'widget_platform_settings' && settingsRead === 'throws') throw new Error('pool exhausted');
      if (name === 'widget_platform_settings' && settingsRead === 'error') {
        const failed = { select: () => failed, limit: () => failed, maybeSingle: async () => ({ data: null, error: { message: 'timeout' } }) };
        return failed;
      }
      return fake.from(name);
    },
  }),
}));
vi.mock('./metrics.js', () => ({ emitLog: () => undefined }));
vi.mock('./tickerLease.js', () => ({ acquireTickerLease: async () => true, releaseTickerLease: async () => undefined }));

const { loadAlertFlags, runAlertCycle, __resetAlertFlagCacheForTests } = await import('./alerting.js');
const { startAlertingTicker, __stopAlertingTickerForTests } = await import('./alertingTicker.js');
const config = {} as ServerConfig;

const alert = (over: Record<string, unknown>) => ({
  id: 'a1', rule_id: 'r1', rule_slug: 'heap', severity: 'critical', state: 'open', details: {}, window_seconds: 60,
  fired_at: '2026-01-01T00:00:00.000Z', resolved_at: null, webhook_status: 'pending', webhook_attempts: 0, webhook_last_attempt_at: null, ...over,
});
let sent: Record<string, unknown>[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  settingsRead = 'ok';
  sent = [];
  tables = {
    widget_platform_settings: [{ alerting_enabled: true, alert_webhook_url: 'https://hooks.example.test/alerts', alert_webhook_secret: null }],
    alert_rules: [], alert_events: [],
  };
  fake = makeFakeSupabase(tables);
  __resetAlertFlagCacheForTests();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return new Response('ok'); }));
});
afterEach(() => { __stopAlertingTickerForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('settings that could not be read', () => {
  it.each(['error', 'throws'] as const)('%s: a pending alert waits and is sent once they are', async (how) => {
    tables.alert_events.push(alert({}));
    settingsRead = how;
    await runAlertCycle(config);
    expect(tables.alert_events[0].webhook_status).toBe('pending');
    settingsRead = 'ok';
    await runAlertCycle(config);
    expect(tables.alert_events[0].webhook_status).toBe('delivered');
    expect(sent).toHaveLength(1);
  });

  it('the ones read last stay in force', async () => {
    tables.widget_platform_settings[0].alerting_enabled = false;
    await loadAlertFlags(config);
    vi.advanceTimersByTime(61_000);
    settingsRead = 'error';
    expect(await loadAlertFlags(config)).toMatchObject({ alertingEnabled: false, webhookUrl: 'https://hooks.example.test/alerts' });
  });

  it('a workspace without a webhook is not one of them', async () => {
    tables.widget_platform_settings[0].alert_webhook_url = null;
    tables.alert_events.push(alert({}));
    await runAlertCycle(config);
    expect(tables.alert_events[0].webhook_status).toBe('disabled');
  });
});

it('the message about an alert that is over reads resolved, one that is open its severity', async () => {
  tables.alert_events.push(alert({ id: 'over', state: 'resolved', resolved_at: '2026-01-01T00:00:00.000Z' }), alert({ id: 'open' }));
  await runAlertCycle(config);
  expect(sent.map((m) => [m.id, m.state, m.severity])).toEqual([['over', 'resolved', 'resolved'], ['open', 'open', 'critical']]);
});

it('switching alerting off ends the open alerts, once, and sends nothing', async () => {
  tables.alert_events.push(alert({}), alert({ id: 'a2', webhook_status: 'delivered' }));
  tables.widget_platform_settings[0].alerting_enabled = false;
  startAlertingTicker(config);
  await vi.advanceTimersByTimeAsync(46_000);
  expect(tables.alert_events.map((a) => [a.state, a.severity, a.webhook_status])).toEqual([['resolved', 'critical', 'disabled'], ['resolved', 'critical', 'disabled']]);

  // Alerting is off: what is open now was not opened by it, and nothing is read or written each minute.
  tables.alert_events.push(alert({ id: 'later' }));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(tables.alert_events[2].state).toBe('open');

  // On and off again ends them again.
  tables.widget_platform_settings[0].alerting_enabled = true;
  await vi.advanceTimersByTimeAsync(120_000);
  tables.widget_platform_settings[0].alerting_enabled = false;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(tables.alert_events[2].state).toBe('resolved');
  expect(sent.map((m) => m.id)).toEqual(['later']);
});
