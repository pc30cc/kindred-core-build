/**
 * The pricing pages' free-trial banner (owner, 2026-12-02): GET /api/plans
 * carries `signup_trial_days`, the days a NEW signup gets on the trial,
 * read exactly as applySignupPlanToWorkspace gives it
 * (server/services/billing/signupPlan.ts):
 *
 * - the platform's signup policy is 'trial' AND the active, non-free plan
 *   with slug 'trial' has a finite trial_days above 0 → that number;
 * - anything else (policy 'free', no such plan, inactive, free, 0 or missing
 *   days) → null;
 * - a failed read → null, and the plans list is still returned.
 *
 * applySignupPlanToWorkspace reads the trial plan through the same helper,
 * and still starts the same trial.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const h = vi.hoisted(() => ({
  /** platform_settings.signup_default_plan_mode */
  mode: 'trial' as unknown,
  settingsError: null as null | { message: string },
  /** Every billing_plans row the trial lookup filters (slug, is_active, is_free). */
  trialRows: [] as Array<Record<string, unknown>>,
  /** The trial lookup answers this error (data null). */
  trialReadError: null as null | { message: string },
  /** The trial lookup throws. */
  trialReadThrows: false,
  /** The public list's rows. */
  list: [] as Array<Record<string, unknown>>,
  subscriptions: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<Record<string, unknown>>,
}));

function client() {
  return {
    from(table: string) {
      let columns = '';
      const filters: Array<[string, unknown]> = [];
      let insertRow: Row | null = null;
      const b: Record<string, unknown> = {
        select: (cols?: string) => {
          columns = cols ?? '*';
          return b;
        },
        eq: (col: string, value: unknown) => {
          filters.push([col, value]);
          return b;
        },
        order: () => b,
        limit: () => b,
        insert: (row: Row) => {
          insertRow = row;
          return b;
        },
        maybeSingle: async () => {
          if (table === 'platform_settings') {
            if (h.settingsError) return { data: null, error: h.settingsError };
            return { data: { signup_default_plan_mode: h.mode }, error: null };
          }
          if (table === 'workspace_subscriptions') {
            const ws = filters.find(([c]) => c === 'workspace_id')?.[1];
            return { data: h.subscriptions.find((s) => s.workspace_id === ws) ?? null, error: null };
          }
          if (table === 'billing_plans') {
            if (h.trialReadThrows) throw new Error('connection reset');
            if (h.trialReadError) return { data: null, error: h.trialReadError };
            const rows = h.trialRows.filter((r) => filters.every(([c, v]) => r[c] === v));
            if (rows.length > 1) return { data: null, error: { message: 'multiple rows' } };
            const row = rows[0];
            return { data: row ? { id: row.id, trial_days: row.trial_days } : null, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: (v: unknown) => void) => {
          if (insertRow) {
            h.inserts.push(insertRow);
            return resolve({ data: null, error: null });
          }
          const wanted = columns.split(',').map((c) => c.trim());
          const rows = h.list.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => wanted.includes(k))));
          return resolve({ data: rows, error: null });
        },
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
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
vi.mock('../../../../server/services/billing/entitlementChange.js', () => ({
  handlePlanDefinitionChanged: vi.fn(async () => ({ ok: true, backgrounded: false, skipped: true })),
  handleWorkspaceEntitlementChanged: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/middleware/featureGating.js')>()),
  clearEntitlementCache: () => {},
}));

const { plansRouter } = await import('../../../../server/routes/plans.js');
const { signupTrialDays, applySignupPlanToWorkspace, invalidateSignupPlanCache } = await import(
  '../../../../server/services/billing/signupPlan.js'
);

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] };

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig: Record<string, unknown> }).serverConfig = CONFIG;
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

const TRIAL = { id: 'trial-plan', slug: 'trial', is_active: true, is_free: false, trial_days: 7 };
const LIST = [
  { id: 'p1', name: 'Startup', slug: 'startup', prices: { USD: { monthly: 900 } }, entitlements: {}, limits: {}, is_free: false, is_active: true, sort_order: 1, ai_allowance: {}, pricing_group: 'human', is_popular: false },
  { id: 'p2', name: 'Business', slug: 'business', prices: { USD: { monthly: 4900 } }, entitlements: {}, limits: {}, is_free: false, is_active: true, sort_order: 3, ai_allowance: {}, pricing_group: 'human_ai', is_popular: true },
];

