/**
 * The alert webhook and the enforcement switches on the server: a field left
 * out stays saved, and a failed read is an error, never "off" or "none".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  failReads: false,
  webhook: { id: 's1', alerting_enabled: true, alert_webhook_url: 'https://hooks.example.com/a', alert_webhook_secret: 's' } as Record<string, unknown>,
  rule: { id: 'r1', warn_threshold: 5, critical_threshold: 10 } as Record<string, unknown>,
  updates: [] as Record<string, unknown>[],
  writes: [] as string[],
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const result = () => (db.failReads
        ? { data: null, error: { message: 'timeout' } }
        : { data: table === 'widget_platform_settings' ? db.webhook : table === 'alert_rules' ? db.rule : [], error: null });
      const query: Record<string, unknown> = {
        maybeSingle: async () => result(),
        insert: () => { db.writes.push(table); return query; },
        update: (row: Record<string, unknown>) => { db.updates.push(row); return { eq: async () => ({ error: null }) }; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
      };
      for (const m of ['select', 'limit', 'in', 'eq', 'is', 'gt', 'gte', 'lt', 'order']) query[m] = () => query;
      return query;
    },
  }),
}));
vi.mock('../../../server/lib/cacheBus.js', () => ({ publishCacheInvalidation: vi.fn(), registerCacheScope: vi.fn(), onCacheInvalidation: vi.fn() }));
vi.mock('../../../server/services/platformPublicConfig.js', () => ({ invalidatePlatformPublicConfig: vi.fn() }));

const { adminAlertsRouter } = await import('../../../server/routes/adminAlerts.js');
const { adminEnforcementRouter } = await import('../../../server/routes/adminEnforcement.js');
const { loadAlertFlags, __resetAlertFlagCacheForTests } = await import('../../../server/services/observability/alerting.js');

type Handler = (req: unknown, res: unknown, next: () => void) => unknown;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handler }[] } };
async function call(router: unknown, method: string, path: string, body: unknown = {}, params: Record<string, string> = {}) {
  const route = (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])!.route!;
  const out = { status: 200, body: undefined as Record<string, unknown> | undefined };
  const res = {
    status(code: number) { out.status = code; return res; },
    json(payload: Record<string, unknown>) { out.body = payload; return res; },
  };
  await route.stack[route.stack.length - 1].handle({ body, params, query: {}, serverConfig: {} }, res, () => {});
  return out;
}

beforeEach(() => {
  db.failReads = false;
  db.updates = [];
  db.writes = [];
  __resetAlertFlagCacheForTests();
});

describe('PUT /alerts/webhook', () => {
  it('changes only the fields it is sent; null or blank clears', async () => {
    expect((await call(adminAlertsRouter, 'put', '/webhook', { alerting_enabled: false })).status).toBe(200);
    expect((await call(adminAlertsRouter, 'put', '/webhook', { webhook_url: null })).status).toBe(200);
    expect((await call(adminAlertsRouter, 'put', '/webhook', { webhook_url: '' })).status).toBe(200);
    expect(db.updates).toEqual([{ alerting_enabled: false }, { alert_webhook_url: null }, { alert_webhook_url: null }]);
  });

  it('refuses an empty change', async () => {
    expect((await call(adminAlertsRouter, 'put', '/webhook', {})).status).toBe(400);
    expect(db.updates).toEqual([]);
  });
});

describe('a failed read', () => {
  it('is an error on the settings screens', async () => {
    db.failReads = true;
    expect((await call(adminAlertsRouter, 'get', '/webhook')).status).toBe(500);
    expect((await call(adminEnforcementRouter, 'get', '/flags')).status).toBe(500);
  });

  it('keeps the alert settings the engine already knew', async () => {
    const config = {} as Parameters<typeof loadAlertFlags>[0];
    vi.useFakeTimers();
    try {
      expect((await loadAlertFlags(config)).webhookUrl).toBe('https://hooks.example.com/a');
      vi.advanceTimersByTime(61_000);
      db.failReads = true;
      expect((await loadAlertFlags(config)).webhookUrl).toBe('https://hooks.example.com/a');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a value a rule does not take', () => {
  const rule = (body: unknown) => call(adminAlertsRouter, 'patch', '/rules/:id', body, { id: 'r1' });

  it('is refused with the field and a code, never the checker\'s own words', async () => {
    expect((await rule({ window_seconds: 5 })).body).toEqual({ error: 'Invalid input', fields: [{ field: 'window_seconds', code: 'too_small', limit: 60 }] });
    expect((await call(adminEnforcementRouter, 'post', '/flags', { max_concurrent: 99 })).body)
      .toEqual({ error: 'Invalid input', fields: [{ field: 'max_concurrent', code: 'too_big', limit: 50 }] });
    expect((await call(adminAlertsRouter, 'put', '/webhook', { webhook_url: 'hooks' })).body?.fields).toEqual([{ field: 'webhook_url', code: 'web_address' }]);
  });

  it('one limit saved alone is compared with the stored other one', async () => {
    const no = await rule({ critical_threshold: 3 });
    expect([no.status, no.body?.fields]).toEqual([400, [{ field: 'critical_threshold', code: 'threshold_order' }]]);
    expect((await rule({ warn_threshold: 11 })).body?.fields).toEqual([{ field: 'warn_threshold', code: 'threshold_order' }]);
    expect(db.updates).toEqual([]);
  });
});
