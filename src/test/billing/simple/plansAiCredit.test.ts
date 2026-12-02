/**
 * The Human + AI cards' "Monthly AI credit" row (owner, 2026-12-02): GET
 * /api/plans carries `ai_credit` on every plan:
 *
 * - null when the plan's monthly AI credit (planAiAllowance) is 0;
 * - else { irr, usd, conversations } (shared/planLimits.ts aiCreditOf), usd
 *   at the rate the AI wallet charges with (billing_ai_wallet_rate('USD'),
 *   read once per request through aiWalletRate);
 * - a rate that cannot be read leaves usd null, and the plan list is still
 *   returned (200).
 *
 * The legacy hidden limit ai_credits_per_month is unchanged.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const h = vi.hoisted(() => ({
  /** What billing_ai_wallet_rate answers. */
  rate: 2_200_000 as unknown,
  rateError: null as null | { message: string },
  rateThrows: false,
  /** The plan list read fails. */
  listError: null as null | { code: string; message: string },
  list: [] as Array<Record<string, unknown>>,
  rpcs: [] as Array<{ name: string; args: unknown }>,
}));

function client() {
  return {
    from(_table: string) {
      let columns = '';
      const b: Record<string, unknown> = {
        select: (cols?: string) => {
          columns = cols ?? '*';
          return b;
        },
        eq: () => b,
        order: () => b,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (v: unknown) => void) => {
          if (h.listError) return resolve({ data: null, error: h.listError });
          const wanted = columns.split(',').map((c) => c.trim());
          const rows = h.list.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => wanted.includes(k))));
          return resolve({ data: rows, error: null });
        },
      };
      return b;
    },
    rpc: async (name: string, args: unknown) => {
      h.rpcs.push({ name, args });
      if (name !== 'billing_ai_wallet_rate') return { data: null, error: null };
      if (h.rateThrows) throw new Error('connection reset');
      if (h.rateError) return { data: null, error: h.rateError };
      return { data: h.rate, error: null };
    },
    auth: { getUser: async () => ({ data: { user: null }, error: new Error('no') }) },
  };
}

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => client() }));
vi.mock('../../../../server/lib/serviceClient.js', () => ({ serviceClientFor: () => client() }));
vi.mock('../../../../server/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'gs_session',
  validateSessionToken: async () => null,
  verifyOriginForMutation: () => true,
}));
vi.mock('../../../../server/middleware/adminBypass.js', () => ({
  isGlobalAdmin: async () => false,
  logGateBypass: async () => {},
}));
vi.mock('../../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/platformRegion.js')>()),
  getPlatformEdition: async () => 'international',
  getPlatformEditionOrNull: async () => 'international',
}));
vi.mock('../../../../server/services/billing/signupPlan.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/billing/signupPlan.js')>()),
  signupTrialDays: async () => null,
}));
vi.mock('../../../../server/services/billing/entitlementChange.js', () => ({
  handlePlanDefinitionChanged: vi.fn(async () => ({ ok: true, backgrounded: false, skipped: true })),
  handleWorkspaceEntitlementChanged: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/middleware/featureGating.js')>()),
  clearEntitlementCache: () => {},
}));

const { plansRouter } = await import('../../../../server/routes/plans.js');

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
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

function getPlans(): Promise<{ status: number; json: Body }> {
  const port = (server.address() as import('node:net').AddressInfo).port;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/plans', method: 'GET', headers: { connection: 'close' } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end();
  });
}

const plan = (id: string, slug: string, group: string, aiAllowance: Row, limits: Row = {}): Row => ({
  id, name: slug, slug, prices: { USD: { monthly: 900 } }, entitlements: {}, limits, is_free: false, is_active: true,
  sort_order: 1, ai_allowance: aiAllowance, pricing_group: group, is_popular: false,
});
const LIST = [
  plan('p1', 'startup', 'human', {}),
  plan('p2', 'startup-ai', 'human_ai', { IRR: 4_500_000 }),
  plan('p3', 'pro-ai', 'human_ai', { IRR: 11_000_000 }),
  plan('p4', 'business', 'human_ai', { IRR: 33_000_000 }),
  plan('p5', 'zero', 'human', { IRR: 0 }),
  // A plan saved by older code: the credit only in the legacy limit.
  plan('p6', 'legacy', 'human_ai', {}, { ai_credits_per_month: 1_500_000 }),
];

const creditsOf = (json: Body) => Object.fromEntries((json.plans as Row[]).map((p) => [p.slug, p.ai_credit]));

beforeEach(() => {
  h.rate = 2_200_000;
  h.rateError = null;
  h.rateThrows = false;
  h.listError = null;
  h.list = LIST.map((p) => ({ ...p }));
  h.rpcs.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/plans: ai_credit', () => {
  it('each plan carries its monthly AI credit, in Rial, dollars and conversations; null without one', async () => {
    const res = await getPlans();
    expect(res.status).toBe(200);
    expect(creditsOf(res.json)).toEqual({
      startup: null,
      'startup-ai': { irr: 4_500_000, usd: 2.05, conversations: 900 },
      'pro-ai': { irr: 11_000_000, usd: 5, conversations: 2200 },
      business: { irr: 33_000_000, usd: 15, conversations: 6600 },
      zero: null,
      legacy: { irr: 1_500_000, usd: 0.68, conversations: 300 },
    });
    for (const p of res.json.plans as Row[]) expect(p, String(p.slug)).toHaveProperty('ai_credit');
  });

  it('reads the AI wallet\'s USD rate once per request', async () => {
    await getPlans();
    expect(h.rpcs).toEqual([{ name: 'billing_ai_wallet_rate', args: { p_currency: 'USD' } }]);
  });

  it('the legacy hidden limit ai_credits_per_month is unchanged', async () => {
    const res = await getPlans();
    const bySlug = Object.fromEntries((res.json.plans as Row[]).map((p) => [p.slug, p.limits as Row]));
    expect(bySlug['startup-ai']).toEqual({ ai_credits_per_month: 4_500_000 });
    expect(bySlug.startup).toEqual({ ai_credits_per_month: 0 });
    expect(bySlug.legacy).toEqual({ ai_credits_per_month: 1_500_000 });
  });

  it('a rate that cannot be read: usd null, the rest kept, the list still 200', async () => {
    const cases: Array<[string, () => void]> = [
      ['error', () => { h.rateError = { message: 'function billing_ai_wallet_rate(text) does not exist' }; }],
      ['throws', () => { h.rateThrows = true; }],
      ['no rate', () => { h.rate = null; }],
      ['zero', () => { h.rate = 0; }],
      ['not a number', () => { h.rate = 'soon'; }],
    ];
    for (const [label, arrange] of cases) {
      h.rate = 2_200_000;
      h.rateError = null;
      h.rateThrows = false;
      arrange();
      const res = await getPlans();
      expect(res.status, label).toBe(200);
      expect(res.json.plans, label).toHaveLength(LIST.length);
      expect(creditsOf(res.json), label).toEqual({
        startup: null,
        'startup-ai': { irr: 4_500_000, usd: null, conversations: 900 },
        'pro-ai': { irr: 11_000_000, usd: null, conversations: 2200 },
        business: { irr: 33_000_000, usd: null, conversations: 6600 },
        zero: null,
        legacy: { irr: 1_500_000, usd: null, conversations: 300 },
      });
    }
  });

  it('a failed plan read is still a 500', async () => {
    h.listError = { code: '57014', message: 'canceling statement due to statement timeout' };
    expect(await getPlans()).toMatchObject({ status: 500, json: { error: 'Failed to load plans' } });
  });
});
