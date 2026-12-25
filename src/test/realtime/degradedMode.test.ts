/**
 * What may put the platform into degraded mode on its own: a critical alert
 * about the system, not a burst of requests the server refused. And the
 * widget's realtime routes have a per-address bound like its other routes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/observability/autoActionsCache.js', () => ({ forceRefreshAutoActionsCache: async () => {} }));

const { runAutoActionCycle } = await import('../../../server/services/observability/autoActions.js');
const { widgetRealtimeRateLimiter } = await import('../../../server/middleware/security.js');

const alert = (rule_slug: string) => ({ id: rule_slug, rule_slug, severity: 'critical', state: 'open', fired_at: new Date().toISOString() });

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.rpc = () => ({ data: null, error: null });
  state.db.tables.auto_action_definitions = [
    { id: 'd1', slug: 'system_degraded_banner', action_type: 'mark_system_degraded', enabled: true, trigger_rule_slug: null, cooldown_seconds: 0, max_duration_seconds: 600 },
  ];
  state.db.tables.auto_action_events = [];
});

describe('degraded mode', () => {
  it('not from refused requests, still from an alert about the system', async () => {
    state.db.tables.alert_events = [alert('channel_ownership_reject_burst')];
    expect((await runAutoActionCycle({} as never)).activated).toBe(0);
    state.db.tables.alert_events.push(alert('operator_connect_error_rate'));
    expect((await runAutoActionCycle({} as never)).activated).toBe(1);
    expect(state.db.tables.auto_action_events).toEqual([expect.objectContaining({ trigger_rule_slug: 'operator_connect_error_rate' })]);
  });
});

describe('the widget\'s realtime routes', () => {
  it('answer 429 past the per-address bound', async () => {
    vi.stubEnv('WIDGET_PER_IP_PER_MIN', '2');
    const app = express();
    app.use(widgetRealtimeRateLimiter, (_req, res) => { res.json({ ok: true }); });
    const server = app.listen(0);
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const codes: number[] = [];
      for (let i = 0; i < 3; i++) codes.push((await fetch(url, { method: 'POST' })).status);
      expect(codes).toEqual([200, 200, 429]);
    } finally {
      server.close();
      vi.unstubAllEnvs();
    }
  });

  it('are mounted behind it, after the CORS a widget needs to read a 429', () => {
    expect(readFileSync('server/index.ts', 'utf8')).toContain(
      'app.use([...PUBLIC_WIDGET_REALTIME_ROUTES], widgetCorsMiddleware(), widgetRealtimeRateLimiter);',
    );
  });
});
