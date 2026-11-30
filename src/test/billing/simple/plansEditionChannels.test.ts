/**
 * Defence in depth: a plan list never advertises a channel the edition does
 * not offer (shared/edition.ts entitlementsForEdition).
 *
 * - Bale (an Iranian messenger) is stripped from every plan's entitlements in
 *   the International edition: GET /api/plans (the public sites), the older
 *   public list GET /api/billing/plans and the customer plan picker
 *   (listPlanOptions), even when a plan row still has it on.
 * - The Iranian edition keeps it, and an unknown edition (null) strips
 *   nothing, as the capability catalogue lists everything then.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { entitlementsForEdition, type Edition } from '../../../../shared/edition';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const h = vi.hoisted(() => ({
  edition: 'international' as 'iran' | 'international' | null,
  list: [] as Array<Record<string, unknown>>,
}));

function planClient() {
  return {
    from() {
      let columns = '';
      const b: Record<string, unknown> = {
        select: (cols?: string) => {
          columns = cols ?? '*';
          return b;
        },
        order: () => b,
        eq: () => b,
        then: (resolve: (v: unknown) => void) => {
          const wanted = columns.split(',').map((c) => c.trim());
          const rows = wanted.includes('*')
            ? h.list.map((row) => ({ ...row }))
            : h.list.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => wanted.includes(k))));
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
  getPlatformEdition: async () => h.edition ?? 'international',
  getPlatformEditionOrNull: async () => h.edition,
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

const { plansRouter } = await import('../../../../server/routes/plans.js');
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

function call(method: string, path: string): Promise<{ status: number; json: Body }> {
  const port = (server.address() as import('node:net').AddressInfo).port;
  const headers: Record<string, string> = { connection: 'close' };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end();
  });
}

const STORED = [
  { id: 'p0', name: 'Free', slug: 'free', prices: {}, entitlements: { chat_widget: true }, limits: {}, is_free: true, is_active: true, sort_order: 0, ai_allowance: {}, pricing_group: 'human', is_popular: false },
  { id: 'p1', name: 'Startup', slug: 'pro', prices: { USD: { monthly: 2900, yearly: 29000 } }, entitlements: { chat_widget: true, telegram: true, bale: true }, limits: {}, is_free: false, is_active: true, sort_order: 1, ai_allowance: {}, pricing_group: 'human', is_popular: false },
  { id: 'p2', name: 'Pro', slug: 'professional', prices: { USD: { monthly: 5900, yearly: 59000 } }, entitlements: { chat_widget: true, whatsapp: true, instagram: true, telegram: true, bale: false }, limits: {}, is_free: false, is_active: true, sort_order: 2, ai_allowance: {}, pricing_group: 'human', is_popular: true },
];

beforeEach(() => {
  h.edition = 'international';
  h.list = STORED.map((p) => ({ ...p, entitlements: { ...p.entitlements } }));
});

const keysOf = (plans: Array<{ slug: string; entitlements: Record<string, unknown> }>) =>
  plans.map((p) => [p.slug, Object.keys(p.entitlements).sort()]);

describe('entitlementsForEdition', () => {
  it('International: strips Bale, whatever its value or spelling, and keeps every other key', () => {
    expect(entitlementsForEdition({ chat_widget: true, telegram: true, bale: true, max_operators: 5 }, 'international')).toEqual({
      chat_widget: true, telegram: true, max_operators: 5,
    });
    expect(entitlementsForEdition({ bale: false, email: true }, 'international')).toEqual({ email: true });
    expect(entitlementsForEdition({ ' Bale ': true }, 'international')).toEqual({});
  });

  it('Iran keeps Bale; an unknown edition strips nothing (fails open, as before)', () => {
    const ent = { chat_widget: true, bale: true };
    for (const edition of ['iran', null] as Array<Edition | null>) {
      const out = entitlementsForEdition(ent, edition);
      expect(out).toBe(ent);
      expect(out).toEqual({ chat_widget: true, bale: true });
    }
  });

  it('returns the same object when nothing is stripped, and passes null, undefined and arrays through', () => {
    const ent = { chat_widget: true, telegram: true };
    expect(entitlementsForEdition(ent, 'international')).toBe(ent);
    expect(entitlementsForEdition(null, 'international')).toBeNull();
    expect(entitlementsForEdition(undefined, 'international')).toBeUndefined();
    const arr = ['bale'] as unknown as Record<string, unknown>;
    expect(entitlementsForEdition(arr, 'international')).toBe(arr);
  });

  it('never changes the stored object', () => {
    const ent = { chat_widget: true, bale: true };
    entitlementsForEdition(ent, 'international');
    expect(ent).toEqual({ chat_widget: true, bale: true });
  });
});

describe('GET /api/plans: channels per edition', () => {
  it('International: no plan advertises Bale', async () => {
    const res = await call('GET', '/api/plans');
    expect(res.status).toBe(200);
    expect(keysOf(res.json.plans)).toEqual([
      ['free', ['chat_widget']],
      ['pro', ['chat_widget', 'telegram']],
      ['professional', ['chat_widget', 'instagram', 'telegram', 'whatsapp']],
    ]);
    expect(JSON.stringify(res.json)).not.toContain('bale');
  });

  it('Iran keeps Bale as stored', async () => {
    h.edition = 'iran';
    const res = await call('GET', '/api/plans');
    expect(res.status).toBe(200);
    expect(res.json.plans[1].entitlements).toEqual({ chat_widget: true, telegram: true, bale: true });
    expect(res.json.plans[2].entitlements).toMatchObject({ bale: false });
  });

  it('an unknown edition strips nothing', async () => {
    h.edition = null;
    const res = await call('GET', '/api/plans');
    expect(res.status).toBe(200);
    expect(res.json.plans[1].entitlements).toEqual({ chat_widget: true, telegram: true, bale: true });
  });
});

describe('listPlanOptions: channels per edition', () => {
  it('International: no plan option carries Bale', async () => {
    const options = await listPlanOptions({} as never, 'USD', 'ws-1');
    expect(keysOf(options)).toEqual([
      ['free', ['chat_widget']],
      ['pro', ['chat_widget', 'telegram']],
      ['professional', ['chat_widget', 'instagram', 'telegram', 'whatsapp']],
    ]);
    // The stored rows are untouched.
    expect(h.list[1].entitlements).toMatchObject({ bale: true });
  });

  it('Iran keeps Bale as stored', async () => {
    h.edition = 'iran';
    const options = await listPlanOptions({} as never, 'USD', 'ws-1');
    expect(options.find((o) => o.slug === 'pro')?.entitlements).toEqual({ chat_widget: true, telegram: true, bale: true });
  });

  it('an unknown edition strips nothing', async () => {
    h.edition = null;
    const options = await listPlanOptions({} as never, 'USD', 'ws-1');
    expect(options.find((o) => o.slug === 'pro')?.entitlements).toEqual({ chat_widget: true, telegram: true, bale: true });
    expect(options.find((o) => o.slug === 'professional')?.entitlements).toMatchObject({ bale: false });
  });
});

describe('GET /api/billing/plans: channels per edition', () => {
  it('International: no plan advertises Bale', async () => {
    const res = await call('GET', '/api/billing/plans?locale=en');
    expect(res.status).toBe(200);
    expect(keysOf(res.json.plans)).toEqual([
      ['free', ['chat_widget']],
      ['pro', ['chat_widget', 'telegram']],
      ['professional', ['chat_widget', 'instagram', 'telegram', 'whatsapp']],
    ]);
    expect(JSON.stringify(res.json)).not.toContain('bale');
    // The stored rows are untouched.
    expect(h.list[1].entitlements).toMatchObject({ bale: true });
  });

  it('Iran keeps Bale as stored', async () => {
    h.edition = 'iran';
    const res = await call('GET', '/api/billing/plans?locale=fa');
    expect(res.status).toBe(200);
    expect(res.json.plans[1].entitlements).toEqual({ chat_widget: true, telegram: true, bale: true });
    expect(res.json.plans[2].entitlements).toMatchObject({ bale: false });
  });
});
