/**
 * Migration 305: a plan's pricing-page tab (billing_plans.pricing_group,
 * 'human' | 'human_ai') and its «پیشنهادی» / Most popular badge
 * (billing_plans.is_popular).
 *
 * - GET /api/plans returns both on every plan; before 305 is applied
 *   (RESPOK's backend may start before its migrator, WebYar's are applied by
 *   hand) the read falls back to the columns it had and answers 'human' and
 *   false instead of failing.
 * - The Super Admin's POST and PUT take both (a tab other than the two, or a
 *   badge that is not a boolean, is refused); a new plan is 'human' with no
 *   badge; before 305 a plan with those defaults is still saved.
 * - The billing page's plan list (listPlanOptions) carries both too, with
 *   the same fallback.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const h = vi.hoisted(() => ({
  /** The database has no 305 columns yet. */
  before305: false,
  /** A read that fails for another reason. */
  readError: null as null | { code: string; message: string },
  list: [] as Array<Record<string, unknown>>,
  selects: [] as string[],
  inserts: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
  plans: [] as Array<Record<string, unknown>>,
}));

const MISSING_READ = { code: '42703', message: 'column billing_plans.pricing_group does not exist' };
const MISSING_WRITE = { code: 'PGRST204', message: "Could not find the 'pricing_group' column of 'billing_plans' in the schema cache" };
const names305 = (row: Row) => 'pricing_group' in row || 'is_popular' in row;

function planClient() {
  return {
    from(table: string) {
      let columns = '';
      let filterId: unknown;
      let mode: 'select' | 'insert' | 'update' = 'select';
      let payload: Row = {};
      const b: Record<string, unknown> = {
        select: (cols?: string) => {
          if (mode === 'select') {
            columns = cols ?? '*';
            // Only the plan list's reads: GET /api/plans also reads the signup
            // trial (platform_settings, then the trial plan), which these tests
            // do not count (plansSignupTrialDays.test.ts covers it).
            if (table === 'billing_plans' && columns !== 'id, trial_days') h.selects.push(columns);
          }
          return b;
        },
        order: () => b,
        eq: (_col: string, value: unknown) => {
          filterId = value;
          return b;
        },
        insert: (row: Row) => {
          mode = 'insert';
          payload = row;
          return b;
        },
        update: (patch: Row) => {
          mode = 'update';
          payload = patch;
          return b;
        },
        maybeSingle: async () => ({ data: h.plans.find((p) => p.id === filterId) ?? null, error: null }),
        single: async () => {
          if (h.before305 && names305(payload)) return { data: null, error: MISSING_WRITE };
          if (mode === 'insert') {
            h.inserts.push(payload);
            return { data: { id: 'new-plan', ...payload }, error: null };
          }
          h.updates.push(payload);
          return { data: { ...(h.plans.find((p) => p.id === filterId) ?? {}), ...payload }, error: null };
        },
        then: (resolve: (v: unknown) => void) => {
          if (h.readError) return resolve({ data: null, error: h.readError });
          if (h.before305 && /pricing_group|is_popular/.test(columns)) return resolve({ data: null, error: MISSING_READ });
          const wanted = columns.split(',').map((c) => c.trim());
          const rows = h.list.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => wanted.includes('*') || wanted.includes(k))));
          return resolve({ data: rows, error: null });
        },
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: null }, error: new Error('no') }) },
  };
}

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => planClient() }));
vi.mock('../../../../server/lib/serviceClient.js', () => ({ serviceClientFor: () => planClient() }));
vi.mock('../../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async (_c: unknown, token: string | undefined) => (token ? { sessionId: 's', userId: 'admin-1', email: 'a@x.test' } : null),
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../../server/middleware/adminBypass.js', () => ({
  isGlobalAdmin: async () => true,
  logGateBypass: async () => {},
}));
vi.mock('../../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/platformRegion.js')>()),
  getPlatformEdition: async () => 'international',
  getPlatformEditionOrNull: async () => 'international',
  getPlatformRegionMode: async () => 'multi',
}));
vi.mock('../../../../server/services/billing/entitlementChange.js', () => ({
  handlePlanDefinitionChanged: vi.fn(async () => ({ ok: true, backgrounded: false, skipped: true })),
  handleWorkspaceEntitlementChanged: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/middleware/featureGating.js')>()),
  clearEntitlementCache: () => {},
}));
vi.mock('../../../../server/services/billing/account/aiPacks.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/billing/account/aiPacks.js')>()),
  aiWalletRate: async () => null,
}));