beforeEach(() => {
  invalidateSignupPlanCache();
  h.mode = 'trial';
  h.settingsError = null;
  h.trialRows = [{ ...TRIAL }];
  h.trialReadError = null;
  h.trialReadThrows = false;
  h.list = LIST.map((p) => ({ ...p }));
  h.subscriptions = [];
  h.inserts = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('GET /api/plans: signup_trial_days', () => {
  it('trial mode and a valid trial plan: the plan\'s days, next to the plans', async () => {
    const res = await getPlans();
    expect(res.status).toBe(200);
    expect(res.json.signup_trial_days).toBe(7);
    expect(res.json.plans.map((p: Row) => p.slug)).toEqual(['startup', 'business']);
  });

  it('never a hard-coded length: the trial plan\'s own card decides', async () => {
    h.trialRows = [{ ...TRIAL, trial_days: 21 }];
    expect((await getPlans()).json.signup_trial_days).toBe(21);
  });

  it('free mode (or anything but trial): null', async () => {
    for (const mode of ['free', null, 'TRIAL', 'paid']) {
      invalidateSignupPlanCache();
      h.mode = mode;
      const res = await getPlans();
      expect(res.status, String(mode)).toBe(200);
      expect(res.json, String(mode)).toHaveProperty('signup_trial_days', null);
      expect(res.json.plans).toHaveLength(2);
    }
  });

  it('no usable trial plan: null', async () => {
    const cases: Array<[string, Array<Record<string, unknown>>]> = [
      ['missing', []],
      ['another slug', [{ ...TRIAL, slug: 'trial-2' }]],
      ['inactive', [{ ...TRIAL, is_active: false }]],
      ['free', [{ ...TRIAL, is_free: true }]],
      ['0 days', [{ ...TRIAL, trial_days: 0 }]],
      ['negative days', [{ ...TRIAL, trial_days: -3 }]],
      ['no days', [{ ...TRIAL, trial_days: null }]],
      ['not a number', [{ ...TRIAL, trial_days: 'soon' }]],
      ['two trial plans', [{ ...TRIAL }, { ...TRIAL, id: 'trial-2' }]],
    ];
    for (const [label, rows] of cases) {
      h.trialRows = rows;
      const res = await getPlans();
      expect(res.status, label).toBe(200);
      expect(res.json, label).toHaveProperty('signup_trial_days', null);
      expect(res.json.plans, label).toHaveLength(2);
    }
  });

  it('a failed read is null, and the plans are still returned', async () => {
    h.settingsError = { message: 'relation "platform_settings" does not exist' };
    let res = await getPlans();
    expect(res).toMatchObject({ status: 200, json: { signup_trial_days: null } });
    expect(res.json.plans).toHaveLength(2);

    h.settingsError = null;
    invalidateSignupPlanCache();
    h.trialReadError = { message: 'canceling statement due to statement timeout' };
    res = await getPlans();
    expect(res).toMatchObject({ status: 200, json: { signup_trial_days: null } });
    expect(res.json.plans).toHaveLength(2);

    h.trialReadError = null;
    h.trialReadThrows = true;
    res = await getPlans();
    expect(res).toMatchObject({ status: 200, json: { signup_trial_days: null } });
    expect(res.json.plans).toHaveLength(2);
  });
});

describe('signupTrialDays and applySignupPlanToWorkspace read the trial alike', () => {
  it('a valid trial: the same days the new workspace\'s subscription gets', async () => {
    h.trialRows = [{ ...TRIAL, trial_days: 10 }];
    expect(await signupTrialDays(CONFIG as never)).toBe(10);
    await applySignupPlanToWorkspace(CONFIG as never, 'ws-new');
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]).toMatchObject({
      workspace_id: 'ws-new',
      plan_id: 'trial-plan',
      status: 'trialing',
      metadata: { source: 'signup_default_plan', trial_days: 10 },
    });
    const start = Date.parse(String(h.inserts[0].current_period_start));
    const end = Date.parse(String(h.inserts[0].trial_end));
    expect(end - start).toBe(10 * 86_400_000);
  });

  it('no trial reported means no trial started', async () => {
    for (const rows of [[], [{ ...TRIAL, trial_days: 0 }], [{ ...TRIAL, is_free: true }]]) {
      h.trialRows = rows;
      expect(await signupTrialDays(CONFIG as never)).toBeNull();
      await applySignupPlanToWorkspace(CONFIG as never, 'ws-new');
    }
    invalidateSignupPlanCache();
    h.mode = 'free';
    h.trialRows = [{ ...TRIAL }];
    expect(await signupTrialDays(CONFIG as never)).toBeNull();
    await applySignupPlanToWorkspace(CONFIG as never, 'ws-new');
    expect(h.inserts).toHaveLength(0);
  });

  it('a workspace that already has a subscription is left alone, as before', async () => {
    h.subscriptions = [{ id: 'sub-1', workspace_id: 'ws-old' }];
    await applySignupPlanToWorkspace(CONFIG as never, 'ws-old');
    expect(h.inserts).toHaveLength(0);
  });
});