const { plansRouter, checkPlanBody } = await import('../../../../server/routes/plans.js');
const { listPlanOptions } = await import('../../../../server/services/billing/account/plans.js');
const { billingRouter } = await import('../../../../server/routes/billing.js');

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig: Record<string, unknown> }).serverConfig = {
    supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'],
  };
  next();
});
app.use(cookieParser());
app.use(express.json());
app.use('/api/plans', plansRouter);
app.use('/api/billing', billingRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Body }> {
  const port = (server.address() as import('node:net').AddressInfo).port;
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers: Record<string, string> = { connection: 'close', cookie: 'gs_session=admin' };
  if (payload) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const STORED = [
  { id: 'p1', name: 'Basic', slug: 'basic', prices: { USD: { monthly: 900, yearly: 9000 } }, entitlements: {}, limits: {}, is_free: false, is_active: true, sort_order: 1, ai_allowance: {}, pricing_group: 'human', is_popular: false, provider_price_ids: { paddle: 'pri_secret' } },
  { id: 'p2', name: 'Pro AI', slug: 'pro_ai', prices: { USD: { monthly: 2900, yearly: 29000 } }, entitlements: {}, limits: {}, is_free: false, is_active: true, sort_order: 2, ai_allowance: {}, pricing_group: 'human_ai', is_popular: true, provider_price_ids: {} },
  { id: 'p3', name: 'Odd', slug: 'odd', prices: { USD: { monthly: 4900, yearly: 49000 } }, entitlements: {}, limits: {}, is_free: false, is_active: true, sort_order: 3, ai_allowance: {}, pricing_group: null, is_popular: null, provider_price_ids: {} },
];

beforeEach(() => {
  h.before305 = false;
  h.readError = null;
  h.list = STORED.map((p) => ({ ...p }));
  h.selects.length = 0;
  h.inserts.length = 0;
  h.updates.length = 0;
  h.plans = [{ id: 'p1', is_active: true, entitlements: {}, limits: {} }];
});

describe('GET /api/plans (305)', () => {
  it('returns pricing_group and is_popular on every plan, and never a provider price id', async () => {
    const res = await call('GET', '/api/plans');
    expect(res.status).toBe(200);
    expect(h.selects[0]).toMatch(/pricing_group/);
    expect(h.selects[0]).toMatch(/is_popular/);
    expect(res.json.plans.map((p: Row) => [p.slug, p.pricing_group, p.is_popular])).toEqual([
      ['basic', 'human', false],
      ['pro_ai', 'human_ai', true],
      // A value that is neither tab, or none, reads as Human support with no badge.
      ['odd', 'human', false],
    ]);
    expect(JSON.stringify(res.json)).not.toContain('pri_secret');
  });

  it('before 305: falls back to the columns it had and answers human and false', async () => {
    h.before305 = true;
    const res = await call('GET', '/api/plans');
    expect(res.status).toBe(200);
    expect(h.selects).toHaveLength(2);
    expect(h.selects[1]).not.toMatch(/pricing_group|is_popular/);
    expect(res.json.plans).toHaveLength(3);
    for (const plan of res.json.plans) expect(plan).toMatchObject({ pricing_group: 'human', is_popular: false });
    // The rest of the plan is as before (the AI credit derived from ai_allowance).
    expect(res.json.plans[0]).toMatchObject({ slug: 'basic', prices: { USD: { monthly: 900 } }, limits: { ai_credits_per_month: 0 } });
  });

  it('another read error is still a 500, with no retry', async () => {
    h.readError = { code: '57014', message: 'canceling statement due to statement timeout' };
    const res = await call('GET', '/api/plans');
    expect(res).toMatchObject({ status: 500, json: { error: 'Failed to load plans' } });
    expect(h.selects).toHaveLength(1);
  });
});

describe('GET /api/billing/plans: the older public list shows what GET /api/plans does', () => {
  it('no gateway price id, retention or row date; the plan and its price in the region currency', async () => {
    h.list = STORED.map((p) => ({ ...p, locked_data_retention_days: 90, created_at: '2026-01-01', updated_at: '2026-02-02', is_hidden: false }));
    const res = await call('GET', '/api/billing/plans?locale=en');
    expect(res.status).toBe(200);
    expect(res.json.plans[0]).toMatchObject({
      id: 'p1', slug: 'basic', name: 'Basic', prices: { USD: { monthly: 900, yearly: 9000 } },
      displayCurrency: 'USD', displayPrice: { monthly: 900, yearly: 9000 }, pricing_group: 'human', is_popular: false,
    });
    for (const plan of res.json.plans) {
      for (const key of ['provider_price_ids', 'locked_data_retention_days', 'created_at', 'updated_at', 'is_hidden']) expect(plan).not.toHaveProperty(key);
    }
    expect(JSON.stringify(res.json)).not.toContain('pri_secret');
  });

  it('before 305: falls back to the columns it had', async () => {
    h.before305 = true;
    const res = await call('GET', '/api/billing/plans?locale=en');
    expect(res.status).toBe(200);
    expect(res.json.plans).toHaveLength(3);
  });

  it('a read error answers a fixed text, not the database message', async () => {
    h.readError = { code: '57014', message: 'canceling statement due to statement timeout' };
    expect(await call('GET', '/api/billing/plans')).toMatchObject({ status: 500, json: { error: 'Failed to load plans' } });
  });
});

describe('checkPlanBody (305)', () => {
  it('accepts both tabs and a boolean badge, on create and update', () => {
    expect(checkPlanBody({ name: 'A', slug: 'a', pricing_group: 'human_ai', is_popular: true }, 'create', null)).toMatchObject({
      ok: true, data: { pricing_group: 'human_ai', is_popular: true },
    });
    expect(checkPlanBody({ pricing_group: 'human' }, 'update', null)).toMatchObject({ ok: true, data: { pricing_group: 'human' } });
    expect(checkPlanBody({ is_popular: false }, 'update', null)).toMatchObject({ ok: true, data: { is_popular: false } });
  });

  it('refuses another tab, a null tab and a badge that is not a boolean', () => {
    for (const body of [{ pricing_group: 'ai' }, { pricing_group: 'HUMAN' }, { pricing_group: null }, { is_popular: 'yes' }, { is_popular: 1 }, { is_popular: null }]) {
      const checked = checkPlanBody(body, 'update', null);
      expect(checked.ok, JSON.stringify(body)).toBe(false);
      if (checked.ok === false) expect(checked.body.code).toBe('INVALID_REQUEST');
    }
  });
});

describe('POST and PUT /api/plans/admin (305)', () => {
  it('a new plan is in Human support with no badge unless the body says otherwise', async () => {
    expect((await call('POST', '/api/plans/admin', { name: 'Basic', slug: 'basic' })).status).toBe(200);
    expect(h.inserts[0]).toMatchObject({ pricing_group: 'human', is_popular: false });
    expect((await call('POST', '/api/plans/admin', { name: 'AI', slug: 'ai', pricing_group: 'human_ai', is_popular: true })).status).toBe(200);
    expect(h.inserts[1]).toMatchObject({ pricing_group: 'human_ai', is_popular: true });
  });

  it('refuses an unknown tab with 400 and writes nothing', async () => {
    const res = await call('POST', '/api/plans/admin', { name: 'AI', slug: 'ai', pricing_group: 'robots' });
    expect(res).toMatchObject({ status: 400, json: { error: 'INVALID_REQUEST' } });
    expect(h.inserts).toHaveLength(0);
    expect((await call('PUT', '/api/plans/admin/p1', { is_popular: 'yes' })).status).toBe(400);
    expect(h.updates).toHaveLength(0);
  });

  it('the card star saves the badge alone through PUT', async () => {
    const res = await call('PUT', '/api/plans/admin/p1', { is_popular: true });
    expect(res.status).toBe(200);
    expect(h.updates[0]).toMatchObject({ is_popular: true });
    expect(h.updates[0]).not.toHaveProperty('pricing_group');
  });

  it('before 305: a plan with the defaults is still created and saved; another tab or the badge is refused', async () => {
    h.before305 = true;
    expect((await call('POST', '/api/plans/admin', { name: 'Basic', slug: 'basic' })).status).toBe(200);
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).not.toHaveProperty('pricing_group');
    expect(h.inserts[0]).not.toHaveProperty('is_popular');

    // The editor sends both with every save.
    expect((await call('PUT', '/api/plans/admin/p1', { name: 'Basic 2', pricing_group: 'human', is_popular: false })).status).toBe(200);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toMatchObject({ name: 'Basic 2' });
    expect(h.updates[0]).not.toHaveProperty('pricing_group');

    expect((await call('PUT', '/api/plans/admin/p1', { pricing_group: 'human_ai' })).status).toBe(500);
    expect((await call('PUT', '/api/plans/admin/p1', { is_popular: true })).status).toBe(500);
    expect((await call('POST', '/api/plans/admin', { name: 'AI', slug: 'ai', is_popular: true })).status).toBe(500);
    expect(h.updates).toHaveLength(1);
    expect(h.inserts).toHaveLength(1);
  });
});

describe('the billing page plan list (305)', () => {
  it('carries each plan\'s tab and badge', async () => {
    const options = await listPlanOptions({} as never, 'USD', 'ws-1');
    expect(options.map((o) => [o.slug, o.pricing_group, o.is_popular])).toEqual([
      ['basic', 'human', false],
      ['pro_ai', 'human_ai', true],
      ['odd', 'human', false],
    ]);
  });

  it('before 305: every plan is in Human support with no badge', async () => {
    h.before305 = true;
    const options = await listPlanOptions({} as never, 'USD', 'ws-1');
    expect(options).toHaveLength(3);
    for (const o of options) expect(o).toMatchObject({ pricing_group: 'human', is_popular: false });
  });
});
